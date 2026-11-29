import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { API_BASE_URL } from "./api/client";

const createdAt = "2026-01-02T03:04:05Z";
const conversation = { id: "conversation-1", title: "New chat", created_at: createdAt };
const readyDocument = {
  id: "document-1",
  filename: "notes.pdf",
  content_type: "application/pdf",
  size_bytes: 1024,
  status: "ready",
  chunk_count: 2,
  error: null,
  created_at: createdAt,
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
  vi.restoreAllMocks();
  window.localStorage.removeItem("orbit-theme");
  window.sessionStorage.removeItem("orbit-access-token");
  document.documentElement.removeAttribute("data-theme");
});

describe("chat workspace", () => {
  it("toggles dark mode and remembers the selection", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<App />);

    await user.click(screen.getByRole("button", { name: "Switch to dark mode" }));
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    expect(window.localStorage.getItem("orbit-theme")).toBe("dark");

    unmount();
    render(<App />);
    expect(screen.getByRole("button", { name: "Switch to light mode" })).toHaveAttribute("aria-pressed", "true");
  });

  it("explains how to fix an API network or CORS failure during sign-in", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    render(<App />);
    await user.type(screen.getByLabelText("Email address"), "learner@example.com");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Continue to Orbit" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(`FastAPI API at ${API_BASE_URL}`);
    expect(screen.getByRole("alert")).toHaveTextContent("CORS_ALLOWED_ORIGINS");
  });

  it("signs in, creates a conversation, and renders a streamed answer", async () => {
    const user = userEvent.setup();
    let conversationListRequests = 0;
    let createdConversations = 0;
    let loginRequests = 0;
    let streamPayload: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input.toString());
      const method = init?.method ?? "GET";
      if (url.pathname === "/auth/login") {
        loginRequests += 1;
        return jsonResponse({ access_token: "tab-session-token", token_type: "bearer" });
      }
      if (url.pathname === "/auth/logout") return jsonResponse({ message: "Logged out." });
      if (url.pathname === "/auth/me") {
        return jsonResponse({
          id: "user-1",
          email: "learner@example.com",
          role: "user",
          is_active: true,
        });
      }
      if (url.pathname === "/conversations" && method === "GET") {
        conversationListRequests += 1;
        return jsonResponse(conversationListRequests === 1 ? [] : [conversation]);
      }
      if (url.pathname === "/documents") return jsonResponse([readyDocument]);
      if (url.pathname === "/agents/tools") return jsonResponse([]);
      if (url.pathname === "/model-settings") {
        return jsonResponse({
          provider: "groq",
          model: "llama-3.3-70b-versatile",
          api_key_configured: true,
          user_api_key_configured: false,
          ollama_available: false,
          ollama_models: [],
        });
      }
      if (url.pathname === "/conversations" && method === "POST") {
        createdConversations += 1;
        return jsonResponse(conversation, 201);
      }
      if (url.pathname === "/conversations/conversation-1" && method === "GET") {
        return jsonResponse({
          ...conversation,
          title: "A new thought",
          messages: [
            { id: "message-1", role: "user", content: "Help me think", created_at: createdAt },
            { id: "message-2", role: "assistant", content: "A useful answer.", sources: null, created_at: createdAt },
          ],
        });
      }
      if (url.pathname.endsWith("/messages/stream")) {
        streamPayload = JSON.parse(String(init?.body));
        return new Response(
          "event: token\ndata: {\"text\":\"A useful answer.\"}\n\nevent: done\ndata: {\"id\":\"message-2\",\"created_at\":\"2026-01-02T03:04:05Z\"}\n\n",
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      throw new Error(`Unexpected API request: ${method} ${url.pathname}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { unmount } = render(<App />);
    await user.type(screen.getByLabelText("Email address"), "learner@example.com");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Continue to Orbit" }));

    expect(await screen.findByText("Good to see you, learner.")).toBeInTheDocument();
    const composer = await screen.findByRole("textbox", { name: "Message Orbit" });
    expect(composer).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Use documents" }));
    await user.click(screen.getByRole("checkbox", { name: "notes.pdf" }));
    await user.type(composer, "Help me think");
    await user.click(screen.getByRole("button", { name: "Send message" }));

    expect(await screen.findByText("A useful answer.")).toBeInTheDocument();
    expect(createdConversations).toBe(1);
    expect(streamPayload).toMatchObject({
      content: "Help me think",
      use_documents: true,
      document_ids: ["document-1"],
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/conversations/conversation-1/messages/stream"),
      expect.objectContaining({ method: "POST" }),
    );
    await waitFor(() => expect(screen.getByText("A new thought")).toBeInTheDocument());
    expect(window.sessionStorage.getItem("orbit-access-token")).toBe("tab-session-token");

    unmount();
    render(<App />);
    expect(await screen.findByText("Good to see you, learner.")).toBeInTheDocument();
    expect(loginRequests).toBe(1);

    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByLabelText("Email address")).toBeInTheDocument();
    expect(window.sessionStorage.getItem("orbit-access-token")).toBeNull();
  });

  it("checks Ollama, saves provider selection, and shows the active model in chat", async () => {
    const user = userEvent.setup();
    let ollamaChecked = false;
    let savedProvider: unknown;
    const ollamaSettings = {
      provider: "ollama",
      model: "qwen3:8b",
      api_key_configured: false,
      user_api_key_configured: false,
      ollama_available: true,
      ollama_models: ["qwen3:8b"],
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input.toString());
      const method = init?.method ?? "GET";
      if (url.pathname === "/auth/login") return jsonResponse({ access_token: "account-token", token_type: "bearer" });
      if (url.pathname === "/auth/me") return jsonResponse({ id: "user-1", email: "learner@example.com" });
      if (url.pathname === "/conversations") return jsonResponse([]);
      if (url.pathname === "/documents") return jsonResponse([]);
      if (url.pathname === "/agents/tools") return jsonResponse([]);
      if (url.pathname === "/model-settings" && method === "GET") {
        if (ollamaChecked) return jsonResponse({ ...ollamaSettings, provider: "groq", model: "llama-3.3-70b-versatile" });
        return jsonResponse({
          provider: "groq",
          model: "llama-3.3-70b-versatile",
          api_key_configured: true,
          user_api_key_configured: false,
          ollama_available: false,
          ollama_models: [],
        });
      }
      if (url.pathname === "/model-settings" && method === "PUT") {
        savedProvider = JSON.parse(String(init?.body));
        return jsonResponse(ollamaSettings);
      }
      if (url.pathname === "/model-settings/groq-key" && method === "DELETE") return new Response(null, { status: 204 });
      throw new Error(`Unexpected API request: ${method} ${url.pathname}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    await user.type(screen.getByLabelText("Email address"), "learner@example.com");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Continue to Orbit" }));
    await user.click(await screen.findByRole("button", { name: "Model settings" }));

    await user.click(screen.getByRole("button", { name: /Ollama.*Local to the backend/ }));
    ollamaChecked = true;
    await user.click(screen.getByRole("button", { name: "Check connection" }));
    expect(await screen.findByText("Connected. 1 installed model found.")).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Installed model"), "qwen3:8b");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText(/Ollama settings saved/)).toBeInTheDocument();
    expect(savedProvider).toEqual({ provider: "ollama", model: "qwen3:8b" });

    await user.click(screen.getByRole("button", { name: "Chat" }));
    expect(await screen.findByText("Ollama · qwen3:8b")).toBeInTheDocument();
  });

  it("saves and removes a masked personal Groq key without redisplaying it", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    let settings = {
      provider: "groq",
      model: "llama-3.3-70b-versatile",
      api_key_configured: false,
      user_api_key_configured: false,
      ollama_available: false,
      ollama_models: [],
    };
    let savedPayload: Record<string, unknown> | undefined;
    let deleteRequests = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input.toString());
      const method = init?.method ?? "GET";
      if (url.pathname === "/auth/login") return jsonResponse({ access_token: "account-token", token_type: "bearer" });
      if (url.pathname === "/auth/me") return jsonResponse({ id: "user-1", email: "learner@example.com" });
      if (url.pathname === "/conversations") return jsonResponse([]);
      if (url.pathname === "/documents") return jsonResponse([]);
      if (url.pathname === "/agents/tools") return jsonResponse([]);
      if (url.pathname === "/model-settings" && method === "GET") return jsonResponse(settings);
      if (url.pathname === "/model-settings" && method === "PUT") {
        savedPayload = JSON.parse(String(init?.body));
        settings = { ...settings, api_key_configured: true, user_api_key_configured: true };
        return jsonResponse(settings);
      }
      if (url.pathname === "/model-settings/groq-key" && method === "DELETE") {
        deleteRequests += 1;
        settings = { ...settings, api_key_configured: false, user_api_key_configured: false };
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected API request: ${method} ${url.pathname}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    await user.type(screen.getByLabelText("Email address"), "learner@example.com");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Continue to Orbit" }));
    await user.click(await screen.findByRole("button", { name: "Model settings" }));

    const apiKeyField = await screen.findByLabelText("Personal API key");
    expect(apiKeyField).toHaveAttribute("type", "password");
    await user.type(apiKeyField, "gsk_user_supplied_test_secret");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText(/Groq settings saved/)).toBeInTheDocument();
    expect(savedPayload).toMatchObject({ provider: "groq", api_key: "gsk_user_supplied_test_secret" });
    expect(screen.getByLabelText("Replace personal API key")).toHaveValue("");
    expect(screen.queryByText("gsk_user_supplied_test_secret")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Remove saved personal key" }));
    expect(confirm).toHaveBeenCalledOnce();
    await waitFor(() => expect(deleteRequests).toBe(1));
    expect(await screen.findByText("Your saved Groq API key was removed.")).toBeInTheDocument();
  });
});
