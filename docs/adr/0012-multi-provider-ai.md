# ADR 0012: Multi-Provider AI Support (OpenAI-Compatible & Google Gemini)

## Context

Phase 5 established a provider-independent `AiProvider` interface (ADR 0003) with Anthropic
Claude and an offline mock. Owners frequently hold API keys from other providers (OpenAI,
Google Gemini, OpenRouter, Groq, DeepSeek, or a local Ollama server) and want to run Thiran AI
chat and agent workflows with those keys without vendor lock-in.

## Decision

1. **Zero-dependency native `fetch` adapters**:
   - `apps/server/src/ai/openai.ts` (`AI_PROVIDER=openai`): implements OpenAI Chat Completions
     SSE streaming (`streamChat`) and multi-turn function calling (`runAgent`). Works with OpenAI
     and any OpenAI-compatible endpoint via `OPENAI_BASE_URL` (OpenRouter, Groq, DeepSeek,
     Together, Mistral, Ollama).
   - `apps/server/src/ai/gemini.ts` (`AI_PROVIDER=gemini`): implements Google Generative Language
     API v1beta SSE streaming (`streamGenerateContent?alt=sse`) and multi-turn function calling
     (`generateContent`). Sends `GEMINI_API_KEY` exclusively via the `x-goog-api-key` HTTP header
     (never in URL query strings).
   - Shared HTTP timeout, abort, status-code mapping, and SSE parsing live in
     `apps/server/src/ai/http-helpers.ts`.

2. **Security & safety parity with Anthropic**:
   - `OPENAI_API_KEY`, `GEMINI_API_KEY`, and `req.headers["x-goog-api-key"]` are added to
     `LOG_REDACT_PATHS` and never sent to the browser.
   - Tool calls on truncated turns (`finish_reason: "length"` / `finishReason: "MAX_TOKENS"`) are
     never executed.
   - Invalid tool call JSON from OpenAI-compatible models is caught and returned as a tool error
     rather than crashing the agent loop.
   - Per-provider default `AI_MODELS` and `AI_DEFAULT_MODEL` apply automatically when not
     explicitly overridden in `.env`.

## Consequences

- Switching providers requires only setting `AI_PROVIDER` and the corresponding API key in `.env`
  (and optional `OPENAI_BASE_URL` / `AI_MODELS`).
- No extra runtime dependencies are added to `apps/server/package.json`.
