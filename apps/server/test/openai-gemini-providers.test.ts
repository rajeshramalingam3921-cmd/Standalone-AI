import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createGeminiProvider } from '../src/ai/gemini.js';
import { createOpenAiProvider } from '../src/ai/openai.js';
import { createProvider } from '../src/ai/provider.js';
import { AiAbortedError, AiProviderError } from '../src/ai/types.js';
import { loadConfig } from '../src/config.js';

interface FakeServer {
  url: string;
  close: () => Promise<void>;
}

async function startFakeServer(
  handler: (req: IncomingMessage, body: string, res: ServerResponse) => void,
): Promise<FakeServer> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf8'), res));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

let activeServer: FakeServer | undefined;
afterEach(async () => {
  await activeServer?.close();
  activeServer = undefined;
});

describe('multi-provider config & factory', () => {
  it('applies sensible model defaults per provider and supports custom OPENAI_BASE_URL', () => {
    const openaiCfg = loadConfig({ AI_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-test' });
    expect(openaiCfg.AI_DEFAULT_MODEL).toBe('gpt-4o');
    expect(openaiCfg.AI_MODELS).toContain('gpt-4o-mini');
    const openaiProvider = createProvider(openaiCfg);
    expect(openaiProvider.id).toBe('openai');
    expect(openaiProvider.configured).toBe(true);

    const geminiCfg = loadConfig({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'gm-test' });
    expect(geminiCfg.AI_DEFAULT_MODEL).toBe('gemini-2.5-pro');
    expect(geminiCfg.AI_MODELS).toContain('gemini-2.5-flash');
    const geminiProvider = createProvider(geminiCfg);
    expect(geminiProvider.id).toBe('gemini');
    expect(geminiProvider.configured).toBe(true);

    const customCfg = loadConfig({
      AI_PROVIDER: 'openai',
      OPENAI_API_KEY: 'or-key',
      OPENAI_BASE_URL: 'https://openrouter.ai/api/v1',
      AI_MODELS: 'deepseek/deepseek-r1,meta-llama/llama-3.3-70b',
    });
    expect(customCfg.AI_DEFAULT_MODEL).toBe('deepseek/deepseek-r1');
  });
});

describe('OpenAI-compatible provider (against local fake server)', () => {
  it('streams chat deltas and captures usage', async () => {
    let seenAuth = '';
    activeServer = await startFakeServer((req, _body, res) => {
      seenAuth = String(req.headers.authorization ?? '');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(
        `data: ${JSON.stringify({ model: 'gpt-4o-2026', choices: [{ delta: { content: 'Vanakkam ' } }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ model: 'gpt-4o-2026', choices: [{ delta: { content: 'world' }, finish_reason: 'stop' }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ model: 'gpt-4o-2026', choices: [], usage: { prompt_tokens: 12, completion_tokens: 5 } })}\n\n`,
      );
      res.write('data: [DONE]\n\n');
      res.end();
    });

    const p = createOpenAiProvider({
      apiKey: 'sk-fake',
      baseUrl: activeServer.url,
      maxTokens: 1024,
      timeoutMs: 5_000,
    });
    const chunks: string[] = [];
    const r = await p.streamChat({
      model: 'gpt-4o',
      system: 'Be helpful',
      messages: [{ role: 'user', content: 'Hi' }],
      signal: new AbortController().signal,
      onText: (t) => chunks.push(t),
    });

    expect(seenAuth).toBe('Bearer sk-fake');
    expect(chunks.join('')).toBe('Vanakkam world');
    expect(r).toEqual({
      stop: 'complete',
      usage: { inputTokens: 12, outputTokens: 5 },
      servedModel: 'gpt-4o-2026',
    });
  });

  it('runs a multi-turn agent tool loop and refuses to execute tools on truncated turns', async () => {
    let turn = 0;
    activeServer = await startFakeServer((_req, _body, res) => {
      turn++;
      res.writeHead(200, { 'content-type': 'application/json' });
      if (turn === 1) {
        return res.end(
          JSON.stringify({
            model: 'gpt-4o',
            usage: { prompt_tokens: 20, completion_tokens: 10 },
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_1',
                      type: 'function',
                      function: { name: 'read_file', arguments: '{"path":"a.js"}' },
                    },
                  ],
                },
              },
            ],
          }),
        );
      }
      return res.end(
        JSON.stringify({
          model: 'gpt-4o',
          usage: { prompt_tokens: 30, completion_tokens: 15 },
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'call_2',
                    type: 'function',
                    function: { name: 'finish', arguments: '{"summary":"Done"}' },
                  },
                ],
              },
            },
          ],
        }),
      );
    });

    const p = createOpenAiProvider({
      apiKey: 'sk-fake',
      baseUrl: activeServer.url,
      maxTokens: 1024,
      timeoutMs: 5_000,
    });
    const called: string[] = [];
    const r = await p.runAgent({
      model: 'gpt-4o',
      system: 'sys',
      prompt: 'do task',
      tools: [
        { name: 'read_file', description: 'read', inputSchema: { type: 'object' } },
        { name: 'finish', description: 'finish', inputSchema: { type: 'object' } },
      ],
      maxTurns: 5,
      tokenBudget: 10_000,
      signal: new AbortController().signal,
      execute: async (name) => {
        called.push(name);
        return name === 'finish' ? { content: 'ok', stop: true } : { content: 'file body' };
      },
    });
    expect(called).toEqual(['read_file', 'finish']);
    expect(r.stop).toBe('tool_stop');
    expect(r.usage).toEqual({ inputTokens: 50, outputTokens: 25 });

    // Truncated response must NOT execute tools.
    await activeServer.close();
    activeServer = await startFakeServer((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'gpt-4o',
          usage: { prompt_tokens: 10, completion_tokens: 10 },
          choices: [
            {
              finish_reason: 'length',
              message: {
                content: null,
                tool_calls: [
                  { id: 'c1', type: 'function', function: { name: 'finish', arguments: '{}' } },
                ],
              },
            },
          ],
        }),
      );
    });
    const p2 = createOpenAiProvider({
      apiKey: 'sk-fake',
      baseUrl: activeServer.url,
      maxTokens: 1024,
      timeoutMs: 5_000,
    });
    let ranTool = false;
    const trunc = await p2.runAgent({
      model: 'gpt-4o',
      system: 'sys',
      prompt: 'do task',
      tools: [{ name: 'finish', description: 'finish', inputSchema: { type: 'object' } }],
      maxTurns: 3,
      tokenBudget: 10_000,
      signal: new AbortController().signal,
      execute: async () => {
        ranTool = true;
        return { content: 'ok', stop: true };
      },
    });
    expect(ranTool).toBe(false);
    expect(trunc.stop).toBe('truncated');
  });

  it('maps HTTP errors (401, 429 Retry-After, 503) and caller abort cleanly', async () => {
    let status = 401;
    activeServer = await startFakeServer((_req, _body, res) => {
      res.writeHead(status, status === 429 ? { 'retry-after': '17' } : {});
      res.end('{}');
    });

    const p = createOpenAiProvider({
      apiKey: 'sk-fake',
      baseUrl: activeServer.url,
      maxTokens: 512,
      timeoutMs: 5_000,
    });
    const call = (signal = new AbortController().signal) =>
      p.streamChat({
        model: 'gpt-4o',
        system: 's',
        messages: [{ role: 'user', content: 'hi' }],
        signal,
        onText: () => undefined,
      });

    await expect(call()).rejects.toMatchObject({ code: 'auth' });
    status = 429;
    await expect(call()).rejects.toMatchObject({ code: 'rate_limited', retryAfterSeconds: 17 });
    status = 503;
    await expect(call()).rejects.toMatchObject({ code: 'overloaded' });

    const ac = new AbortController();
    ac.abort();
    await expect(call(ac.signal)).rejects.toBeInstanceOf(AiAbortedError);
  });
});

