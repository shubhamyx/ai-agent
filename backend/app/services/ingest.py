import asyncio
import io
import logging
import time
import uuid
from pathlib import Path
from typing import Any, Literal

from arq.connections import ArqRedis
from langchain_text_splitters import RecursiveCharacterTextSplitter
from pypdf import PdfReader
from qdrant_client import AsyncQdrantClient
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import settings
from app.core.observability import (
    DOCUMENT_INGESTION_DURATION,
    DOCUMENT_INGESTION_FAILURES,
    DOCUMENT_INGESTION_RETRIES,
    log_event,
)
from app.db.models import Document
from app.services.embeddings import Embedder
from app.services.storage import document_path, load_document
from app.services.vectorstore import Chunk, delete_document_chunks, upsert_chunks

logger = logging.getLogger(__name__)
MAX_INGEST_ATTEMPTS = 3

ALLOWED_TYPES = {
    ".pdf": "application/pdf",
    ".txt": "text/plain",
    ".md": "text/markdown",
}


class IngestError(Exception):
    """Expected failure with a message safe to show the user."""


def extract_pages(data: bytes, ext: str) -> list[tuple[int | None, str]]:
    """Returns [(page_number, text)]. Page is None for plain-text files."""
    if ext == ".pdf":
        try:
            reader = PdfReader(io.BytesIO(data))
            if reader.is_encrypted and reader.decrypt("") == 0:
                raise IngestError("Password-protected PDFs are not supported")
            return [
                (i + 1, (page.extract_text() or "").replace("\x00", ""))
                for i, page in enumerate(reader.pages)
            ]
        except IngestError:
            raise
        except Exception as exc:
            raise IngestError("Could not read the PDF file") from exc

    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        text = data.decode("latin-1")
    return [(None, text)]


def chunk_pages(pages: list[tuple[int | None, str]]) -> list[Chunk]:
    splitter = RecursiveCharacterTextSplitter(
        chunk_size=settings.chunk_size, chunk_overlap=settings.chunk_overlap
    )
    chunks: list[Chunk] = []
    for page, text in pages:
        for piece in splitter.split_text(text):
            piece = piece.strip()
            if piece:
                chunks.append(Chunk(text=piece, chunk_index=len(chunks), page=page))
    return chunks


async def ingest_document(
    *,
    sessionmaker: async_sessionmaker[AsyncSession],
    embedder: Embedder,
    qdrant: AsyncQdrantClient,
    document_id: uuid.UUID,
    user_id: uuid.UUID,
    filename: str,
    ext: str,
    data: bytes,
) -> Literal["ready", "failed", "skipped"]:
    """Parse, chunk, embed, and index a document; permanent input errors are recorded."""
    try:
        await delete_document_chunks(qdrant, document_id)
        pages = await asyncio.to_thread(extract_pages, data, ext)
        chunks = await asyncio.to_thread(chunk_pages, pages)
        if not chunks:
            raise IngestError("No extractable text found (scanned or image-only PDF?)")
        vectors = await embedder.embed_documents([c.text for c in chunks])
        await upsert_chunks(
            qdrant,
            user_id=user_id,
            document_id=document_id,
            filename=filename,
            chunks=chunks,
            vectors=vectors,
        )
    except IngestError as exc:
        await _cleanup_chunks(qdrant, document_id)
        DOCUMENT_INGESTION_FAILURES.labels(reason="invalid_input").inc()
        log_event(
            logger,
            logging.WARNING,
            "document_ingestion_failed",
            reason="invalid_input",
        )
        await _set_document_status(
            sessionmaker,
            document_id,
            status="failed",
            chunk_count=0,
            error=str(exc),
        )
        return "failed"

    async with sessionmaker() as s:
        result = await s.execute(
            update(Document)
            .where(Document.id == document_id, Document.status == "processing")
            .values(status="ready", chunk_count=len(chunks), error=None)
        )
        await s.commit()
    if result.rowcount == 0:
        await _cleanup_chunks(qdrant, document_id)
        return "skipped"
    return "ready"


async def enqueue_document_ingestion(queue: ArqRedis, document_id: uuid.UUID) -> None:
    await queue.enqueue_job(
        "ingest_document_job",
        str(document_id),
        _job_id=f"document-ingest:{document_id}",
    )


async def requeue_processing_documents(
    queue: ArqRedis, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    async with sessionmaker() as s:
        ids = await s.scalars(select(Document.id).where(Document.status == "processing"))
        document_ids = ids.all()

    for document_id in document_ids:
        await enqueue_document_ingestion(queue, document_id)


async def ingest_document_job(ctx: dict[str, Any], document_id: str) -> None:
    """ARQ job; retries transient failures and marks terminal failures in the DB."""
    doc_id = uuid.UUID(document_id)
    job_try = int(ctx.get("job_try", 1))
    sessionmaker: async_sessionmaker[AsyncSession] = ctx["sessionmaker"]
    started = time.perf_counter()
    outcome = "skipped"
    try:
        async with sessionmaker() as s:
            doc = await s.get(Document, doc_id)
            if doc is None or doc.status != "processing":
                return
            user_id, filename = doc.user_id, doc.filename

        data = await load_document(document_path(doc_id, filename))
        outcome = await ingest_document(
            sessionmaker=sessionmaker,
            embedder=ctx["embedder"],
            qdrant=ctx["qdrant"],
            document_id=doc_id,
            user_id=user_id,
            filename=filename,
            ext=Path(filename).suffix.lower(),
            data=data,
        )
    except asyncio.CancelledError:
        outcome = "cancelled"
        raise
    except Exception:
        if job_try >= MAX_INGEST_ATTEMPTS:
            outcome = "failed"
            DOCUMENT_INGESTION_FAILURES.labels(reason="retries_exhausted").inc()
            logger.exception("Document ingestion exhausted retries for %s", doc_id)
            await _cleanup_chunks(ctx["qdrant"], doc_id)
            await _set_document_status(
                sessionmaker,
                doc_id,
                status="failed",
                chunk_count=0,
                error="Processing failed after automatic retries",
            )
        else:
            outcome = "retry"
            DOCUMENT_INGESTION_RETRIES.inc()
            log_event(
                logger,
                logging.WARNING,
                "document_ingestion_retry_scheduled",
                attempt=job_try,
                max_attempts=MAX_INGEST_ATTEMPTS,
            )
        raise
    finally:
        duration = time.perf_counter() - started
        DOCUMENT_INGESTION_DURATION.observe(duration)
        log_event(
            logger,
            logging.INFO if outcome in {"ready", "skipped"} else logging.WARNING,
            "document_ingestion_job_attempt",
            outcome=outcome,
            attempt=job_try,
            duration_ms=round(duration * 1000, 2),
        )


async def _set_document_status(
    sessionmaker: async_sessionmaker[AsyncSession],
    document_id: uuid.UUID,
    *,
    status: str,
    chunk_count: int,
    error: str | None,
) -> None:
    async with sessionmaker() as s:
        await s.execute(
            update(Document)
            .where(Document.id == document_id, Document.status == "processing")
            .values(status=status, chunk_count=chunk_count, error=error)
        )
        await s.commit()


async def _cleanup_chunks(qdrant: AsyncQdrantClient, document_id: uuid.UUID) -> None:
    try:
        await delete_document_chunks(qdrant, document_id)
    except Exception:
        logger.exception("Failed to clean up chunks for document %s", document_id)