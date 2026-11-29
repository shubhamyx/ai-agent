# Ollama and model provider setup

The backend can use an Ollama server reachable from the backend host, or Groq
with an API key saved to the signed-in user's account. Provider selection is
per account; prompts are sent only to the selected provider.

## Use a local Ollama model

1. Install Ollama on the machine running the backend and start its service.
2. Download a model, for example:

   ```bash
   ollama pull qwen3:8b
   ```

3. Keep the default `OLLAMA_BASE_URL=http://localhost:11434` when the backend
   and Ollama run on the same host. If they run in separate containers, set
   this server-side environment variable to an Ollama address reachable from
   the backend container. This address is not user-controlled.
4. Apply the database migration from `backend`:

   ```bash
   alembic upgrade head
   ```

The authenticated `GET /model-settings` endpoint reports whether Ollama is
reachable and lists its installed model names. Select one of those names with
`PUT /model-settings`, using `{"provider":"ollama","model":"qwen3:8b"}`.

## Use a personal Groq API key

Set `PROVIDER_CREDENTIALS_ENCRYPTION_KEY` in the backend environment before
accepting personal keys. Generate a Fernet key with:

```bash
python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

Keep this key stable and private. User API keys are encrypted before they are
stored in the database, and the API returns only whether a key is configured.
Losing or rotating the encryption key makes previously stored user keys
undecryptable. Do not commit the value to source control.
Expose the API over HTTPS if it is reachable outside the local machine.

Save provider, model, and key using the authenticated `PUT /model-settings`
endpoint, for example:

```json
{
  "provider": "groq",
  "model": "llama-3.3-70b-versatile",
  "api_key": "your-groq-api-key"
}
```

The key is never included in the response. Remove a saved key with
`DELETE /model-settings/groq-key`. When a user's Groq key is absent, the
backend may use the server-level `GROQ_API_KEY` if configured.

## Connection status and privacy

The provider settings screen checks Ollama by refreshing `GET /model-settings`,
which reports whether the backend can reach its configured Ollama host and
lists installed models. If Ollama is unavailable, the UI explains that the
backend host cannot reach it; it does not switch the user's provider.

“Local” describes where Ollama runs relative to the backend. In Ollama mode,
prompts are sent to the Ollama host configured for the backend. In Groq mode,
prompts are sent to Groq. The browser does not connect directly to Ollama and
does not store personal API keys. The backend encrypts saved Groq keys and
returns only whether a key is configured.

Model quality and response speed depend on the selected model and the backend
host's available memory, CPU, and GPU. Larger models may need more memory and
can respond more slowly on limited hardware.
