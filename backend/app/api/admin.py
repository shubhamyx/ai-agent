import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import is_bootstrap_admin
from app.api.deps import get_admin_user
from app.core.config import settings
from app.db.models import User
from app.db.session import get_db
from app.schemas.admin import AdminOverview, AdminUserOut, AdminUserUpdate
from app.services.model_providers import discover_ollama_models

router = APIRouter(prefix="/admin", tags=["admin"])


def _admin_user_out(user: User) -> AdminUserOut:
    return AdminUserOut(
        id=user.id,
        email=user.email,
        role=user.role,
        is_active=user.is_active,
        created_at=user.created_at,
        is_bootstrap_admin=is_bootstrap_admin(user.email),
    )


@router.get("/overview", response_model=AdminOverview)
async def admin_overview(
    _: User = Depends(get_admin_user),
    db: AsyncSession = Depends(get_db),
):
    user_count = await db.scalar(select(func.count()).select_from(User)) or 0
    active_user_count = (
        await db.scalar(select(func.count()).select_from(User).where(User.is_active))
        or 0
    )
    admin_count = (
        await db.scalar(
            select(func.count())
            .select_from(User)
            .where(User.role == "admin", User.is_active)
        )
        or 0
    )
    ollama_available, ollama_models = await discover_ollama_models()
    server_key_configured = bool(
        settings.groq_api_key and settings.groq_api_key.get_secret_value().strip()
    )
    return AdminOverview(
        user_count=user_count,
        active_user_count=active_user_count,
        admin_count=admin_count,
        server_groq_key_configured=server_key_configured,
        ollama_available=ollama_available,
        ollama_models=ollama_models,
    )


@router.get("/users", response_model=list[AdminUserOut])
async def list_users(
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    _: User = Depends(get_admin_user),
    db: AsyncSession = Depends(get_db),
):
    users = await db.scalars(
        select(User)
        .order_by(User.created_at.desc(), User.id.desc())
        .limit(limit)
        .offset(offset)
    )
    return [_admin_user_out(user) for user in users.all()]


@router.patch("/users/{user_id}", response_model=AdminUserOut)
async def update_user(
    user_id: uuid.UUID,
    data: AdminUserUpdate,
    admin: User = Depends(get_admin_user),
    db: AsyncSession = Depends(get_db),
):
    # Serialize account changes so concurrent requests cannot remove every admin.
    await db.execute(select(User.id).order_by(User.id).limit(1).with_for_update())
    target = await db.get(User, user_id)
    if target is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "User not found")

    changes = data.model_dump(exclude_unset=True)
    role = changes.get("role", target.role)
    is_active = changes.get("is_active", target.is_active)
    if target.id == admin.id and (role != target.role or is_active != target.is_active):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "You cannot change your own administrator access",
        )
    if is_bootstrap_admin(target.email) and (role != "admin" or not is_active):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "An environment-configured administrator must remain active",
        )

    if target.role == "admin" and target.is_active and (role != "admin" or not is_active):
        active_admins = await db.scalar(
            select(func.count())
            .select_from(User)
            .where(User.role == "admin", User.is_active)
        )
        if active_admins is not None and active_admins <= 1:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "The last active administrator cannot be removed",
            )

    target.role = role
    target.is_active = is_active
    await db.commit()
    await db.refresh(target)
    return _admin_user_out(target)
