# AI Agent Platform

An API-first AI chat backend built incrementally with FastAPI. It combines
JWT authentication, PostgreSQL persistence, Redis rate limiting, Groq-hosted
LLMs through LangChain, Server-Sent Events (SSE), and a test suite that uses
fake LLM and Redis implementations.

This repository is designed to be studied by phase. The `main` branch contains
the latest implementation, while the other branches capture earlier milestones
and can be checked out independently.

## What the project demonstrates

- Registration and login with bcrypt password hashing and JWT bearer tokens
- Per-user CRUD for conversations
- Cascading PostgreSQL models for users, conversations, and messages
- Async SQLAlchemy 2.x and Alembic database migrations
- Groq chat completions through LangChain
- Conversation history supplied to the model on each turn
- Automatic conversation titles
- A normal JSON chat endpoint and an SSE streaming endpoint
- Per-user, per-minute Redis rate limiting
- Partial-response saving when an SSE client disconnects or streaming fails
- Optional agent tool use for calculations, document search, and web search
- Dependency injection and focused tests with HTTPX ASGITransport

The repository includes a React browser application in `frontend/` alongside
the backend API. Swagger UI is available at `http://localhost:8000/docs` when
the server is running. See [FRONTEND_DEVELOPMENT.md](FRONTEND_DEVELOPMENT.md)
for the frontend handoff brief and current API contracts.

## Architecture

```text
Client
  |
  | Authorization: Bearer <JWT>
  v
FastAPI routes
  |-- /auth              register, login, current user
  |-- /conversations     CRUD for conversations
  |-- /messages          normal and SSE chat responses
  |-- /documents         upload, status, retry, and deletion
  |-- /agents/tools      report available agent tools
  |
  +--> Redis             chat rate limits and durable ARQ jobs
  |
  +--> PostgreSQL        users, conversations, messages, document metadata
  |
  +--> Qdrant            per-user document chunks for retrieval
  |
  +--> LangChain Groq    generated chat replies / tool selection

ARQ ingestion worker
  |-- reads original uploads from the shared local storage directory
  |-- embeds and indexes chunks in Qdrant
  +-- updates document status in PostgreSQL

PostgreSQL, Redis, and Qdrant can be started with Docker Compose. Run the API
and ARQ worker as separate processes.
```

Key implementation areas:

| Area | Files |
|---|---|
| Application startup | `backend/app/main.py` |
| Authentication | `backend/app/api/auth.py`, `backend/app/core/security.py` |
| Request dependencies | `backend/app/api/deps.py` |
| Conversations and chat | `backend/app/api/conversations.py` |
| Redis rate limiting | `backend/app/api/rate_limit.py`, `backend/app/core/redis.py` |
| Database models | `backend/app/db/models.py` |
| Async database session | `backend/app/db/session.py` |
| Chat persistence and title logic | `backend/app/services/chat.py` |
| Groq/LangChain integration | `backend/app/services/llm.py` |
| Durable document ingestion | `backend/app/services/ingest.py`, `backend/app/worker.py` |
| Original upload storage | `backend/app/services/storage.py` |
| API schemas | `backend/app/schemas/` |
| Configuration | `backend/app/core/config.py`, `backend/.env.example` |
| Database migration | `backend/alembic/versions/20ed86073f53_initial_schema.py` |
| Tests | `backend/tests/` |

Qdrant stores document chunks for optional retrieval-augmented chat. Agent mode
can also use a safe calculator and, when `TAVILY_API_KEY` is configured, public
web search.

## Branch guide

The repository's history is a useful learning trail:

| Branch | Milestone |
|---|---|
| `main` | Latest state: chat, SSE streaming, document RAG, optional agent tools, and tests |
| `phase-1-api-db` | Project scaffold, Docker infrastructure, PostgreSQL models, JWT auth, and conversation CRUD |
| `phase-2-groq-chat` | Adds the Groq/LangChain model service to the API/database foundation |
| `phase-2-streaming` | Adds SSE streaming, Redis limits, and fake-provider tests |

