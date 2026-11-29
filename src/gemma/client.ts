import { OLLAMA } from "../config.js";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
  /** Base64-encoded images (no data: prefix) for vision requests. */
  images?: string[];
}

export interface ChatOptions {
  /** JSON schema passed to Ollama structured outputs, or "json" for free-form JSON. */
  format?: Record<string, unknown> | "json";
  temperature?: number;
  seed?: number;
}

export interface ChatResult {
  content: string;
  promptTokens: number;
  outputTokens: number;
  durationMs: number;
}

/** The only model interface in the project. Tests inject a fake implementation. */
export interface LlmClient {
  readonly model: string;
  chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResult>;
}

interface OllamaChatResponse {
  message?: { content?: string };
  prompt_eval_count?: number;
  eval_count?: number;
  total_duration?: number;
  error?: string;
}

/** Thin client for Ollama's native /api/chat endpoint, pinned to a local Gemma 4 model. */
export class OllamaClient implements LlmClient {
  readonly model: string;
  private readonly url: string;
  private readonly numCtx: number;
  private readonly timeoutMs: number;

  constructor(opts: { url?: string; model?: string; numCtx?: number; timeoutMs?: number } = {}) {
    this.url = opts.url ?? OLLAMA.url;
    this.model = opts.model ?? OLLAMA.model;
    this.numCtx = opts.numCtx ?? OLLAMA.numCtx;
    this.timeoutMs = opts.timeoutMs ?? OLLAMA.timeoutMs;
    if (!/^gemma/i.test(this.model)) {
      throw new Error(`model must be a Gemma model, got ${this.model}`);
    }
  }

  async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<ChatResult> {
    const started = Date.now();
    const res = await fetch(`${this.url}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(this.timeoutMs),
      body: JSON.stringify({
        model: this.model,
        messages,
        stream: false,
        think: false,
        ...(options.format ? { format: options.format } : {}),
        options: {
          num_ctx: this.numCtx,
          temperature: options.temperature ?? 0,
          seed: options.seed ?? 42,
        },
      }),
    });
    const body = (await res.json()) as OllamaChatResponse;
    if (!res.ok || body.error) {
      throw new Error(`ollama error ${res.status}: ${body.error ?? "unknown"}`);
    }
    return {
      content: body.message?.content ?? "",
      promptTokens: body.prompt_eval_count ?? 0,
      outputTokens: body.eval_count ?? 0,
      durationMs: Date.now() - started,
    };
  }
}

/** Pull the first JSON object out of a model reply (tolerates code fences and chatter). */
export function extractJsonObject(text: string): unknown {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "");
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error("no JSON object in model reply");
  }
}
