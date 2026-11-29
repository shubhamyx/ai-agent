import asyncio
import os
import uuid
from pathlib import Path

from app.core.config import settings


def document_path(document_id: uuid.UUID, filename: str) -> Path:
    directory = settings.document_storage_path
    if not directory.is_absolute():
        directory = Path(__file__).resolve().parents[2] / directory
    extension = Path(filename).suffix.lower()
    return directory / f"{document_id}{extension}"


async def store_document(path: Path, content: bytes) -> None:
    def write_atomically() -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary_path = path.with_name(f"{path.name}.tmp")
        try:
            temporary_path.write_bytes(content)
            os.replace(temporary_path, path)
        except Exception:
            temporary_path.unlink(missing_ok=True)
            raise

    await asyncio.to_thread(write_atomically)


async def load_document(path: Path) -> bytes:
    return await asyncio.to_thread(path.read_bytes)


async def remove_document(path: Path) -> None:
    await asyncio.to_thread(path.unlink, missing_ok=True)