Explore the history without installing extra tools:

```bash
git fetch --all
git branch -a
git log --oneline --decorate --graph --all
git diff phase-1-api-db..phase-2-groq-chat
git diff phase-2-groq-chat..phase-2-streaming
```

To study a branch in a clean, isolated workspace:

```bash
git switch --detach origin/phase-1-api-db
```

After trying a phase, return to the latest code:

```bash
git switch main
```

## Prerequisites

- Python 3.11 or newer
- Docker and Docker Compose
- A Groq API key for live chat responses
- `curl` or an API client such as Postman

## Run locally

Start PostgreSQL, Redis, and Qdrant:

```bash
docker compose up -d
docker compose ps
```

Create a Python environment and install backend dependencies:

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
```

`backend/requirements.txt` is the single dependency manifest. It installs the
CPU-only PyTorch wheel used for embeddings; a CUDA-capable GPU is not required.

Edit `backend/.env` and set:

```dotenv
GROQ_API_KEY=your-groq-api-key
JWT_SECRET=choose-a-long-random-development-secret
DATABASE_URL=postgresql+asyncpg://agent:agent@localhost:5432/agent
REDIS_URL=redis://localhost:6379/0
QDRANT_URL=http://localhost:6333
CORS_ALLOWED_ORIGINS=[]
```

`JWT_SECRET` must be at least 32 characters. Generate one with
`python -c 'import secrets; print(secrets.token_urlsafe(32))'` and keep it out
of version control. `CORS_ALLOWED_ORIGINS` is a JSON array of exact origins,
for example `'["http://localhost:3000"]'`; wildcard origins are rejected. The
empty default disables browser cross-origin access until an origin is
explicitly configured.

Uploaded originals are stored under `backend/data/documents` by default; this
directory is persistent on the host and ignored by Git. If you change
`DOCUMENT_STORAGE_PATH`, make sure the API and worker use the same persistent
directory. Docker Compose keeps Redis jobs in an AOF-backed named volume.

Apply the migration:

```bash
alembic upgrade head
```

Start the API:

```bash
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Start the ingestion worker in a second terminal, from `backend` with the same
virtual environment active:

```bash
arq app.worker.WorkerSettings
```

The worker loads the embedding model and re-enqueues documents left in
`processing` when it starts. ARQ retries transient job failures; failed uploads
retain their original file so they can be retried.

Open `http://localhost:8000/docs`.

## Run the frontend

In a separate terminal from the repository root, allow the Vite development
server to call the API by adding its exact origin to `backend/.env`, then
restart the API:

```dotenv
CORS_ALLOWED_ORIGINS='["http://localhost:5173"]'
```

Install and start the React app:

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173`. The API URL defaults to `http://localhost:8000`;
override it in `frontend/.env.local` with `VITE_API_BASE_URL` when needed. Run
the frontend checks with `npm test` and `npm run build`.

`GET /health/live` reports whether the API process is running. Use
`GET /health/ready` before routing traffic; it verifies PostgreSQL, Redis, and
the Qdrant collection and returns `503` with dependency statuses if any check
fails. The legacy `/health` path remains a liveness alias.

Request logs are JSON events with a request ID, route template, status, and
duration; they omit request bodies and client identifiers. Prometheus metrics
are available at the API's `/metrics` endpoint and the worker's
`WORKER_METRICS_PORT` (default `9101`). Scrape both processes to collect HTTP,
LLM, and ingestion metrics, and restrict these endpoints to trusted monitoring
networks.

API errors include a request ID. Validation responses report field locations
and error codes without returning submitted values; unexpected server errors
return a generic `500` response while logs record only the exception type.
HTTP error status codes and headers are preserved.

## Try the API

Register a user:

```bash
curl -X POST http://localhost:8000/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"learner@example.com","password":"password123"}'
```

Log in and retain the returned token:

```bash
curl -X POST http://localhost:8000/auth/login \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "username=learner@example.com&password=password123"
```

