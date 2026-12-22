import { generateText, streamText } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildLanguageModel } from "./agent";
import { EMPTY_PROVIDER_KEYS } from "./keyring";

// These pin an older provider-utils than the one the bundle keeps for everyone.
const PROVIDERS = [
  ["google", "gemini-2.5-flash", "generativelanguage.googleapis.com"],
  ["groq", "llama-3.3-70b-versatile", "api.groq.com"],
  ["cerebras", "gpt-oss-120b", "api.cerebras.ai"],
] as const;

const reply = (provider: string, text: string) =>
  provider === "google"
    ? {
        candidates: [
          { content: { role: "model", parts: [{ text }] }, finishReason: "STOP" },
        ],
        usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 },
      }
    : {
        id: "1",
        created: 1,
        model: "m",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: text },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      };

beforeEach(() => {
  vi.stubEnv("GOOGLE_GENERATIVE_AI_BASE_URL", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each(PROVIDERS)("%s on the shared AI SDK core", (id, model, host) => {
  const build = (key: string) =>
    buildLanguageModel(id, { ...EMPTY_PROVIDER_KEYS, [id]: key }, model);

  it("answers", async () => {
    const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) =>
      Response.json(reply(id, "pong é")),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { text } = await generateText({
      model: await build("test-key"),
      prompt: "ping",
      maxRetries: 0,
    });
    expect(text).toBe("pong é");
    expect(String(fetchMock.mock.calls[0][0])).toContain(host);
  });

  it("retries an overloaded provider and reports its own failure", async () => {
    const fail = (message: string, status: number) => {
      const error = { message, type: "x", param: "", code: "x" };
      const body = {
        google: { error: { message, code: status, status: "X" } },
        groq: { error },
        cerebras: error,
      }[id];
      return Response.json(body, {
        status,
        headers: { "retry-after-ms": "1" },
      });
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(fail("busy", 503))
      .mockResolvedValueOnce(fail("invalid key", 401));
    vi.stubGlobal("fetch", fetchMock);
    const errors: unknown[] = [];
    await streamText({
      model: await build("test-key-2"),
      prompt: "ping",
      maxRetries: 1,
      onError: ({ error }) => {
        errors.push(error);
      },
    }).consumeStream();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(errors[0])).toContain("invalid key");
  });
});
