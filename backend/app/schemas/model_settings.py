from typing import Annotated, Literal, Self

from pydantic import (
    BaseModel,
    Field,
    SecretStr,
    StringConstraints,
    field_validator,
    model_validator,
)

ModelProvider = Literal["groq", "ollama"]
ModelName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
]


class ModelSettingsUpdate(BaseModel):
    provider: ModelProvider
    model: ModelName
    api_key: SecretStr | None = Field(default=None, exclude=True)

    @field_validator("api_key")
    @classmethod
    def reject_empty_api_key(cls, value: SecretStr | None) -> SecretStr | None:
        if value is not None and not value.get_secret_value().strip():
            raise ValueError("API key must not be empty")
        if value is not None and len(value.get_secret_value()) > 512:
            raise ValueError("API key is too long")
        return value

    @model_validator(mode="after")
    def reject_key_for_ollama(self) -> Self:
        if self.provider == "ollama" and self.api_key is not None:
            raise ValueError("Ollama does not use an API key")
        return self


class ModelSettingsResponse(BaseModel):
    provider: ModelProvider
    model: str
    api_key_configured: bool
    user_api_key_configured: bool
    ollama_available: bool
    ollama_models: list[str]
