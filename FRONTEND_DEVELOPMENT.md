# Frontend Development Handoff

This document is a build brief for an AI coding agent implementing the web UI
for this repository. Read it before changing files. Treat the FastAPI routes and
Pydantic schemas under `backend/app` as the source of truth if any detail here
drifts.

## Project context

This repository contains a FastAPI backend and infrastructure configuration,
plus user-created frontend work under `frontend/`. The product is an
authenticated AI chat service with conversation history, optional document
retrieval, document upload/ingestion, opt-in agent tools, and per-user model
provider settings. The API currently supports Groq and Ollama; other cloud
providers and arbitrary provider URLs are not supported.

### Build brief for the implementation agent

- Inspect the existing `frontend/` files first. Preserve and extend that
  user-created work; do not replace or overwrite it. If the frontend is empty
  in another checkout, use React, Vite, and TypeScript. Keep the existing
  backend structure and behavior intact.
- Implement the API integration described below; do not hardcode successful
  chat replies or make mock behavior look like a real response.
- Use a typed API client and keep API details out of presentational components.
- Make a functional, responsive, accessible UI rather than a static mockup.
- Do not put Groq, Tavily, database, or JWT signing secrets in the browser.
- Add focused frontend tests for API handling and user-visible core flows, and
  document the frontend's install and run commands when the app is created.
- Implement model selection through the authenticated `/model-settings` API.
  Do not add providers or configurable API URLs that the backend does not
  support.

## Local development and API connection

- The API base URL is `http://localhost:8000`; its interactive API reference is
  at `http://localhost:8000/docs`.
- Configure the frontend API URL through a public build-time variable such as
  `VITE_API_BASE_URL`, defaulting to `http://localhost:8000`. Do not hardcode the
  URL throughout the codebase.
- The backend only allows explicitly configured browser origins. For a Vite
  development server on its default port, set this in `backend/.env` and restart
  the API:

  ```dotenv
  CORS_ALLOWED_ORIGINS='["http://localhost:5173"]'
  ```

  Never use a wildcard origin. CORS credentials are disabled; use the bearer
  token header described below.
- The API can start without a working live model call, but live chat requires a
  valid `GROQ_API_KEY` in the backend environment. The backend test suite uses
  fake models. When the key is unavailable, use explicit frontend test mocks or
  fixtures; do not silently substitute fake production responses.
- PostgreSQL, Redis, and Qdrant are backend dependencies. The API and document
  worker are separate processes; the UI must display processing/failure states
  rather than assuming an upload is indexed immediately.

## Authentication

All conversation, document, and agent-tool routes require:

```http
Authorization: Bearer <access_token>
```

| Method and path | Request | Result |
|---|---|---|
| `POST /auth/register` | JSON: `{ "email": "...", "password": "..." }` | New account: `201` with `{id,email}`. Password length is 8–72 characters. |
| `POST /auth/login` | Form URL encoded: `username=<email>&password=<password>` | `200` with `{access_token, token_type}`; token type is `bearer`. |
| `GET /auth/me` | Bearer token | Current user `{id,email}`. |
| `POST /auth/logout` | No body | Guidance to discard the token; it does not revoke it. |

Registration normally returns a user object, but registering an existing email
with its matching password can return a token. The UI may direct users to log in
after registration to keep the flow predictable.

Access tokens expire after 60 minutes. There is no refresh-token endpoint.
Store the token in tab-scoped `sessionStorage` so a page reload can restore the
session, and validate it with `GET /auth/me` before rendering the workspace.
Clear it on logout or when a request returns `401`; expired sessions must return
to sign-in. Do not persist tokens in `localStorage`. The API's logout endpoint
does not invalidate already-issued tokens.

## API contract

IDs are UUID strings and timestamps are ISO-8601 strings. Use the actual HTTP
status and response body rather than assuming every response is JSON (streaming
chat is `text/event-stream`, and successful deletes return `204` with no body).

### Conversations and messages

