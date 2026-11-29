from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.config import settings
from app.db.models import User, UserModelSettings
from app.db.session import get_db
from app.schemas.model_settings import ModelSettingsResponse, ModelSettingsUpdate
from app.services.model_providers import (
    CredentialEncryptionError,
    discover_ollama_models,
    encrypt_api_key,
)

router = APIRouter(prefix="/model-settings", tags=["model settings"])


def _server_groq_key_is_configured() -> bool:
    return bool(
        settings.groq_api_key
        and settings.groq_api_key.get_secret_value().strip()
    )


async def _response_for(
    user_settings: UserModelSettings | None,
    ollama_status: tuple[bool, list[str]] | None = None,
) -> ModelSettingsResponse:
    provider = user_settings.provider if user_settings else "groq"
    model = user_settings.model if user_settings else settings.groq_model
    user_key_configured = bool(user_settings and user_settings.encrypted_api_key)
    if ollama_status is None:
        ollama_status = await discover_ollama_models()
    ollama_available, ollama_models = ollama_status
    return ModelSettingsResponse(
        provider=provider,
        model=model,
        api_key_configured=(
            provider == "groq"
            and (user_key_configured or _server_groq_key_is_configured())
        ),
        user_api_key_configured=user_key_configured,
        ollama_available=ollama_available,
        ollama_models=ollama_models,
    )


@router.get("", response_model=ModelSettingsResponse)
async def get_model_settings(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    user_settings = await db.get(UserModelSettings, user.id)
    return await _response_for(user_settings)


@router.put("", response_model=ModelSettingsResponse)
async def update_model_settings(
    data: ModelSettingsUpdate,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    user_settings = await db.get(UserModelSettings, user.id)
    ollama_status = None

    encrypted_api_key = (
        user_settings.encrypted_api_key if user_settings is not None else None
    )
    if data.api_key is not None:
        try:
            encrypted_api_key = encrypt_api_key(data.api_key.get_secret_value())
        except CredentialEncryptionError as exc:
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "Secure API key storage is not configured on this server",
            ) from exc

    if data.provider == "groq" and not (
        encrypted_api_key or _server_groq_key_is_configured()
    ):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "A Groq API key is required to select the Groq provider",
        )

    if data.provider == "ollama":
        ollama_status = await discover_ollama_models()
        available, models = ollama_status
        if not available:
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "Ollama is unavailable. Start Ollama on the backend host and try again.",
            )
        if data.model not in models:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "Select a model currently installed in Ollama",
            )

    if user_settings is None:
        user_settings = UserModelSettings(
            user_id=user.id,
            provider=data.provider,
            model=data.model,
            encrypted_api_key=encrypted_api_key,
        )
        db.add(user_settings)
    else:
        user_settings.provider = data.provider
        user_settings.model = data.model
        user_settings.encrypted_api_key = encrypted_api_key

    await db.commit()
    await db.refresh(user_settings)
    return await _response_for(user_settings, ollama_status)


@router.delete("/groq-key", status_code=status.HTTP_204_NO_CONTENT)
async def delete_groq_api_key(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    user_settings = await db.get(UserModelSettings, user.id)
    if user_settings is not None and user_settings.encrypted_api_key is not None:
        user_settings.encrypted_api_key = None
        await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
