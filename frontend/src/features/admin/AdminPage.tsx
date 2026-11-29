import { useCallback, useEffect, useState } from "react";
import { Activity, RefreshCw, ShieldCheck, Users } from "lucide-react";

import { ApiError, api } from "../../api/client";
import type { AdminOverview, AdminUser, ReadinessStatus } from "../../types";

interface AdminPageProps {
  token: string;
  currentUserId: string;
}

function errorMessage(error: unknown) {
  return error instanceof ApiError
    ? error.message
    : "Could not load the admin panel. Check your connection and try again.";
}

export default function AdminPage({ token, currentUserId }: AdminPageProps) {
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [readiness, setReadiness] = useState<ReadinessStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [savingUserId, setSavingUserId] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [nextOverview, nextUsers, nextReadiness] = await Promise.all([
        api.adminOverview(token),
        api.adminUsers(token),
        api.readiness(),
      ]);
      setOverview(nextOverview);
      setUsers(nextUsers);
      setReadiness(nextReadiness);
      setHasMore(nextUsers.length < nextOverview.user_count);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function loadMoreUsers() {
    if (loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      const moreUsers = await api.adminUsers(token, users.length);
      setUsers((current) => [...current, ...moreUsers]);
      setHasMore(users.length + moreUsers.length < (overview?.user_count ?? 0));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoadingMore(false);
    }
  }

  async function updateUser(user: AdminUser, patch: { role?: "user" | "admin"; is_active?: boolean }) {
    setSavingUserId(user.id);
    setError("");
    setFeedback("");
    try {
      const updated = await api.updateAdminUser(token, user.id, patch);
      setUsers((current) => current.map((item) => item.id === updated.id ? updated : item));
      setOverview((current) => current ? {
        ...current,
        active_user_count: current.active_user_count
          + (updated.is_active ? 1 : 0)
          - (user.is_active ? 1 : 0),
        admin_count: current.admin_count
          + (updated.role === "admin" && updated.is_active ? 1 : 0)
          - (user.role === "admin" && user.is_active ? 1 : 0),
      } : current);
      setFeedback(`Updated ${updated.email}.`);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSavingUserId(null);
    }
  }

  return (
    <section className="admin-page">
      <header className="admin-heading">
        <div>
          <p className="eyebrow">WORKSPACE OPERATIONS</p>
          <h1>Admin panel</h1>
          <p>Manage account access and review service and model-provider status.</p>
        </div>
        <button
          className="button button-secondary"
          type="button"
          onClick={() => void loadData()}
          disabled={loading || savingUserId !== null}
        >
          <RefreshCw size={14} /> Refresh
        </button>
      </header>

      {error && <p className="admin-message admin-error" role="alert">{error}</p>}
      {feedback && <p className="admin-message admin-feedback" role="status">{feedback}</p>}

      {loading && !overview ? (
        <p className="admin-loading" role="status">Loading admin overview…</p>
      ) : overview ? (
        <>
          <div className="admin-stat-grid">
            <article className="admin-stat-card"><Users size={17} /><span>Accounts</span><strong>{overview.user_count}</strong></article>
            <article className="admin-stat-card"><Activity size={17} /><span>Active accounts</span><strong>{overview.active_user_count}</strong></article>
            <article className="admin-stat-card"><ShieldCheck size={17} /><span>Administrators</span><strong>{overview.admin_count}</strong></article>
          </div>

          <section className="admin-section" aria-labelledby="admin-services-heading">
            <div className="admin-section-heading">
              <div><h2 id="admin-services-heading">Service status</h2><p>Readiness checks and provider availability from the backend.</p></div>
              <span className={`admin-status-pill ${readiness?.status === "ready" ? "healthy" : "unhealthy"}`}>
                <i /> {readiness?.status === "ready" ? "Ready" : "Degraded"}
              </span>
            </div>
            <div className="admin-health-grid">
              {Object.entries(readiness?.dependencies ?? {}).map(([name, status]) => (
                <div className="admin-health-item" key={name}>
                  <span>{name}</span>
                  <strong className={status === "ok" ? "healthy" : "unhealthy"}>{status}</strong>
                </div>
              ))}
              <div className="admin-health-item">
                <span>Ollama</span>
                <strong className={overview.ollama_available ? "healthy" : "unhealthy"}>
                  {overview.ollama_available ? "available" : "unavailable"}
                </strong>
              </div>
              <div className="admin-health-item">
                <span>Server Groq key</span>
                <strong className={overview.server_groq_key_configured ? "healthy" : "muted"}>
                  {overview.server_groq_key_configured ? "configured" : "not configured"}
                </strong>
              </div>
            </div>
            <p className="admin-model-list">
              Installed Ollama models: {overview.ollama_models.length
                ? overview.ollama_models.join(", ")
                : "none detected"}
            </p>
          </section>

          <section className="admin-section" aria-labelledby="admin-users-heading">
            <div className="admin-section-heading">
              <div><h2 id="admin-users-heading">User accounts</h2><p>Roles and active status control access to this workspace.</p></div>
              <span className="admin-user-count">{users.length} of {overview.user_count}</span>
            </div>
            <div className="admin-user-table" role="table" aria-label="User accounts">
              <div className="admin-user-row admin-user-header" role="row">
                <span role="columnheader">ACCOUNT</span>
                <span role="columnheader">ROLE</span>
                <span role="columnheader">STATUS</span>
                <span role="columnheader">ACTIONS</span>
              </div>
              {users.map((user) => {
                const locked = user.id === currentUserId || user.is_bootstrap_admin;
                return (
                  <div className="admin-user-row" role="row" key={user.id} aria-busy={savingUserId === user.id}>
                    <div className="admin-account-cell" role="cell">
                      <strong>{user.email}</strong>
                      <small>Joined {new Date(user.created_at).toLocaleDateString()}</small>
                      {user.is_bootstrap_admin && <small className="admin-protected-note">Environment protected</small>}
                    </div>
                    <span className={`admin-badge ${user.role}`} role="cell">{user.role}</span>
                    <span className={`admin-badge ${user.is_active ? "active" : "inactive"}`} role="cell">
                      {user.is_active ? "Active" : "Disabled"}
                    </span>
                    <div className="admin-actions" role="cell">
                      <button
                        type="button"
                        disabled={locked || savingUserId !== null}
                        aria-label={`${user.role === "admin" ? "Remove admin role from" : "Make"} ${user.email} ${user.role === "admin" ? "" : "admin"}`.trim()}
                        onClick={() => void updateUser(user, { role: user.role === "admin" ? "user" : "admin" })}
                      >
                        {user.role === "admin" ? "Remove admin" : "Make admin"}
                      </button>
                      <button
                        type="button"
                        className={user.is_active ? "danger" : ""}
                        disabled={locked || savingUserId !== null}
                        aria-label={`${user.is_active ? "Disable" : "Enable"} ${user.email}`}
                        onClick={() => void updateUser(user, { is_active: !user.is_active })}
                      >
                        {user.is_active ? "Disable" : "Enable"}
                      </button>
                    </div>
                  </div>
                );
              })}
              {users.length === 0 && !loading && <p className="admin-empty">No user accounts found.</p>}
            </div>
            {hasMore && (
              <button className="admin-load-more" type="button" onClick={() => void loadMoreUsers()} disabled={loadingMore}>
                {loadingMore ? "Loading…" : "Load more accounts"}
              </button>
            )}
          </section>
          <p className="admin-privacy-note">Administrators cannot view users’ conversations, documents, passwords, or personal API keys.</p>
        </>
      ) : null}
    </section>
  );
}
