# Admin panel

The admin panel supports account and access management, plus a view of service
readiness and model-provider availability. It does not expose private
conversations, uploaded documents, passwords, or personal API keys.

## Set up the first administrator

Add administrator email addresses to `ADMIN_EMAILS` in `backend/.env` as a JSON
array, for example:

```dotenv
ADMIN_EMAILS=["admin@example.com"]
```

Restart the backend after changing this setting.

Apply database migrations from `backend`:

```bash
alembic upgrade head
```

Register with an allowlisted address, or sign in with an existing account
using that address. The backend grants the administrator role on registration
or login. Keep at least one trusted address in the allowlist. Allowlisted
administrators cannot be disabled or demoted from the panel.

## What administrators can do

- View account counts, service readiness, configured server Groq status, and
  Ollama availability and installed model names.
- List accounts and promote/demote administrators or enable/disable accounts.
- Disabled accounts cannot sign in or use existing access tokens.

The backend enforces administrator authorization on every admin API request.
Administrators cannot change their own role or disable their own account.
Personal model-provider settings and API keys remain account-scoped; the
server-side credential-encryption key stays in the backend environment and is
never displayed in the panel.
