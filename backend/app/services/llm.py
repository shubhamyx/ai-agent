from fastapi import Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage
from langchain_groq import ChatGroq
from langchain_ollama import ChatOllama

from app.api.deps import get_current_user
from app.core.config import settings
from app.db.models import User, UserModelSettings
from app.db.session import get_db
from app.services.model_providers import CredentialEncryptionError, decrypt_api_key

SYSTEM_PROMPT = "You are a helpful assistant. Be concise and accurate."

RAG_INSTRUCTIONS = (
    "Answer using the numbered context passages from the user's documents below. "
    "Cite the passages you use inline, like [1] or [2][3]. "
    "If the passages do not contain the answer, say you could not find it in the "
    "documents. Do not invent facts or citations.\n\n"
    "Context:\n{context}"
)


async def get_llm(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> BaseChatModel:
    user_settings = await db.get(UserModelSettings, user.id)
    provider = user_settings.provider if user_settings else "groq"
    model = user_settings.model if user_settings else settings.groq_model

    if provider == "ollama":
        return ChatOllama(
            model=model,
            base_url=settings.ollama_base_url,
            temperature=0.3,
        )

    if provider != "groq":
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "The configured model provider is unsupported",
        )

    if user_settings and user_settings.encrypted_api_key:
        try:
            api_key = decrypt_api_key(user_settings.encrypted_api_key)
        except CredentialEncryptionError as exc:
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "Stored model credentials cannot be decrypted; configure the server encryption key",
            ) from exc
    elif settings.groq_api_key and settings.groq_api_key.get_secret_value().strip():
        api_key = settings.groq_api_key.get_secret_value()
    else:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Configure a Groq API key or select an available Ollama model",
        )

    return ChatGroq(api_key=api_key, model=model, temperature=0.3)


def to_lc_messages(
    history: list[tuple[str, str]], context: str | None = None
) -> list[BaseMessage]:
    """history: (role, content) from the DB, oldest first.
    context: retrieved passages for RAG; None for plain chat."""
    system = SYSTEM_PROMPT
    if context is not None:
        system = f"{SYSTEM_PROMPT}\n\n{RAG_INSTRUCTIONS.format(context=context)}"

    msgs: list[BaseMessage] = [SystemMessage(content=system)]
    for role, content in history:
        if role == "user":
            msgs.append(HumanMessage(content=content))
        elif role == "assistant":
            msgs.append(AIMessage(content=content))
    return msgs
