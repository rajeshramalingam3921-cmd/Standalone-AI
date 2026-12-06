import { fetchWithTimeout, mapHttpStatus, readSseData } from './http-helpers.js';
import {
  AiAbortedError,
  AiProviderError,
  type AgentRunRequest,
  type AgentRunResult,
  type AiProvider,
  type ProviderChatRequest,
  type ProviderChatResult,
} from './types.js';

export interface GeminiProviderOptions {
  apiKey: string | undefined;
  baseUrl: string;
  maxTokens: number;
  timeoutMs: number;
}

interface GeminiPart {
  text?: string;
  functionCall?: { name: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
  [key: string]: unknown;
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

interface GeminiResponse {
  modelVersion?: string;
  candidates?: {
    content?: GeminiContent;
    finishReason?: string;
  }[];
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
  };
}

const REFUSAL_REASONS = new Set([
  'SAFETY',
  'RECITATION',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
]);

/** Remove JSON Schema keywords that strict Gemini function declarations reject. */
function sanitizeSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(sanitizeSchema);
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === '$schema' || k === 'additionalProperties') continue;
      out[k] = sanitizeSchema(v);
    }
    return out;
  }
  return node;
}

/**
 * Google Gemini API adapter (Generative Language API v1beta).
 * Sends GEMINI_API_KEY exclusively in the `x-goog-api-key` header (never in query strings).
 */
export function createGeminiProvider(opts: GeminiProviderOptions): AiProvider {
  const configured = Boolean(opts.apiKey);
  const baseUrl = opts.baseUrl.replace(/\/+$/, '');

  const headers = (): Record<string, string> => ({
    'content-type': 'application/json',
    'x-goog-api-key': opts.apiKey ?? '',
  });

  return {
    id: 'gemini',
    configured,

    async streamChat(req: ProviderChatRequest): Promise<ProviderChatResult> {
      if (!configured) throw new AiProviderError('not_configured');
      const contents: GeminiContent[] = req.messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));
      const url = `${baseUrl}/models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`;
      const res = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: req.system }] },
            contents,
            generationConfig: { maxOutputTokens: opts.maxTokens },
          }),
        },
        opts.timeoutMs,
        req.signal,
      );
      if (!res.ok) throw mapHttpStatus(res.status, res.headers.get('retry-after'));
      if (!res.body) throw new AiProviderError('network');

      let servedModel = req.model;
      let finishReason: string | undefined;
      const usage = { inputTokens: 0, outputTokens: 0 };

      for await (const raw of readSseData(res.body, req.signal)) {
        if (raw === '[DONE]') break;
        let chunk: GeminiResponse;
        try {
          chunk = JSON.parse(raw) as GeminiResponse;
        } catch {
          continue;
        }
        if (chunk.modelVersion) servedModel = chunk.modelVersion;
        if (chunk.usageMetadata) {
          usage.inputTokens = chunk.usageMetadata.promptTokenCount ?? usage.inputTokens;
          usage.outputTokens = chunk.usageMetadata.candidatesTokenCount ?? usage.outputTokens;
        }
        const cand = chunk.candidates?.[0];
        if (cand?.finishReason) finishReason = cand.finishReason;
        for (const part of cand?.content?.parts ?? []) {
          if (part.text) req.onText(part.text);
        }
      }

      const stop: ProviderChatResult['stop'] =
        finishReason && REFUSAL_REASONS.has(finishReason)
          ? 'refused'
          : finishReason === 'MAX_TOKENS'
            ? 'truncated'
            : 'complete';

      return { stop, usage, servedModel };
    },

    async runAgent(req: AgentRunRequest): Promise<AgentRunResult> {
      if (!configured) throw new AiProviderError('not_configured');

      const functionDeclarations = req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: sanitizeSchema(t.inputSchema),
      }));
      const contents: GeminiContent[] = [{ role: 'user', parts: [{ text: req.prompt }] }];
      const usage = { inputTokens: 0, outputTokens: 0 };
      let servedModel = req.model;
      let finalText = '';

      const url = `${baseUrl}/models/${encodeURIComponent(req.model)}:generateContent`;

      for (let turn = 0; turn < req.maxTurns; turn++) {
        const res = await fetchWithTimeout(
          url,
          {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: req.system }] },
              contents,
              tools: [{ functionDeclarations }],
              generationConfig: { maxOutputTokens: opts.maxTokens },
            }),
          },
          opts.timeoutMs,
          req.signal,
        );
        if (!res.ok) throw mapHttpStatus(res.status, res.headers.get('retry-after'));

        let data: GeminiResponse;
        try {
          data = (await res.json()) as GeminiResponse;
        } catch {
          throw new AiProviderError('unknown');
        }
        if (data.modelVersion) servedModel = data.modelVersion;
        usage.inputTokens += data.usageMetadata?.promptTokenCount ?? 0;
        usage.outputTokens += data.usageMetadata?.candidatesTokenCount ?? 0;

        const cand = data.candidates?.[0];
        const finishReason = cand?.finishReason;
        const parts = cand?.content?.parts ?? [];
        finalText = parts
          .filter((p) => typeof p.text === 'string')
          .map((p) => p.text!)
          .join('\n');

        const done = (stop: AgentRunResult['stop']): AgentRunResult => ({
          stop,
          usage,
          finalText,
          servedModel,
        });

        if (finishReason && REFUSAL_REASONS.has(finishReason)) return done('refused');
        // Never execute tool calls from a truncated turn.
        if (finishReason === 'MAX_TOKENS') return done('truncated');

        if (cand?.content) {
          contents.push({ role: 'model', parts });
        }

        const calls = parts.filter(
          (p): p is { functionCall: { name: string; args?: Record<string, unknown> } } =>
            Boolean(p.functionCall?.name),
        );
        if (calls.length === 0) return done('end_turn');

        const responseParts: GeminiPart[] = [];
        let stop = false;
        for (const call of calls) {
          if (req.signal.aborted) throw new AiAbortedError();
          let result;
          try {
            result = await req.execute(call.functionCall.name, call.functionCall.args ?? {});
          } catch (e) {
            if (e instanceof AiAbortedError) throw e;
            result = { content: `Tool failed: ${(e as Error).message}`, isError: true };
          }
          responseParts.push({
            functionResponse: {
              name: call.functionCall.name,
              response: result.isError ? { error: result.content } : { output: result.content },
            },
          });
          if (result.stop) stop = true;
        }

        contents.push({ role: 'user', parts: responseParts });
        if (stop) return done('tool_stop');
        if (usage.inputTokens + usage.outputTokens > req.tokenBudget) return done('budget');
      }

      return { stop: 'max_turns', usage, finalText, servedModel };
    },
  };
}
