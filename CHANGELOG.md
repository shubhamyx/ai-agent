# Project Change Log

This file records meaningful project changes, why they were made, and any code
that was removed. Add new entries at the top and state `None` when a change
removes no code. Git history remains the source for exact line-by-line diffs.

## 2026-11-29 — Add an administrator panel

**What changed**

- Added administrator roles and account activation controls, bootstrapped from
  the `ADMIN_EMAILS` backend environment setting.
- Added admin-only APIs and a frontend panel for managing accounts and viewing
  service/provider status.
- Prevented admins from changing their own access or removing configured
  bootstrap administrators; disabled accounts are rejected by authentication.
- Added `docs/ADMIN_PANEL.md` and backend/frontend tests.

**Why**

Operators need a secure way to manage access and inspect service availability
without exposing user conversations, documents, passwords, or API keys.

**Code removed**

None.

## 2026-11-29 — Add backend model provider settings

**What changed**

- Added per-user provider and model settings for Groq and Ollama, plus a local
  Ollama model discovery endpoint.
- Added encrypted persistent storage for user-supplied Groq keys and an API to
  remove them. Keys are never returned by the API.
- Added the database migration, provider dependencies, backend environment
  settings, tests, and `docs/OLLAMA_SETUP.md`.

**Why**

Users need to choose a model available on the machine running the backend or
bring a Groq API key without exposing it in plaintext in the database. Ollama
is discovered from the backend host; it is not assumed to be reachable from a
remote browser.

**Code removed**

None.

## 2026-11-29 — Document future Ollama and BYOK UI requirements

**What changed**

- Updated `FRONTEND_DEVELOPMENT.md` with planned Ollama and supported cloud
  provider behavior, credential safety requirements, and acceptance criteria.
- Specified both an in-app Ollama setup guide and a maintained
  `docs/OLLAMA_SETUP.md` for when provider support is implemented.

**Why**

Provider selection spans the API, credential handling, and UI. Documenting the
intended experience now helps implement them together without suggesting that
Ollama or user-supplied keys already work.

**Code removed**

None.

## 2026-11-29 — Use CPU-only PyTorch for backend installs

**What changed**

- Pinned the CPU PyTorch wheel in `backend/requirements.txt`.
- Removed CUDA toolkit/bindings, NVIDIA runtime libraries, and Triton from the
  backend dependency list.
- Verified a fresh virtual environment can install the manifest, pass
  `pip check`, and run all 65 backend tests.

**Why**

The application uses sentence-transformers for embeddings and does not require
a CUDA GPU. The prior frozen dependency list included a multi-gigabyte GPU
runtime that caused a clean dependency install to exceed the available quota.

**Code removed**

Removed the unused `cuda-*`, `nvidia-*`, and `triton` package pins from
`backend/requirements.txt`; the CPU-only PyTorch wheel remains for embeddings.

## 2026-11-29 — Keep document citation payloads consistent

**What changed**

- Added the document source kind and nullable web-only fields to direct RAG
  citations before they are emitted or persisted.
- Extended the streaming citation test to verify the source kind.

**Why**

The API response schema supplied a default `kind` after persistence, while SSE
events omitted it. Emitting the same complete citation shape in both paths keeps
streamed citations and saved conversation history consistent.

**Code removed**

None.

## 2026-11-29 — Harden API configuration and error responses

**What changed**

- Store Groq and JWT secrets as `SecretStr`; require JWT secrets to be at least
  32 characters.
- Added an explicit CORS origin allowlist with wildcard origins rejected and
  credentials disabled.
- Added request IDs to HTTP and validation error responses; validation errors
  expose only field locations and error codes, and unexpected errors return a
  generic `500` response.
- Added tests for weak secrets, wildcard CORS, rejected origins, submitted-value
  redaction, and sanitized internal errors.
- Documented secret generation, CORS configuration, and error behavior.

**Why**

Secrets should not be accidentally revealed through settings representations,
browser access should be explicitly allowed, and API failures must not disclose
submitted values or internal exception messages to clients.

**Code removed**

None.

## 2026-11-29 — Consolidate dependency manifests

**What changed**

- Made `backend/requirements.txt` the sole dependency manifest and removed the
  redundant root-level copy.
- Updated the README and checklist to identify the canonical install path.

**Why**

The project runs its Python application from `backend`, and the documented
setup already installs that manifest. Keeping a second, nearly identical list
allowed dependency versions to drift.

**Code removed**

Removed the duplicate root `requirements.txt`; package pins remain in
`backend/requirements.txt`.