Logout is client-side because access tokens are stateless. Call `POST /auth/logout`
for guidance, then remove the token from client storage; this endpoint does not
revoke tokens that have already been issued. Tokens remain valid until they
expire.

Login and registration are rate-limited per client IP to 10 and 5 attempts per
minute by default. Override these limits with
`AUTH_LOGIN_RATE_LIMIT_PER_MINUTE` and `AUTH_REGISTER_RATE_LIMIT_PER_MINUTE`.
If Redis is unavailable, rate-limited chat and authentication return `503` by
default rather than bypassing protection. Set `RATE_LIMIT_FAIL_OPEN=true` only
for development environments that prefer availability over rate-limit
enforcement; do not enable it on a public deployment.

Use `access_token` from the login response in the following examples:

```bash
export TOKEN="<access-token>"

curl -X POST http://localhost:8000/conversations \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title":"New chat"}'
```

Copy the returned conversation `id`, then send a normal chat request:

```bash
curl -X POST "http://localhost:8000/conversations/<conversation-id>/messages" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"content":"Explain fast dependency injection"}'
```

`GET /conversations` and `GET /documents` accept `limit` and `offset` query
parameters. The default page size is 50, the maximum is 100, and `offset`
defaults to 0; for example, `/documents?limit=20&offset=0`.

For streamed output:

```bash
curl -N -X POST \
  "http://localhost:8000/conversations/<conversation-id>/messages/stream" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"content":"Give me three concise learning tips"}'
```

SSE frames use `event: token` for text chunks and `event: done` when the full
assistant message has been saved.

### Optional agent mode

The normal JSON chat endpoint can run the tool-calling agent when
`"use_agent": true` is included in the request. This is opt-in; existing chat
requests continue to use the direct model call. Document search is only exposed
to the agent when `"use_documents": true`; it remains restricted to the signed-in
user and can be limited with `document_ids`. The calculator is available in
agent mode, and web search is available when `TAVILY_API_KEY` is configured.

```bash
curl -X POST "http://localhost:8000/conversations/<conversation-id>/messages" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"content":"What is in my report about revenue?","use_agent":true,"use_documents":true}'
```

Agent mode currently supports the non-streaming endpoint only. Requests with
`"use_agent": true` to the SSE endpoint are rejected until agent streaming is
implemented. Agent calls are bounded by `AGENT_MAX_STEPS` and
`AGENT_TIMEOUT_SECONDS`.

Authenticated clients can inspect tool availability with `GET /agents/tools`.
The response explains that document search requires `use_documents: true` and
whether web search is disabled because `TAVILY_API_KEY` is not configured.

Upload a PDF, TXT, or Markdown file:

```bash
curl -X POST http://localhost:8000/documents \
  -H "Authorization: Bearer $TOKEN" \
  -F "file=@report.pdf"
```

The API returns `202 Accepted` with a document ID. Poll
`GET /documents/<document-id>` until its status is `ready` or `failed`. Retry a
failed ingestion with:

```bash
curl -X POST "http://localhost:8000/documents/<document-id>/retry" \
  -H "Authorization: Bearer $TOKEN"
```

The original is kept for retries and removed when the document is deleted.
The worker re-enqueues documents left in `processing` when it starts. Deletion
marks the document as `deleting` before cleanup, so queued jobs skip it and
already-running jobs remove any vectors they finish writing. If deletion is
interrupted, retry the same `DELETE /documents/<document-id>` request.

Document retrieval is opt-in with `"use_documents": true` on chat requests.
Returned citations are included in the response and persisted with the assistant
message. Agent mode can use document search when both `use_agent` and
`use_documents` are enabled.

## Tests

The test suite creates an isolated `agent_test` PostgreSQL database and replaces
the real LLM, Redis, Qdrant, and ingestion queue with deterministic fakes. Create
the database before the first test run:

```bash
docker exec ai-agent-postgres-1 psql -U agent -d postgres \
  -c "CREATE DATABASE agent_test;"
```

The container name may differ; verify it with `docker compose ps`.