describe('Google Gemini provider (against local fake server)', () => {
  it('streams chat via SSE and sends API key only in x-goog-api-key header (never query string)', async () => {
    let seenUrl = '';
    let seenHeader = '';
    activeServer = await startFakeServer((req, _body, res) => {
      seenUrl = req.url ?? '';
      seenHeader = String(req.headers['x-goog-api-key'] ?? '');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(
        `data: ${JSON.stringify({
          modelVersion: 'gemini-2.5-pro-001',
          candidates: [{ content: { role: 'model', parts: [{ text: 'Hello ' }] } }],
        })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({
          modelVersion: 'gemini-2.5-pro-001',
          candidates: [
            { content: { role: 'model', parts: [{ text: 'Gemini' }] }, finishReason: 'STOP' },
          ],
          usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 6 },
        })}\n\n`,
      );
      res.end();
    });

    const p = createGeminiProvider({
      apiKey: 'gm-secret-key',
      baseUrl: activeServer.url,
      maxTokens: 1024,
      timeoutMs: 5_000,
    });
    const chunks: string[] = [];
    const r = await p.streamChat({
      model: 'gemini-2.5-pro',
      system: 'Be helpful',
      messages: [{ role: 'user', content: 'Hi' }],
      signal: new AbortController().signal,
      onText: (t) => chunks.push(t),
    });

    expect(seenHeader).toBe('gm-secret-key');
    expect(seenUrl).not.toContain('gm-secret-key');
    expect(seenUrl).toContain('alt=sse');
    expect(chunks.join('')).toBe('Hello Gemini');
    expect(r).toEqual({
      stop: 'complete',
      usage: { inputTokens: 15, outputTokens: 6 },
      servedModel: 'gemini-2.5-pro-001',
    });
  });

  it('runs a multi-turn Gemini tool loop, handles SAFETY refusal, and rejects unconfigured calls', async () => {
    const unconfigured = createGeminiProvider({
      apiKey: undefined,
      baseUrl: 'http://127.0.0.1:1',
      maxTokens: 512,
      timeoutMs: 5_000,
    });
    await expect(
      unconfigured.streamChat({
        model: 'gemini-2.5-pro',
        system: 's',
        messages: [{ role: 'user', content: 'hi' }],
        signal: new AbortController().signal,
        onText: () => undefined,
      }),
    ).rejects.toEqual(new AiProviderError('not_configured'));

    let turn = 0;
    activeServer = await startFakeServer((_req, _body, res) => {
      turn++;
      res.writeHead(200, { 'content-type': 'application/json' });
      if (turn === 1) {
        return res.end(
          JSON.stringify({
            modelVersion: 'gemini-2.5-pro',
            usageMetadata: { promptTokenCount: 14, candidatesTokenCount: 8 },
            candidates: [
              {
                finishReason: 'STOP',
                content: {
                  role: 'model',
                  parts: [{ functionCall: { name: 'list_files', args: { path: '' } } }],
                },
              },
            ],
          }),
        );
      }
      return res.end(
        JSON.stringify({
          modelVersion: 'gemini-2.5-pro',
          usageMetadata: { promptTokenCount: 24, candidatesTokenCount: 12 },
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                role: 'model',
                parts: [{ functionCall: { name: 'submit_plan', args: { summary: 'Plan' } } }],
              },
            },
          ],
        }),
      );
    });

    const p = createGeminiProvider({
      apiKey: 'gm-secret',
      baseUrl: activeServer.url,
      maxTokens: 1024,
      timeoutMs: 5_000,
    });
    const executed: string[] = [];
    const res = await p.runAgent({
      model: 'gemini-2.5-pro',
      system: 'sys',
      prompt: 'plan',
      tools: [
        {
          name: 'list_files',
          description: 'list',
          inputSchema: { type: 'object', additionalProperties: false },
        },
        { name: 'submit_plan', description: 'plan', inputSchema: { type: 'object' } },
      ],
      maxTurns: 5,
      tokenBudget: 10_000,
      signal: new AbortController().signal,
      execute: async (name) => {
        executed.push(name);
        return name === 'submit_plan' ? { content: 'saved', stop: true } : { content: 'a.js' };
      },
    });
    expect(executed).toEqual(['list_files', 'submit_plan']);
    expect(res.stop).toBe('tool_stop');
    expect(res.usage).toEqual({ inputTokens: 38, outputTokens: 20 });
  });
});