| Method and path | Request | Result |
|---|---|---|
| `GET /conversations?limit=50&offset=0` | Optional pagination query | Array of the signed-in user's conversations, newest first. `limit` is 1–100; there is no total-count field. |
| `POST /conversations` | JSON `{ "title": "New chat" }`; title optional, max 255 chars | `201` conversation `{id,title,created_at}`. |
| `GET /conversations/{id}` | — | Conversation plus its ordered `messages`. |
| `PATCH /conversations/{id}` | JSON `{ "title": "..." }` | Renamed conversation. |
| `DELETE /conversations/{id}` | — | `204`; messages are deleted with the conversation. |
| `POST /conversations/{id}/messages` | Chat JSON below | `201` assistant `MessageOut`. |
| `POST /conversations/{id}/messages/stream` | Same chat JSON; direct chat only | SSE response described below. |

Chat request:

```json
{
  "content": "Summarize my notes about the Orion project",
  "use_documents": false,
  "use_agent": false,
  "document_ids": null
}
```

`content` is required, trimmed, and 1–8,000 characters. `use_documents` and
`use_agent` default to `false`. `document_ids` is optional, accepts at most 20
UUIDs, and restricts retrieval to those of the current user's documents; when
omitted, document search can use all of that user's documents.

The assistant response has `id`, `role`, `content`, optional `sources`, and
`created_at`. Conversation detail includes user and assistant messages. The
first message can replace the default `"New chat"` title automatically.

### Streaming chat

Use `fetch` with a `POST`, JSON body, and the bearer header, then parse the
response stream as Server-Sent Events. Native `EventSource` is not suitable:
this route requires `POST` and a custom `Authorization` header. Parse complete
SSE frames across arbitrary network chunks; do not assume one network chunk is
one event.

Events:

| Event | Data | UI behavior |
|---|---|---|
| `sources` | `{ "sources": [...] }` | Arrives before tokens when document retrieval is requested; show citations with the pending answer. |
| `token` | `{ "text": "..." }` | Append text to the in-progress assistant message. |
| `done` | `{ "id": "...", "created_at": "..." }` | Mark the answer complete and refresh conversation detail if needed. |
| `error` | `{ "detail": "..." }` | Show an error state; a partial assistant response may already have been saved. |

An HTTP error can arrive before streaming begins; check `response.ok` and parse
the normal API error body before reading the event stream. Use an
`AbortController` for user cancellation. A disconnected stream may save its
partial assistant text, so refresh the conversation after cancellation. Agent
mode is not supported on the streaming endpoint; disable or explain that
combination in the UI.

### Documents

| Method and path | Request | Result |
|---|---|---|
| `GET /documents?limit=50&offset=0` | Optional pagination query | Array of the current user's documents; page limits match conversations. |
| `POST /documents` | `multipart/form-data` with field `file` | `202` document record; ingestion continues asynchronously. |
| `GET /documents/{id}` | — | Current document status and metadata. |
| `POST /documents/{id}/retry` | — | `202`; retries only a failed document whose original upload remains available. |
| `DELETE /documents/{id}` | — | `204`; removes the document and its indexed chunks. |

Uploads currently accept PDF, TXT, and Markdown files. The default maximum size
is 10 MB and is controlled by backend configuration. When using `FormData`, let
the browser set the multipart `Content-Type` boundary; do not set that header
manually.

Display `filename`, `size_bytes`, `content_type`, `status`, `chunk_count`,
`error`, and `created_at` as appropriate. Statuses include `processing`,
`ready`, `failed`, and the transient `deleting`; there is no `queued` status.
Poll the document or list endpoint at a modest interval while processing, stop
polling when it is `ready` or `failed`, and allow manual refresh. Show the
backend's safe `error` text for failed ingestion and offer retry only when
status is `failed`. There is no document-preview/download endpoint in the
current API.

PDF processing extracts embedded text only; scanned or image-only PDFs are not
OCR'd.

### Agent tools and citations

