import logging

import httpx
from cryptography.fernet import Fernet, InvalidToken

from app.core.config import settings

logger = logging.getLogger(__name__)


class CredentialEncryptionError(Exception):
    pass


def _credential_cipher() -> Fernet:
    key = settings.provider_credentials_encryption_key
    if key is None or not key.get_secret_value():
        raise CredentialEncryptionError(
            "Provider credential encryption is not configured"
        )
    try:
        return Fernet(key.get_secret_value().encode())
    except (TypeError, ValueError) as exc:
        raise CredentialEncryptionError(
            "Provider credential encryption key is invalid"
        ) from exc


def encrypt_api_key(api_key: str) -> str:
    return _credential_cipher().encrypt(api_key.encode()).decode()


def decrypt_api_key(encrypted_api_key: str) -> str:
    try:
        return _credential_cipher().decrypt(encrypted_api_key.encode()).decode()
    except (InvalidToken, UnicodeDecodeError, TypeError, ValueError) as exc:
        raise CredentialEncryptionError(
            "Stored provider credentials cannot be decrypted"
        ) from exc


async def discover_ollama_models() -> tuple[bool, list[str]]:
    url = f"{settings.ollama_base_url.rstrip('/')}/api/tags"
    try:
        async with httpx.AsyncClient(
            timeout=settings.ollama_request_timeout_seconds
        ) as client:
            response = await client.get(url)
            response.raise_for_status()
            payload = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        logger.info("Ollama model discovery unavailable: %s", type(exc).__name__)
        return False, []

    if not isinstance(payload, dict) or not isinstance(payload.get("models"), list):
        logger.warning("Ollama model discovery returned an invalid response")
        return False, []

    models = {
        model["name"]
        for model in payload["models"]
        if isinstance(model, dict)
        and isinstance(model.get("name"), str)
        and model["name"].strip()
    }
    return True, sorted(models)