## 2026-11-29 — Add readiness checks

**What changed**

- Added `/health/live` and `/health/ready`; readiness checks PostgreSQL, Redis,
  and the configured Qdrant collection.
- Kept `/health` as a compatibility alias for liveness.
- Added tests for healthy readiness and an unavailable Redis dependency.

**Why**

Orchestrators need to distinguish a running process from one able to serve
requests that depend on the database, queue/rate limiter, and vector store.

**Code removed**

None.

## 2026-11-29 — Paginate conversation and document lists

**What changed**

- Added validated `limit` and `offset` parameters to the conversation and
  document list endpoints, with a 50-item default and 100-item maximum.
- Added a stable UUID tie-breaker to descending creation-time ordering and
  tests for page boundaries and invalid parameters.
- Documented the pagination parameters.

**Why**

Unbounded list responses can grow without limit. Pagination keeps response size
bounded and stable across pages when creation timestamps match.

**Code removed**

None.

## 2026-11-29 — Fail closed when rate limiting is unavailable

**What changed**

- Return `503` for rate-limited chat and authentication when Redis is
  unavailable, by default.
- Added `RATE_LIMIT_FAIL_OPEN` as an explicit opt-in for development use and
  tests for both fail-closed and fail-open behavior.
- Documented the operational choice.

**Why**

Allowing requests through when Redis is down bypasses brute-force and expensive
chat protections. Fail-closed is safer for public deployments; a clear opt-in
preserves development flexibility.

**Code removed**

None.

## 2026-11-29 — Add request and service metrics

**What changed**

- Added JSON request logs with a request ID, route template, status, and
  duration, without request bodies or client identifiers.
- Added Prometheus counters and histograms for API requests, LLM calls,
  ingestion duration, failures, and retry attempts.
- Exposed API metrics at `/metrics` and worker metrics on a configurable local
  exporter port; documented that both endpoints should be network-restricted.

**Why**

Structured telemetry helps diagnose slow requests and model/ingestion failures
without recording prompts, document contents, or user identifiers.

**Code removed**

None.

## 2026-11-29 — Recoverable document ingestion

**What changed**

- Replaced in-process document background tasks with ARQ jobs and a separate
  worker. Redis uses AOF persistence in the Docker Compose setup.
- Pinned redis-py to the ARQ-supported 5.x series so both packages can coexist.
- Store original uploads atomically under the configured persistent local
  storage path, and retain them for retry.
- Added startup recovery for records left in `processing`, bounded transient
  retries, and owner-only `POST /documents/{document_id}/retry`.
- Made vector point IDs deterministic and recheck document state after indexing
  so retries and deletion races do not leave duplicate or orphaned chunks.
- Mark documents `deleting` before cleanup so pending jobs skip them; interrupted
  deletion can be retried with the same DELETE request.
- Added tests for startup requeue, transient/terminal job failures, idempotent
  indexing, retry, and deletion during ingestion.
- Made `DOCUMENT_MAX_SIZE_MB` control the upload size limit and documented the
  API/worker storage requirement and OCR limitation.

**Why**

In-process tasks could be lost on API restarts, while failed documents had no
reliable way to resume. A durable queue plus retained originals allows worker
recovery and user-triggered retry. Idempotent indexing and deletion-state
checks keep retries and concurrent cleanup consistent.

**Code removed**

- Removed the unreferenced synchronous `backend/app/services/documents.py`
  implementation. Its synchronous embedding/Qdrant operations duplicated and
  conflicted with the active async ingestion and vector-store services; no
  project call sites used it. Its storage-path helper is now in
  `backend/app/services/storage.py`.
- Replaced the FastAPI in-process background-task ingestion path with ARQ jobs.
  Document upload, status, retry, retrieval, and deletion behavior remain.

## 2026-11-29 — Opt-in agent orchestration

**What changed**

- Added a bounded async tool-calling loop and wired it to non-streaming chat
  behind the `use_agent` request flag.
- Added configurable tool-call and total-time limits.
- Made document search an opt-in tool and honored selected document IDs.
- Persisted agent document/web citations in the existing message source field.
- Explicitly reject agent mode on streaming chat until a streaming agent loop
  is implemented.
- Added tests for tool execution, step limits, API opt-in, citations, and the
  streaming-mode boundary.

**Why**

The project already defined calculator, document-search, and optional web-search
tools, but chat did not invoke them. An explicit opt-in keeps existing chat
behavior stable while the initial non-streaming orchestration path is exercised.

**Code removed**

None. Existing plain chat, direct document RAG, and SSE behavior remain available.