`GET /agents/tools` (authenticated) returns an array with `name`, `available`,
`request_flag`, and `reason`. Use it to explain that calculator is available,
document search requires `use_documents: true`, and web search may be
unavailable when `TAVILY_API_KEY` is not configured.

Agent orchestration is opt-in with `"use_agent": true` on the non-streaming
chat route. Document search requires both `use_agent` and `use_documents`.
Agent citations and direct-RAG citations are included in `MessageOut.sources`.
Each source can contain:

```json
{
  "index": 1,
  "kind": "document",
  "document_id": "uuid",
  "filename": "notes.pdf",
  "page": 2,
  "chunk_index": 0,
  "score": 0.81,
  "snippet": "Relevant extracted text...",
  "url": null,
  "title": null
}
```

For web citations, `kind` is `"web"` and `url`/`title` may be populated. Render
citations as readable source cards (filename, page, snippet; or title and link
for web results). There is no endpoint to open a citation at a page in the
original document.

## Model provider settings

Per-user provider selection is available through the authenticated API:

| Method and path | Behavior |
|---|---|
| `GET /model-settings` | Returns the selected provider/model, key-configured flags, Ollama reachability, and installed Ollama models. |
| `PUT /model-settings` | Saves `{ "provider": "groq" | "ollama", "model": "...", "api_key": "..."? }` for the signed-in user. |
| `DELETE /model-settings/groq-key` | Removes the user's saved Groq key; returns `204`. |

Only `groq` and `ollama` are currently supported. Do not show any other cloud
provider or accept a user-supplied provider URL. For Groq, the model is entered
as a model name. An API key may be supplied or replaced; if omitted, the
backend keeps an existing personal key or can use its server-level
`GROQ_API_KEY`. The response contains only `api_key_configured` and
`user_api_key_configured` booleans; never display or persist the submitted key
in the browser. The backend encrypts personal keys before database storage.

Ollama requires no API key. `GET /model-settings` checks whether Ollama is
reachable from the backend and returns the installed model names. Use this same
endpoint for the UI's connection check; there is no separate test endpoint.
Saving an Ollama selection through `PUT /model-settings` validates that the
model is currently installed.

“Local” Ollama means the machine or network where the backend runs, not
automatically the browser user's computer. The backend's `OLLAMA_BASE_URL`
defaults to `http://localhost:11434`. If the API runs in Docker,
`localhost:11434` refers to the container; configure a host-reachable URL in
the backend environment. Provider selection is per user. Do not silently fall
back to Groq or another cloud provider if Ollama is unavailable.

## Admin panel

Show the admin navigation and panel only when `GET /auth/me` returns
`role: "admin"`. Use `GET /admin/overview` for account totals and server-level
Groq/Ollama status, and page through accounts with
`GET /admin/users?limit=100&offset=0`. Update a user's `role` and/or
`is_active` with `PATCH /admin/users/{user_id}`. Use `GET /health/ready` to
display dependency readiness.

Do not expose private conversations, documents, passwords, or personal API
keys. Preserve backend safeguards for self-modification, environment-allowlisted
administrators, and the last active administrator; display conflict errors
instead of reporting a successful change. See
[`docs/ADMIN_PANEL.md`](docs/ADMIN_PANEL.md) for administrator setup and policy.

### User-facing Ollama guide

Include a short, accessible guide in the provider settings UI and link to the
maintained [`docs/OLLAMA_SETUP.md`](docs/OLLAMA_SETUP.md). The guide should
explain:

1. Install and start Ollama on the machine reachable by the backend.
2. Download a model with `ollama pull <model-name>` and confirm it with
   `ollama list`.
3. Configure the backend's `OLLAMA_BASE_URL` if needed and select an installed
   model.
4. Test the connection in the UI and show actionable errors when Ollama is
   stopped, unreachable, or missing the selected model.
5. Explain that prompts go to the configured Ollama host in local mode, while
   cloud providers receive prompts at their provider. Explain the machine's
   hardware limits and that response speed/model quality depend on the chosen
   model.

