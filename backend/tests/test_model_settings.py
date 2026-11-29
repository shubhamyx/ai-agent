from types import SimpleNamespace
from uuid import uuid4

import pytest
import httpx
from cryptography.fernet import Fernet
from pydantic import SecretStr

from app.core.config import settings
from app.db.models import UserModelSettings
from app.services import model_providers
from app.services.model_providers import decrypt_api_key, encrypt_api_key


@pytest.mark.asyncio
async def test_model_settings_require_authentication(client):
    response = await client.get("/model-settings")
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_ollama_settings_are_scoped_to_the_authenticated_user(
    client, make_user, monkeypatch
):
    from app.api import model_settings

    async def available_models():
        return True, ["qwen3:8b"]

    monkeypatch.setattr(model_settings, "discover_ollama_models", available_models)
    user_headers = await make_user("first@example.com")
    other_headers = await make_user("second@example.com")

    updated = await client.put(
        "/model-settings",
        headers=user_headers,
        json={"provider": "ollama", "model": "qwen3:8b"},
    )
    assert updated.status_code == 200
    assert updated.json()["provider"] == "ollama"
    assert updated.json()["ollama_models"] == ["qwen3:8b"]

    other_user_settings = await client.get("/model-settings", headers=other_headers)
    assert other_user_settings.status_code == 200
    assert other_user_settings.json()["provider"] == "groq"
    assert other_user_settings.json()["user_api_key_configured"] is False


@pytest.mark.asyncio
async def test_groq_key_is_not_returned_and_can_be_removed(
    client, make_user, monkeypatch
):
    from app.api import model_settings

    async def no_ollama_models():
        return False, []

    monkeypatch.setattr(model_settings, "discover_ollama_models", no_ollama_models)
    monkeypatch.setattr(
        settings,
        "provider_credentials_encryption_key",
        SecretStr(Fernet.generate_key().decode()),
    )
    monkeypatch.setattr(settings, "groq_api_key", None)
    headers = await make_user("key-owner@example.com")
    secret = "gsk_user_supplied_test_secret"

    saved = await client.put(
        "/model-settings",
        headers=headers,
        json={"provider": "groq", "model": "llama-3.3-70b-versatile", "api_key": secret},
    )
    assert saved.status_code == 200
    assert saved.json()["user_api_key_configured"] is True
    assert secret not in saved.text

    removed = await client.delete("/model-settings/groq-key", headers=headers)
    assert removed.status_code == 204
    current = await client.get("/model-settings", headers=headers)
    assert current.json()["user_api_key_configured"] is False
    assert current.json()["api_key_configured"] is False


@pytest.mark.asyncio
async def test_groq_key_requires_encryption_configuration(
    client, make_user, monkeypatch
):
    monkeypatch.setattr(settings, "provider_credentials_encryption_key", None)
    monkeypatch.setattr(settings, "groq_api_key", None)
    headers = await make_user("unencrypted-key@example.com")

    response = await client.put(
        "/model-settings",
        headers=headers,
        json={
            "provider": "groq",
            "model": "llama-3.3-70b-versatile",
            "api_key": "secret",
        },
    )

    assert response.status_code == 503
    assert "secret" not in response.text


@pytest.mark.asyncio
async def test_llm_factory_uses_the_users_ollama_model(monkeypatch):
    from app.services import llm

    selected = {}
    user = SimpleNamespace(id=uuid4())

    class FakeOllama:
        def __init__(self, **kwargs):
            selected.update(kwargs)

    class FakeDatabase:
        async def get(self, model_type, user_id):
            assert model_type is UserModelSettings
            assert user_id == user.id
            return UserModelSettings(
                user_id=user_id, provider="ollama", model="qwen3:8b"
            )

    monkeypatch.setattr(llm, "ChatOllama", FakeOllama)

    await llm.get_llm(user=user, db=FakeDatabase())

    assert selected["model"] == "qwen3:8b"
    assert selected["base_url"] == settings.ollama_base_url


@pytest.mark.asyncio
async def test_llm_factory_decrypts_the_users_groq_key(monkeypatch):
    from app.services import llm

    api_key = "gsk_user_provider_key"
    monkeypatch.setattr(
        settings,
        "provider_credentials_encryption_key",
        SecretStr(Fernet.generate_key().decode()),
    )
    monkeypatch.setattr(settings, "groq_api_key", None)
    encrypted_api_key = encrypt_api_key(api_key)
    user = SimpleNamespace(id=uuid4())
    selected = {}

    class FakeGroq:
        def __init__(self, **kwargs):
            selected.update(kwargs)

    class FakeDatabase:
        async def get(self, model_type, user_id):
            assert model_type is UserModelSettings
            assert user_id == user.id
            return UserModelSettings(
                user_id=user_id,
                provider="groq",
                model="llama-3.3-70b-versatile",
                encrypted_api_key=encrypted_api_key,
            )

    monkeypatch.setattr(llm, "ChatGroq", FakeGroq)

    await llm.get_llm(user=user, db=FakeDatabase())

    assert selected["api_key"] == api_key
    assert selected["model"] == "llama-3.3-70b-versatile"


def test_provider_credentials_are_encrypted_and_decryptable(monkeypatch):
    key = Fernet.generate_key().decode()
    monkeypatch.setattr(
        settings, "provider_credentials_encryption_key", SecretStr(key)
    )
    api_key = "gsk_private_test_value"

    encrypted = encrypt_api_key(api_key)

    assert encrypted != api_key
    assert api_key not in encrypted
    assert decrypt_api_key(encrypted) == api_key


@pytest.mark.asyncio
async def test_ollama_discovery_reads_models_from_the_backend_host(monkeypatch):
    original_client = httpx.AsyncClient

    async def handler(request):
        assert str(request.url) == "http://localhost:11434/api/tags"
        return httpx.Response(
            200,
            json={"models": [{"name": "qwen3:8b"}, {"name": "llama3.2:latest"}]},
        )

    monkeypatch.setattr(
        model_providers.httpx,
        "AsyncClient",
        lambda **kwargs: original_client(
            transport=httpx.MockTransport(handler), **kwargs
        ),
    )

    available, models = await model_providers.discover_ollama_models()

    assert available is True
    assert models == ["llama3.2:latest", "qwen3:8b"]
