import asyncio

from arq import create_pool
from arq.connections import RedisSettings
from prometheus_client import start_http_server

from app.core.config import settings
from app.db.session import SessionLocal, engine
from app.services.embeddings import get_embedder
from app.services.ingest import (
    MAX_INGEST_ATTEMPTS,
    ingest_document_job,
    requeue_processing_documents,
)
from app.services.vectorstore import ensure_collection, get_qdrant


async def on_startup(ctx: dict) -> None:
    embedder = await asyncio.to_thread(get_embedder)
    qdrant = get_qdrant()
    await ensure_collection(qdrant, embedder.dim)
    ctx.update(sessionmaker=SessionLocal, embedder=embedder, qdrant=qdrant)

    queue = await create_pool(RedisSettings.from_dsn(settings.redis_url))
    try:
        await requeue_processing_documents(queue, SessionLocal)
    finally:
        await queue.aclose()
    ctx["metrics_server"], ctx["metrics_thread"] = start_http_server(
        settings.worker_metrics_port
    )


async def on_shutdown(ctx: dict) -> None:
    ctx["metrics_server"].shutdown()
    ctx["metrics_server"].server_close()
    ctx["metrics_thread"].join(timeout=2)
    await ctx["qdrant"].close()
    await engine.dispose()


class WorkerSettings:
    functions = [ingest_document_job]
    redis_settings = RedisSettings.from_dsn(settings.redis_url)
    on_startup = on_startup
    on_shutdown = on_shutdown
    max_tries = MAX_INGEST_ATTEMPTS
    job_timeout = 600
    keep_result = 0
