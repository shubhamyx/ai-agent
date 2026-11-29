import pytest
from pydantic import ValidationError

from app.core.config import Settings


def test_settings_require_a_strong_jwt_secret():
    with pytest.raises(ValidationError):
        Settings(
            groq_api_key="not-used-in-this-test",
            database_url="postgresql+asyncpg://localhost/agent",
            jwt_secret="too-short",
        )


def test_settings_reject_wildcard_cors_origins():
    with pytest.raises(ValidationError):
        Settings(
            groq_api_key="not-used-in-this-test",
            database_url="postgresql+asyncpg://localhost/agent",
            jwt_secret="x" * 32,
            cors_allowed_origins=["*"],
        )


def test_settings_reject_invalid_ollama_base_urls():
    with pytest.raises(ValidationError):
        Settings(
            database_url="postgresql+asyncpg://localhost/agent",
            jwt_secret="x" * 32,
            ollama_base_url="ftp://localhost:11434",
        )
