import uuid
from datetime import datetime
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, EmailStr, field_validator, model_validator


class AdminUserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: EmailStr
    role: Literal["user", "admin"]
    is_active: bool
    created_at: datetime
    is_bootstrap_admin: bool


class AdminUserUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["user", "admin"] | None = None
    is_active: bool | None = None

    @field_validator("role", "is_active")
    @classmethod
    def reject_null_update_values(cls, value):
        if value is None:
            raise ValueError("Update value must not be null")
        return value

    @model_validator(mode="after")
    def require_an_update(self) -> Self:
        if self.role is None and self.is_active is None:
            raise ValueError("At least one account field must be provided")
        return self


class AdminOverview(BaseModel):
    user_count: int
    active_user_count: int
    admin_count: int
    server_groq_key_configured: bool
    ollama_available: bool
    ollama_models: list[str]
