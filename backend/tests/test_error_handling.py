import uuid

from httpx import ASGITransport, AsyncClient

from app.api import documents as documents_api
from app.main import app


async def test_http_error_preserves_status_and_headers(client):
    response = await client.get("/auth/me")

    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"
    assert response.json()["request_id"] == response.headers["x-request-id"]


async def test_validation_error_omits_submitted_values_and_has_request_id(client):
    response = await client.post(
        "/auth/register",
        json={"email": "learner@example.com", "password": "x7Q"},
    )

    assert response.status_code == 422
    assert response.json()["detail"] == "Invalid request"
    assert response.json()["request_id"] == response.headers["x-request-id"]
    assert "learner@example.com" not in response.text
    assert "x7Q" not in response.text


async def test_unexpected_error_is_sanitized(client, make_user, monkeypatch):
    async def fail_lookup(*args, **kwargs):
        raise RuntimeError("sensitive internal detail")

    monkeypatch.setattr(documents_api, "get_owned_document", fail_lookup)
    headers = await make_user()
    transport = ASGITransport(app=app, raise_app_exceptions=False)
    async with AsyncClient(transport=transport, base_url="http://test") as local_client:
        response = await local_client.get(
            f"/documents/{uuid.uuid4()}", headers=headers
        )

    assert response.status_code == 500
    assert response.json()["detail"] == "Internal server error"
    assert response.json()["request_id"]
    assert "sensitive internal detail" not in response.text


async def test_cors_rejects_unconfigured_origin(client):
    response = await client.options(
        "/health/live",
        headers={
            "Origin": "https://untrusted.example",
            "Access-Control-Request-Method": "GET",
        },
    )

    assert response.status_code == 400
    assert "access-control-allow-origin" not in response.headers