## 2026-11-29 — Agent tool availability

**What changed**

- Added authenticated `GET /agents/tools` to report available tools and their
  activation requirements.
- The endpoint explicitly reports when web search is unavailable because
  `TAVILY_API_KEY` is missing.

**Why**

Clients need to distinguish unavailable optional integrations from tools that
are ready but require request-level opt-in.

**Code removed**

None.

## 2026-11-29 — Agent tool safety tests

**What changed**

- Added tests for calculator input/result bounds, per-user/document-scoped
  search binding, optional Tavily tool registration, and agent model/tool errors.

**Why**

The orchestration relies on safe tool boundaries and optional integrations; the
tests lock down those behaviors and guard against accidentally broadening access.

**Code removed**

None.

## 2026-11-29 — Backend enhancement checklist

**What changed**

- Added `PROJECT_CHECKLIST.md` with prioritized backend work, implementation
  suggestions, and current limitations; frontend work is excluded.

**Why**

The latest agent and RAG changes introduced follow-up integration and reliability
work. A checklist makes those next steps and their rationale easy to track.

**Code removed**

None. This was a documentation-only change.

## 2026-11-26 — Authentication rate limits and logout guidance

**What changed**

- Added Redis-backed per-IP rate limits for login and registration, configurable
  through `AUTH_LOGIN_RATE_LIMIT_PER_MINUTE` and
  `AUTH_REGISTER_RATE_LIMIT_PER_MINUTE`.
- Changed `/auth/logout` to return explicit guidance for discarding the
  client-held access token instead of redirecting as if the token were revoked.
- Documented the stateless logout behavior and added authentication rate-limit
  and logout tests.

**Why**

Rate limits reduce password-guessing and registration abuse. Since access
tokens are stateless and are not revoked server-side, logout must make clear
that clients need to discard their token.

**Code removed**

The redirect-only logout implementation was replaced with a JSON response.
Issued tokens are not revoked and remain valid until expiration.

## 2026-11-26 — Document cleanup and indexing retries

**What changed**

- Added cleanup for partial document files when storage or database persistence fails.
- Kept uploaded files and failed document records when indexing fails, with an
  owner-only `POST /documents/{document_id}/retry` endpoint to retry indexing.
- Made deletion failures report an explicit retryable error so clients can repeat
  the delete request to finish cleanup.
- Added tests for owner-only indexing retries and deletion retries after vector
  cleanup failures.

**Why**

Document storage, database records, and vector indexes are separate resources
that can fail independently. Cleanup and retry paths make these failures
recoverable without losing a valid upload.

**Code removed**

None. Existing upload and delete flows were extended with cleanup and retry
handling.

## 2026-11-25 — Document search and RAG flow

**What changed**

- Added authenticated endpoints to upload, list, and delete PDF and TXT documents.
- Added local file storage, a 10 MiB upload limit, text extraction, and chunking.
- Added CPU-based sentence embeddings and Qdrant indexing, scoped to each user.
- Added document retrieval to normal and streaming chat prompts.
- Saved retrieved source metadata with assistant messages.
- Added tests for document upload, ownership, deletion, and chat context.

**Why**

The project had document metadata and a source field, but no working path from
an uploaded document to a grounded chat response. This connects those pieces
while keeping the first implementation local and synchronous for ease of
learning and development.

**Code removed**

None. New endpoints and services were added, and existing chat paths were
extended to include retrieved context.

## 2026-11-25 — Pulled upstream RAG groundwork

**What changed**

- Added the `documents` table and `messages.sources` JSONB column through an
  Alembic migration.
- Added a `Document` model and relationships from users to documents.
- Introduced `UUIDPKMixin` and `TimestampMixin` for model fields shared by
  multiple models.
- Removed the root `requirements.txt`; `backend/requirements.txt` remains the
  backend dependency manifest.

**Why**

The document table and message source field provide persistence for document
ingestion and citations. The mixins avoid repeating UUID and timestamp column
definitions. The root requirements file was removed in the upstream update;
its exact rationale was not available in the repository history reviewed here.

**Code removed**

Repeated UUID and `created_at` field declarations were replaced by shared
mixins. The root dependency file was removed upstream; the backend-specific
dependency file remains.

## 2026-11-23 — Project README

**What changed**

Added a project README covering architecture, branch history, local setup, API
examples, tests, and a suggested learning path.

**Why**

The repository had no project documentation, so a new contributor lacked a
guided way to run the backend and learn its design through the branch history.

**Code removed**

None. This was a documentation-only change.
