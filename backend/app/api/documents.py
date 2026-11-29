import asyncio
import logging
import uuid
from pathlib import Path

from arq.connections import ArqRedis
from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from qdrant_client import AsyncQdrantClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.config import settings
from app.core.queue import get_ingestion_queue
from app.db.models import Document, User
from app.db.session import get_db
from app.schemas.documents import DocumentOut
from app.services.ingest import ALLOWED_TYPES, enqueue_document_ingestion
from app.services.storage import document_path, remove_document, store_document
from app.services.vectorstore import delete_document_chunks, get_qdrant

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/documents", tags=["documents"])

MAX_UPLOAD_BYTES = settings.document_max_size_mb * 1024 * 1024


async def get_owned_document(document_id: uuid.UUID, db: AsyncSession, user: User) -> Document:
    doc = await db.scalar(
        select(Document).where(Document.id == document_id, Document.user_id == user.id)
    )
    if doc is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document not found")
    return doc


@router.post("", response_model=DocumentOut, status_code=status.HTTP_202_ACCEPTED)
async def upload_document(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
    queue: ArqRedis = Depends(get_ingestion_queue),
):
    filename = Path((file.filename or "").replace("\\", "/")).name[:255]
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_TYPES:
        raise HTTPException(
            status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            f"Unsupported file type. Allowed: {', '.join(sorted(ALLOWED_TYPES))}",
        )

    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "File exceeds 10 MB")
    if not data:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "File is empty")

    document_id = uuid.uuid4()
    path = document_path(document_id, filename)
    try:
        await store_document(path, data)
    except OSError as exc:
        logger.exception("Could not store uploaded document %s", document_id)
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR, "Could not store document"
        ) from exc

    doc = Document(
        id=document_id,
        user_id=user.id,
        filename=filename,
        content_type=ALLOWED_TYPES[ext],
        size_bytes=len(data),
    )
    db.add(doc)
    try:
        await db.commit()
    except Exception:
        await db.rollback()
        try:
            await remove_document(path)
        except OSError:
            logger.exception("Could not clean up uncommitted document %s", document_id)
        raise
    await db.refresh(doc)

    try:
        await enqueue_document_ingestion(queue, doc.id)
    except Exception as exc:
        logger.exception("Could not enqueue document ingestion %s", doc.id)
        doc.status = "failed"
        doc.error = "Could not enqueue processing; retry the document"
        await db.commit()
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "document_id": str(doc.id),
                "message": "Could not queue document processing; retry the document",
            },
        ) from exc
    return doc


@router.post("/{document_id}/retry", response_model=DocumentOut, status_code=status.HTTP_202_ACCEPTED)
async def retry_document_ingestion(
    document_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
    queue: ArqRedis = Depends(get_ingestion_queue),
):
    doc = await get_owned_document(document_id, db, user)
    if doc.status != "failed":
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Only failed documents can be retried"
        )

    path = document_path(doc.id, doc.filename)
    if not await asyncio.to_thread(path.is_file):
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Original upload is missing and cannot be retried"
        )

    doc.status = "processing"
    doc.chunk_count = 0
    doc.error = None
    await db.commit()

    try:
        await enqueue_document_ingestion(queue, doc.id)
    except Exception as exc:
        logger.exception("Could not enqueue retry for document %s", doc.id)
        doc.status = "failed"
        doc.error = "Could not enqueue processing; retry the document"
        await db.commit()
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "document_id": str(doc.id),
                "message": "Could not queue document processing; retry the document",
            },
        ) from exc

    await db.refresh(doc)
    return doc


@router.get("", response_model=list[DocumentOut])
async def list_documents(
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
):
    result = await db.scalars(
        select(Document)
        .where(Document.user_id == user.id)
        .order_by(Document.created_at.desc(), Document.id.desc())
        .limit(limit)
        .offset(offset)
    )
    return result.all()


@router.get("/{document_id}", response_model=DocumentOut)
async def get_document(
    document_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return await get_owned_document(document_id, db, user)


@router.delete("/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document(
    document_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
    qdrant: AsyncQdrantClient = Depends(get_qdrant),
):
    doc = await get_owned_document(document_id, db, user)
    doc.status = "deleting"
    await db.commit()
    await delete_document_chunks(qdrant, doc.id)  # vectors first, so a failure leaves the row to retry
    await remove_document(document_path(doc.id, doc.filename))
    await db.delete(doc)
    await db.commit()