Run tests from `backend`:

```bash
pytest -q
```

Tests cover:

- Registration, login, JWT protection, and password handling
- Conversation ownership and CRUD behavior
- Chat history, title generation, normal replies, and SSE streaming
- Redis rate limiting and expected 429 responses
- LLM and streaming error behavior
- Document upload, extraction errors, retry, ownership, deletion, and RAG citations
- Idempotent vector indexing, worker recovery, transient job retries, and
  deletion during ingestion

## How to approach this project

1. **Start with the data model.** Read `models.py` and the initial Alembic
   migration. Trace `User -> Conversation -> Message`, cascade deletes, UUID
   keys, and timestamps.
2. **Follow one HTTP request.** Start with registration, then login. Read the
   router, Pydantic schema, database session, password helper, and JWT
   dependency in that order.
3. **Study ownership.** In `conversations.py`, inspect
   `get_owned_conversation` and every conversation route. Notice that it joins
   ownership to every lookup instead of trusting a client-supplied user ID.
4. **Trace a normal chat turn.** Follow `prepare_turn`, `add_message`,
   `load_history`, `to_lc_messages`, `ainvoke`, and the final database save.
   Observe why the code commits before a slow LLM call.
5. **Compare normal and streaming chat.** Study `stream_message`, `sse`,
   `save_partial`, and cancellation handling. Then decide when JSON is a better
   fit than SSE.
6. **Study rate limiting.** Map the Redis key
   `rl:chat:<user-id>:<time-window>` and fixed 60-second window. Discuss what
   changes under Redis failures and distributed deployment.
7. **Use the branches as diffs, not just snapshots.** Rebuild each milestone
   mentally, then compare commits. Reproduce the code in a separate scratch
   branch without copying the final implementation blindly.
8. **Run and extend the tests.** First read `conftest.py` to understand
   dependency overrides. Then change a requirement and add the smallest failing
   test before modifying code.
9. **Trace durable ingestion.** Follow an upload through local file storage,
   the ARQ job, the worker, vector indexing, and the final database status. Then
   inspect retry and deletion races.

## Good learning exercises

- Add pagination and sorting to conversation listing.
- Record failed login attempts or expose an account lockout policy.
- Add refresh tokens and a configurable JWT lifetime.
- Replace fixed-window rate limiting with a sliding-window algorithm.
- Add Redis or database tests for concurrent chat turns.
- Track conversation usage by token count.
- Add an integration that actually retrieves context from Qdrant.
- Add a cancellation test for streamed client disconnects.
- Introduce structured logs and request IDs.
- Add a small frontend and keep it as a separate project layer.

## Suggested code-reading order

For the first pass, read in this order:

1. `docker-compose.yml`
2. `backend/app/core/config.py`
3. `backend/app/db/models.py`
4. `backend/alembic/versions/20ed86073f53_initial_schema.py`
5. `backend/app/api/auth.py`
6. `backend/app/api/deps.py`
7. `backend/app/api/conversations.py`
8. `backend/app/services/chat.py`
9. `backend/app/services/llm.py`
10. `backend/app/api/rate_limit.py`
11. `backend/tests/conftest.py`
12. `backend/tests/test_chat.py`

## Maintenance notes

- Keep secrets out of Git. `backend/.env` is intentionally local configuration;
  only `backend/.env.example` should be committed.
- `docker-compose.yml` starts infrastructure only; the FastAPI server is run
  separately with Uvicorn.
- Live Groq calls require network access and a valid API key.
- The test suite uses fakes, so it can verify application behavior without a
  real provider or Redis server.
- PDF ingestion extracts embedded text only; scanned or image-only PDFs need
  OCR, which is not implemented. Original files use local shared storage, so a
  multi-host deployment must provide a shared persistent volume or object
  storage. The worker recovers stale `processing` rows at startup; it does not
  continuously poll for newly stale jobs.
- Metrics are process-local: scrape both the API and worker exporters. The
  worker exporter is unauthenticated and should not be exposed publicly.