The UI should clearly separate **Ollama (no key)** from **Groq (cloud; API key
optional when the server key is configured)**, show the active provider/model
in chat, and provide Ollama connection status plus a check action. The API-key
form must be masked and offer save, replace, and remove actions without ever
redisplaying the saved value. Provider errors must not cause a silent switch
to another destination.

## Error handling and security

- Most errors use `{ "detail": "...", "request_id": "..." }`. Request
  validation errors use `{ "detail": "Invalid request", "errors":
  [{"field": "...", "code": "..."}], "request_id": "..." }`; they intentionally
  do not include submitted values.
- A request ID is also returned in `X-Request-ID` for ordinary API responses.
  Include it in a support/debug display when useful, but never log passwords,
  access tokens, prompts, or uploaded content.
- Treat `401` as an expired/invalid session and prompt for sign-in. Show safe
  `detail` messages for expected `4xx`/`5xx` responses. For `422`, display
  field-level validation feedback where possible. Do not expose stack traces or
  internal error messages.
- HTTP errors may have non-JSON responses in streaming or infrastructure
  failures; parse defensively and keep a useful generic fallback.
- All data is user-scoped. Do not send a user ID in requests to choose whose
  conversations or documents are visible.

## Suggested UI scope

1. **Authentication:** sign-in and registration forms with validation,
   loading, duplicate-account, and invalid-credentials states.
2. **Chat workspace:** responsive conversation sidebar, create/rename/delete
   actions, message history, composer, loading/streaming states, and a clear
   empty state. Support normal chat, optional document retrieval, and optional
   agent mode with an explanation of the streaming restriction.
3. **Documents:** upload, processing progress/status, failure text and retry,
   deletion confirmation, and pagination/load-more behavior.
4. **Sources:** display source cards alongside assistant messages and streamed
   answers.
5. **Tool availability:** expose available agent tools and explain requirements
   without promising unavailable integrations.
6. **Model settings:** connect the Ollama/Groq choice, Ollama connection check,
   safe personal Groq key management, and in-app setup guide to the existing
   `/model-settings` endpoints.
7. **Admin panel:** show account and service status to administrators, paginate
   accounts, and support guarded role/activation changes through the `/admin`
   APIs without exposing private user data.

Prefer a focused application shell with navigation between Chat and Documents.
On small screens, collapse the conversation list into a drawer. Preserve the
current input and show clear progress/errors during long requests. Provide
keyboard-accessible controls, visible focus, labels for form fields, and
announced streaming/loading states. Render assistant Markdown with raw HTML
disabled or sanitized.

Suggested initial code organization:

```text
frontend/
  src/
    api/             typed HTTP client, auth header, error parsing
    features/
      auth/
      chat/
      documents/
    components/      shared accessible UI components
    types/           API request/response types
```

Keep the API base URL and token handling in one place. Keep streaming parsing
separate from ordinary JSON requests. Use fixtures or mocked API responses for
UI tests so tests do not require a live Groq key; keep those mocks clearly
isolated from the production API client.

## Definition of done

- A new developer can install and run the frontend using documented commands.
- Login/register, protected API calls, expiry handling, logout, and CORS setup
  work against the existing backend.
- Users can create and browse conversations, send direct and streamed chat,
  cancel a stream, and view persisted history.
- Document upload/status/retry/delete and pagination use the existing API
  rather than browser-only fake state.
- Document and web citations render correctly; unavailable tools and the
  unsupported agent-streaming combination are explained.
- Users can select Groq or Ollama, check Ollama connectivity and installed
  models, and save/replace/remove personal Groq keys without exposing key
  values; Ollama setup instructions are available in-app and in
  `docs/OLLAMA_SETUP.md`.
- Administrators can review service/account status and manage account roles
  and activation safely; non-admin users cannot access administrator UI or
  endpoints, and private account data is never exposed.
- Loading, empty, network, validation, unauthorized, and server-error states
  are handled accessibly and do not leak secrets or user data.
- Frontend tests/build pass, and no backend behavior or secrets were changed
  just to make the UI appear functional.
