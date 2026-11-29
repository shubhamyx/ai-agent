import asyncio
import logging
import time
import uuid
from contextlib import asynccontextmanager

from arq import create_pool
from arq.connections import RedisSettings
from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest
from qdrant_client import AsyncQdrantClient
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.base import RequestResponseEndpoint
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import Response

from arq import create_pool
from arq.connections import RedisSettings
from app.agents.checkpoint import open_checkpointer
from app.api import admin, agent, agents, auth, conversations, documents, model_settings
from app.core.config import settings
from app.core.observability import (
    HTTP_REQUEST_DURATION,
    HTTP_REQUESTS,
    log_event,
)
from app.core.redis import get_redis
from app.db.session import get_db
from app.services.embeddings import get_embedder
from app.services.vectorstore import ensure_collection, get_qdrant

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    embedder = await asyncio.to_thread(get_embedder)  # load model once, off the event loop
    await ensure_collection(get_qdrant(), embedder.dim)
    pool, app.state.checkpointer = await open_checkpointer()
    ingestion_queue = await create_pool(RedisSettings.from_dsn(settings.redis_url))
    app.state.ingestion_queue = ingestion_queue
    try:
        yield
    finally:
        await ingestion_queue.aclose()
        await pool.close()
        await get_qdrant().close()


app = FastAPI(title="AI Agent Platform", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_allowed_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE"],
    allow_headers=["Authorization", "Content-Type", "Accept"],
    expose_headers=["X-Request-ID"],
)
app.include_router(auth.router)
app.include_router(conversations.router)
app.include_router(documents.router)
app.include_router(agent.router)
app.include_router(agents.router)
app.include_router(model_settings.router)
app.include_router(admin.router)

def request_id_for(request: Request) -> str:
    return getattr(request.state, "request_id", "unavailable")


@app.exception_handler(StarletteHTTPException)
async def handle_http_error(
    request: Request, exc: StarletteHTTPException
) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail, "request_id": request_id_for(request)},
        headers=exc.headers,
    )


@app.exception_handler(RequestValidationError)
async def handle_validation_error(
    request: Request, exc: RequestValidationError
) -> JSONResponse:
    errors = [
        {
            "field": ".".join(str(part) for part in error["loc"]),
            "code": error["type"],
        }
        for error in exc.errors()
    ]
    return JSONResponse(
        status_code=422,
        content={
            "detail": "Invalid request",
            "errors": errors,
            "request_id": request_id_for(request),
        },
    )


@app.exception_handler(Exception)
async def handle_unexpected_error(request: Request, exc: Exception) -> JSONResponse:
    log_event(
        logging.getLogger("app.error"),
        logging.ERROR,
        "unhandled_api_error",
        request_id=request_id_for(request),
        exception_type=type(exc).__name__,
    )
    return JSONResponse(
        status_code=500,
        content={
            "detail": "Internal server error",
            "request_id": request_id_for(request),
        },
    )


@app.get("/metrics", include_in_schema=False)
async def metrics() -> Response:
    return Response(content=generate_latest(), media_type=CONTENT_TYPE_LATEST)


@app.middleware("http")
async def observe_http_request(
    request: Request, call_next: RequestResponseEndpoint
) -> Response:
    request_id = uuid.uuid4().hex
    request.state.request_id = request_id
    started = time.perf_counter()
    status_code = 500
    try:
        response = await call_next(request)
        status_code = response.status_code
        response.headers["X-Request-ID"] = request_id
        return response
    finally:
        duration = time.perf_counter() - started
        route = getattr(request.scope.get("route"), "path", "unmatched")
        HTTP_REQUESTS.labels(
            method=request.method, route=route, status=str(status_code)
        ).inc()
        HTTP_REQUEST_DURATION.labels(method=request.method, route=route).observe(duration)
        log_event(
            logging.getLogger("app.request"),
            logging.INFO if status_code < 500 else logging.ERROR,
            "http_request",
            request_id=request_id,
            method=request.method,
            route=route,
            status_code=status_code,
            duration_ms=round(duration * 1000, 2),
        )


@app.get("/health/live")
async def liveness():
    return {"status": "ok"}


@app.get("/health/ready")
async def readiness(
    db: AsyncSession = Depends(get_db),
    qdrant: AsyncQdrantClient = Depends(get_qdrant),
    redis: Redis = Depends(get_redis),
):
    checks = {"postgresql": "ok", "qdrant": "ok", "redis": "ok"}
    try:
        await db.execute(text("SELECT 1"))
    except SQLAlchemyError:
        logger.exception("Readiness check failed for PostgreSQL")
        checks["postgresql"] = "unavailable"
    try:
        if not await qdrant.collection_exists(settings.qdrant_collection):
            checks["qdrant"] = "unavailable"
    except Exception:
        logger.exception("Readiness check failed for Qdrant")
        checks["qdrant"] = "unavailable"
    try:
        await redis.ping()
    except RedisError:
        logger.exception("Readiness check failed for Redis")
        checks["redis"] = "unavailable"

    ready = all(value == "ok" for value in checks.values())
    return JSONResponse(
        status_code=200 if ready else 503,
        content={"status": "ready" if ready else "not_ready", "dependencies": checks},
    )


@app.get("/health", include_in_schema=False)
async def health():
    return await liveness()