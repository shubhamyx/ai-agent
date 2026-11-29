import { afterEach, describe, expect, it, vi } from "vitest";
import { API_BASE_URL, ApiError, api, setUnauthorizedHandler, streamMessage } from "./client";

afterEach(() => {
  vi.unstubAllGlobals();
  setUnauthorizedHandler(() => {});
});

describe("API client", () => {
  it("submits login credentials as URL-encoded form data", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ access_token: "test-token", token_type: "bearer" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(api.login("person@example.com", "password123")).resolves.toEqual({
      access_token: "test-token",
      token_type: "bearer",
    });

    const [, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(options.body).toBeInstanceOf(URLSearchParams);
    expect((options.body as URLSearchParams).get("username")).toBe("person@example.com");
    expect((options.body as URLSearchParams).get("password")).toBe("password123");
  });

  it("preserves API validation details and request IDs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({
          detail: "Invalid request",
          errors: [{ field: "content", code: "too_long" }],
        }), {
          status: 422,
          headers: { "Content-Type": "application/json", "X-Request-ID": "req-123" },
        }),
      ),
    );

    await expect(api.conversations("token")).rejects.toMatchObject({
      message: "Invalid request",
      status: 422,
      requestId: "req-123",
      fields: [{ field: "content", code: "too_long" }],
    } satisfies Partial<ApiError>);
  });

  it("saves per-user model settings through the typed authenticated API", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        provider: "groq",
        model: "llama-3.3-70b-versatile",
        api_key_configured: true,
        user_api_key_configured: true,
        ollama_available: false,
        ollama_models: [],
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await api.updateModelSettings("account-token", {
      provider: "groq",
      model: "llama-3.3-70b-versatile",
      api_key: "test-secret",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/model-settings`,
      expect.objectContaining({ method: "PUT" }),
    );
    const [, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(options.headers).get("Authorization")).toBe("Bearer account-token");
    expect(options.body).toBe(JSON.stringify({
      provider: "groq",
      model: "llama-3.3-70b-versatile",
      api_key: "test-secret",
    }));
  });

  it("removes a personal Groq key through the no-content endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(api.removeGroqApiKey("account-token")).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/model-settings/groq-key`,
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("parses SSE events split across arbitrary network chunks", async () => {
    const encoder = new TextEncoder();
    const chunks = [
      "event: token\ndata: {\"te",
      "xt\":\"hello\"}\n\nevent: done\ndata: {\"id\":\"message-1\"}\n\n",
    ];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)));
        controller.close();
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status: 200 })));
    const events: [string, Record<string, unknown>][] = [];

    await streamMessage(
      "token",
      "conversation-1",
      { content: "Hi", use_documents: false, use_agent: false, document_ids: null },
      new AbortController().signal,
      (name, data) => events.push([name, data]),
    );

    expect(events).toEqual([
      ["token", { text: "hello" }],
      ["done", { id: "message-1" }],
    ]);
  });
});
