import pytest

from app.core.config import settings


@pytest.mark.asyncio
async def test_admin_routes_require_admin_role(client, make_user):
    headers = await make_user("member@example.com")

    response = await client.get("/admin/users", headers=headers)

    assert response.status_code == 403


@pytest.mark.asyncio
async def test_allowlisted_admin_can_manage_accounts_and_view_overview(
    client, make_user, monkeypatch
):
    from app.api import admin

    async def no_ollama():
        return False, []

    monkeypatch.setattr(settings, "admin_emails", ["root@example.com"])
    monkeypatch.setattr(admin, "discover_ollama_models", no_ollama)
    admin_headers = await make_user("root@example.com")
    member_headers = await make_user("member@example.com")

    overview = await client.get("/admin/overview", headers=admin_headers)
    assert overview.status_code == 200
    assert overview.json()["user_count"] == 2
    assert overview.json()["admin_count"] == 1

    users_response = await client.get("/admin/users", headers=admin_headers)
    member = next(
        user for user in users_response.json() if user["email"] == "member@example.com"
    )
    updated = await client.patch(
        f"/admin/users/{member['id']}",
        headers=admin_headers,
        json={"role": "admin"},
    )
    assert updated.status_code == 200
    assert updated.json()["role"] == "admin"

    deactivated = await client.patch(
        f"/admin/users/{member['id']}",
        headers=admin_headers,
        json={"is_active": False},
    )
    assert deactivated.status_code == 200
    assert deactivated.json()["is_active"] is False
    assert (await client.get("/auth/me", headers=member_headers)).status_code == 401


@pytest.mark.asyncio
async def test_admin_cannot_remove_own_access_or_demote_bootstrap_admin(
    client, make_user, monkeypatch
):
    monkeypatch.setattr(settings, "admin_emails", ["root@example.com"])
    admin_headers = await make_user("root@example.com")
    member_headers = await make_user("member@example.com")
    admin_response = await client.get("/auth/me", headers=admin_headers)
    admin_id = admin_response.json()["id"]
    member_response = await client.get("/auth/me", headers=member_headers)
    member_id = member_response.json()["id"]

    self_update = await client.patch(
        f"/admin/users/{admin_id}",
        headers=admin_headers,
        json={"is_active": False},
    )
    assert self_update.status_code == 409

    promoted = await client.patch(
        f"/admin/users/{member_id}",
        headers=admin_headers,
        json={"role": "admin"},
    )
    assert promoted.status_code == 200

    bootstrap_update = await client.patch(
        f"/admin/users/{admin_id}",
        headers=member_headers,
        json={"role": "user"},
    )
    assert bootstrap_update.status_code == 409


@pytest.mark.asyncio
async def test_existing_allowlisted_account_becomes_admin_on_login(
    client, monkeypatch
):
    await client.post(
        "/auth/register",
        json={"email": "future-admin@example.com", "password": "password123"},
    )
    monkeypatch.setattr(settings, "admin_emails", ["future-admin@example.com"])

    login = await client.post(
        "/auth/login",
        data={"username": "future-admin@example.com", "password": "password123"},
    )
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    response = await client.get("/admin/users", headers=headers)
    assert response.status_code == 200
