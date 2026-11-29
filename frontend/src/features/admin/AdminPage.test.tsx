import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { AdminUser } from "../../types";
import AdminPage from "./AdminPage";

const rootUser = {
  id: "admin-1",
  email: "root@example.com",
  role: "admin" as const,
  is_active: true,
  created_at: "2026-01-02T03:04:05Z",
  is_bootstrap_admin: true,
};
const memberUser = {
  id: "user-2",
  email: "member@example.com",
  role: "user" as const,
  is_active: true,
  created_at: "2026-01-02T03:04:05Z",
  is_bootstrap_admin: false,
};

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("admin panel", () => {
  it("shows operational status and lets an admin promote an account", async () => {
    const user = userEvent.setup();
    let updatedMember: AdminUser = memberUser;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input.toString());
      if (url.pathname === "/admin/overview") {
        return jsonResponse({
          user_count: 2,
          active_user_count: 2,
          admin_count: 1,
          server_groq_key_configured: false,
          ollama_available: true,
          ollama_models: ["qwen3:8b"],
        });
      }
      if (url.pathname === "/admin/users" && init?.method !== "PATCH") {
        return jsonResponse([rootUser, updatedMember]);
      }
      if (url.pathname === "/health/ready") {
        return jsonResponse({
          status: "ready",
          dependencies: { postgresql: "ok", redis: "ok", qdrant: "ok" },
        });
      }
      if (url.pathname === `/admin/users/${memberUser.id}` && init?.method === "PATCH") {
        const patch: Partial<AdminUser> = JSON.parse(String(init?.body));
        updatedMember = { ...updatedMember, ...patch };
        return jsonResponse(updatedMember);
      }
      throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${url.pathname}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<AdminPage token="admin-token" currentUserId={rootUser.id} />);

    expect(await screen.findByText(/Installed Ollama models: qwen3:8b/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Make member@example.com admin" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining(`/admin/users/${memberUser.id}`),
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ role: "admin" }),
        }),
      );
    });
    expect(await screen.findByRole("status")).toHaveTextContent("Updated member@example.com.");

    await user.click(screen.getByRole("button", { name: "Disable member@example.com" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining(`/admin/users/${memberUser.id}`),
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ is_active: false }),
        }),
      );
    });
    expect(await screen.findByRole("cell", { name: "Disabled" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Enable member@example.com" })).toBeEnabled();
  });
});
