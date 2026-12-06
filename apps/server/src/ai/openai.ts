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

export interface OpenAiProviderOptions {
  apiKey: string | undefined;
  baseUrl: string;
  maxTokens: number;
  timeoutMs: number;
}

interface OpenAiToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

type OpenAiMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: OpenAiToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

interface OpenAiChatResponse {
  model?: string;
  choices?: {
    finish_reason?: string | null;
    message?: {
      content?: string | null;
      refusal?: string | null;
      tool_calls?: OpenAiToolCall[];
    };
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

interface OpenAiStreamChunk {
  model?: string;
  choices?: {
    finish_reason?: string | null;
    delta?: { content?: string | null; refusal?: string | null };
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/**
 * OpenAI Chat Completions adapter. Works with OpenAI directly as well as any
 * OpenAI-compatible endpoint (OpenRouter, Groq, DeepSeek, Together, Mistral, Ollama)
 * via OPENAI_BASE_URL.
 */
export function createOpenAiProvider(opts: OpenAiProviderOptions): AiProvider {
  const configured = Boolean(opts.apiKey);
  const baseUrl = opts.baseUrl.replace(/\/+$/, '');

  const headers = (): Record<string, string> => ({
    'content-type': 'application/json',
    authorization: `Bearer ${opts.apiKey ?? ''}`,
  });

  return {
    id: 'openai',
    configured,

    async streamChat(req: ProviderChatRequest): Promise<ProviderChatResult> {
      if (!configured) throw new AiProviderError('not_configured');
      const messages: OpenAiMessage[] = [
        { role: 'system', content: req.system },
        ...req.messages.map((m) => ({ role: m.role, content: m.content })),
      ];
      const res = await fetchWithTimeout(
        `${baseUrl}/chat/completions`,
        {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({
            model: req.model,
            messages,
            max_tokens: opts.maxTokens,
            stream: true,
            stream_options: { include_usage: true },
          }),
        },
        opts.timeoutMs,
        req.signal,
      );
      if (!res.ok) throw mapHttpStatus(res.status, res.headers.get('retry-after'));
      if (!res.body) throw new AiProviderError('network');

      let servedModel = req.model;
      let finishReason: string | null = null;
      let sawRefusal = false;
      const usage = { inputTokens: 0, outputTokens: 0 };

      for await (const raw of readSseData(res.body, req.signal)) {
        if (raw === '[DONE]') break;
        let chunk: OpenAiStreamChunk;
        try {
          chunk = JSON.parse(raw) as OpenAiStreamChunk;
        } catch {
          continue;
        }
        if (chunk.model) servedModel = chunk.model;
        if (chunk.usage) {
          usage.inputTokens = chunk.usage.prompt_tokens ?? usage.inputTokens;
          usage.outputTokens = chunk.usage.completion_tokens ?? usage.outputTokens;
        }
        const choice = chunk.choices?.[0];
        if (choice?.delta?.content) req.onText(choice.delta.content);
        if (choice?.delta?.refusal) sawRefusal = true;
        if (choice?.finish_reason) finishReason = choice.finish_reason;
      }

      const stop: ProviderChatResult['stop'] =
        sawRefusal || finishReason === 'content_filter'
          ? 'refused'
          : finishReason === 'length'
            ? 'truncated'
            : 'complete';

      return { stop, usage, servedModel };
    },

    async runAgent(req: AgentRunRequest): Promise<AgentRunResult> {
      if (!configured) throw new AiProviderError('not_configured');

      const tools = req.tools.map((t) => ({
        type: 'function' as const,
        function: {
          name: t.name,
          description: t.description,
          parameters: t.inputSchema,
        },
      }));
      const messages: OpenAiMessage[] = [
        { role: 'system', content: req.system },
        { role: 'user', content: req.prompt },
      ];
      const usage = { inputTokens: 0, outputTokens: 0 };
      let servedModel = req.model;
      let finalText = '';

      for (let turn = 0; turn < req.maxTurns; turn++) {
        const res = await fetchWithTimeout(
          `${baseUrl}/chat/completions`,
          {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify({
              model: req.model,
              messages,
              tools,
              tool_choice: 'auto',
              max_tokens: opts.maxTokens,
            }),
          },
          opts.timeoutMs,
          req.signal,
        );
        if (!res.ok) throw mapHttpStatus(res.status, res.headers.get('retry-after'));

        let data: OpenAiChatResponse;
        try {
          data = (await res.json()) as OpenAiChatResponse;
        } catch {
          throw new AiProviderError('unknown');
        }
        if (data.model) servedModel = data.model;
        usage.inputTokens += data.usage?.prompt_tokens ?? 0;
        usage.outputTokens += data.usage?.completion_tokens ?? 0;

        const choice = data.choices?.[0];
        const msg = choice?.message;
        const finishReason = choice?.finish_reason ?? null;
        finalText = msg?.content ?? '';

        const done = (stop: AgentRunResult['stop']): AgentRunResult => ({
          stop,
          usage,
          finalText,
          servedModel,
        });

        if (finishReason === 'content_filter' || msg?.refusal) return done('refused');
        // Never execute tool calls from a truncated response.
        if (finishReason === 'length') return done('truncated');

        const toolCalls = msg?.tool_calls ?? [];
        messages.push({
          role: 'assistant',
          content: msg?.content ?? null,
          ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
        });

        if (toolCalls.length === 0) return done('end_turn');

        let stop = false;
        for (const tc of toolCalls) {
          if (req.signal.aborted) throw new AiAbortedError();
          let parsedInput: unknown;
          let parseFailed = false;
          try {
            parsedInput = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
          } catch {
            parseFailed = true;
          }

          let result;
          if (parseFailed) {
            result = { content: 'Invalid JSON arguments for tool call.', isError: true };
          } else {
            try {
              result = await req.execute(tc.function.name, parsedInput);
            } catch (e) {
              if (e instanceof AiAbortedError) throw e;
              result = { content: `Tool failed: ${(e as Error).message}`, isError: true };
            }
          }
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: result.isError ? `Error: ${result.content}` : result.content,
          });
          if (result.stop) stop = true;
        }

        if (stop) return done('tool_stop');
        if (usage.inputTokens + usage.outputTokens > req.tokenBudget) return done('budget');
      }

      return { stop: 'max_turns', usage, finalText, servedModel };
    },
  };
}
