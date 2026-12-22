// Aliased in for @ai-sdk/gateway: the `ai` package imports it for a default
// provider Micah never uses. If an `ai` update imports more, the build fails here.

function unavailable(): never {
  throw new Error(
    "The Vercel AI Gateway is not part of Micah. Pass a provider model object instead of a model id string.",
  );
}

export const gateway = Object.assign(() => unavailable(), {
  specificationVersion: "v3" as const,
  languageModel: unavailable,
  embeddingModel: unavailable,
  imageModel: unavailable,
  videoModel: unavailable,
  rerankingModel: unavailable,
  transcriptionModel: unavailable,
  speechModel: unavailable,
});

export function createGateway(): never {
  return unavailable();
}

// Only the real gateway client throws these, so nothing is ever an instance.
export class GatewayError extends Error {
  static isInstance(_error: unknown): boolean {
    return false;
  }
}

export class GatewayAuthenticationError extends GatewayError {}
