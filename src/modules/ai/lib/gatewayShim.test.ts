import { gateway, generateText, streamText } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_PROVIDER_KEYS } from "./keyring";
import { buildLanguageModel } from "./agent";

const SHIM_MESSAGE = /Vercel AI Gateway is not part of Micah/;

// The SDK reads these from whatever shell runs the suite.
beforeEach(() => {
  vi.stubEnv("ANTHROPIC_BASE_URL", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function anthropicReply(text: string): Response {
  return Response.json({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-4-6",
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 3, output_tokens: 2 },
  });
}

describe("gateway shim", () => {
  it("is what the ai package resolves, and fails with a clear message", async () => {
    expect(() => gateway("openai/gpt-5")).toThrow(SHIM_MESSAGE);
    expect(() => gateway.languageModel("openai/gpt-5")).toThrow(SHIM_MESSAGE);
    await expect(
      generateText({ model: "openai/gpt-5", prompt: "hi", maxRetries: 0 }),
    ).rejects.toThrow(SHIM_MESSAGE);
  });

  it("lets a direct provider answer without touching the gateway", async () => {
    const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) =>
      anthropicReply("pong"),
    );
    vi.stubGlobal("fetch", fetchMock);
    const model = await buildLanguageModel(
      "anthropic",
      { ...EMPTY_PROVIDER_KEYS, anthropic: "test-key" },
      "claude-sonnet-4-6",
    );
    const { text } = await generateText({
      model,
      prompt: "ping",
      maxRetries: 0,
    });
    expect(text).toBe("pong");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("api.anthropic.com");
  });

  it("still retries a retryable provider error and reports the provider's own failure", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { type: "error", error: { type: "api_error", message: "boom" } },
          { status: 500, headers: { "retry-after-ms": "1" } },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          {
            type: "error",
            error: { type: "authentication_error", message: "invalid key" },
          },
          { status: 401 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    const model = await buildLanguageModel(
      "anthropic",
      { ...EMPTY_PROVIDER_KEYS, anthropic: "test-key-2" },
      "claude-sonnet-4-6",
    );
    const errors: unknown[] = [];
    const result = streamText({
      model,
      prompt: "ping",
      maxRetries: 1,
      onError: ({ error }) => {
        errors.push(error);
      },
    });
    await result.consumeStream();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(errors[0])).toContain("invalid key");
  });
});
