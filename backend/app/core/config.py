from pathlib import Path
from urllib.parse import urlsplit

from pydantic import EmailStr, Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

ENV_FILE = Path(__file__).resolve().parents[2] / ".env"

class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=ENV_FILE, extra="ignore")

    groq_api_key: SecretStr | None = None
    groq_model: str = "openai/gpt-oss-120b"
    provider_credentials_encryption_key: SecretStr | None = None
    ollama_base_url: str = "http://localhost:11434"
    ollama_request_timeout_seconds: float = Field(default=3, gt=0, le=30)
    admin_emails: list[EmailStr] = Field(default_factory=list)
    database_url: str
    redis_url: str = "redis://localhost:6379/0"
    qdrant_url: str = "http://localhost:6333"
    # qdrant_collection: str = "user_documents"
    document_storage_path: Path = Path("data/documents")
    document_max_size_mb: int = Field(default=10, ge=1)
    jwt_secret: SecretStr = Field(min_length=32)
    cors_allowed_origins: list[str] = Field(default_factory=list)
    chat_rate_limit_per_minute: int = 10
    auth_login_rate_limit_per_minute: int = Field(default=10, ge=1)
    auth_register_rate_limit_per_minute: int = Field(default=5, ge=1)
    rate_limit_fail_open: bool = False
    embedding_model: str = "BAAI/bge-small-en-v1.5"
    qdrant_collection: str = "documents"
    chunk_size: int = 1000
    chunk_overlap: int = 150
    rag_top_k: int = 5
    tavily_api_key: str | None = None
    agent_max_steps: int = Field(default=6, ge=1, le=20)
    agent_timeout_seconds: int = Field(default=90, ge=1, le=300)
    worker_metrics_port: int = Field(default=9101, ge=1, le=65535)

    @field_validator("cors_allowed_origins")
    @classmethod
    def reject_wildcard_cors(cls, origins: list[str]) -> list[str]:
        if "*" in origins:
            raise ValueError("CORS origins must be explicit; wildcard origins are not allowed")
        return origins

    @field_validator("ollama_base_url")
    @classmethod
    def validate_ollama_base_url(cls, value: str) -> str:
        parsed = urlsplit(value)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.netloc
            or parsed.username
            or parsed.password
            or parsed.query
            or parsed.fragment
            or parsed.path not in {"", "/"}
        ):
            raise ValueError("Ollama base URL must be an HTTP(S) origin")
        return value.rstrip("/")


settings = Settings()
