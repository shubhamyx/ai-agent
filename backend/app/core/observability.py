import asyncio
import json
import logging
import time
from contextlib import asynccontextmanager
from typing import AsyncIterator

from prometheus_client import Counter, Histogram

HTTP_REQUESTS = Counter(
    "ai_agent_http_requests",
    "HTTP requests served by the API",
    ("method", "route", "status"),
)
HTTP_REQUEST_DURATION = Histogram(
    "ai_agent_http_request_duration_seconds",
    "HTTP request duration in seconds",
    ("method", "route"),
)
DOCUMENT_INGESTION_DURATION = Histogram(
    "ai_agent_document_ingestion_duration_seconds",
    "Document ingestion job attempt duration in seconds",
)
DOCUMENT_INGESTION_FAILURES = Counter(
    "ai_agent_document_ingestion_failures",
    "Document ingestion failures",
    ("reason",),
)
DOCUMENT_INGESTION_RETRIES = Counter(
    "ai_agent_document_ingestion_retries",
    "Document ingestion retry attempts scheduled",
)
LLM_CALLS = Counter(
    "ai_agent_llm_calls",
    "LLM calls by execution mode and outcome",
    ("mode", "outcome"),
)
LLM_CALL_DURATION = Histogram(
    "ai_agent_llm_call_duration_seconds",
    "LLM call duration in seconds",
    ("mode",),
)


def log_event(logger: logging.Logger, level: int, event: str, **fields: object) -> None:
    logger.log(
        level,
        json.dumps({"event": event, **fields}, separators=(",", ":"), default=str),
    )


@asynccontextmanager
async def track_llm_call(mode: str) -> AsyncIterator[None]:
    started = time.perf_counter()
    outcome = "success"
    try:
        yield
    except asyncio.CancelledError:
        outcome = "cancelled"
        raise
    except Exception:
        outcome = "error"
        raise
    finally:
        duration = time.perf_counter() - started
        LLM_CALLS.labels(mode=mode, outcome=outcome).inc()
        LLM_CALL_DURATION.labels(mode=mode).observe(duration)
        log_event(
            logging.getLogger("app.metrics"),
            logging.INFO if outcome == "success" else logging.WARNING,
            "llm_call",
            mode=mode,
            outcome=outcome,
            duration_ms=round(duration * 1000, 2),
        )
