/**
 * Zero-dependency Groq OpenAI-compatible Chat Completions client.
 * Default model: `openai/gpt-oss-120b` (saves Gemini quota on text/JSON tasks:
 * memory fact extraction, multi-step agent planning, PDF summarization, and text chat).
 */

export const GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';
export const DEFAULT_GROQ_VISION_MODEL = 'qwen/qwen3.8-27b';

export interface GroqChatOptions {
  apiKey: string;
  model?: string;
  systemPrompt?: string;
  prompt: string;
  imageBase64?: string;
  imageMimeType?: string;
  jsonMode?: boolean;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface GroqChatResult {
  ok: boolean;
  text: string;
  model: string;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  error?: string;
}

export function stripJsonCodeFences(raw: string): string {
  const trimmed = (raw || '').trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

export async function groqChat(opts: GroqChatOptions): Promise<GroqChatResult> {
  const apiKey = (opts.apiKey || '').trim();
  const hasImage = Boolean(opts.imageBase64 && opts.imageBase64.trim());
  const defaultModel = hasImage ? DEFAULT_GROQ_VISION_MODEL : DEFAULT_GROQ_MODEL;
  const model = (opts.model || defaultModel).trim() || defaultModel;
  if (!apiKey) {
    return { ok: false, text: '', model, error: 'Groq API key is not configured.' };
  }

  type UserContent =
    | string
    | Array<
        | { type: 'text'; text: string }
        | { type: 'image_url'; image_url: { url: string } }
      >;

  const messages: Array<{ role: 'system' | 'user'; content: UserContent }> = [];
  if (opts.systemPrompt && opts.systemPrompt.trim()) {
    messages.push({ role: 'system', content: opts.systemPrompt.trim() });
  }
  if (hasImage) {
    const mime = (opts.imageMimeType || 'image/jpeg').trim() || 'image/jpeg';
    const dataUrl = `data:${mime};base64,${opts.imageBase64!.trim()}`;
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: opts.prompt },
        { type: 'image_url', image_url: { url: dataUrl } },
      ],
    });
  } else {
    messages.push({ role: 'user', content: opts.prompt });
  }

  const body: Record<string, unknown> = {
    model,
    messages,
    temperature: opts.temperature ?? 0.3,
    max_completion_tokens: opts.maxTokens ?? 2000,
  };
  if (opts.jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  const fn = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 15000);

  try {
    const res = await fn(GROQ_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const rawText = await res.text();
    let data: {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: GroqChatResult['usage'];
      error?: { message?: string };
    } = {};
    try {
      data = JSON.parse(rawText);
    } catch {
      return {
        ok: false,
        text: '',
        model,
        error: `Groq HTTP ${res.status}: ${rawText.slice(0, 180)}`,
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        text: '',
        model,
        error: data.error?.message || `Groq API failed (HTTP ${res.status})`,
      };
    }

    const content = data.choices?.[0]?.message?.content ?? '';
    return {
      ok: true,
      text: opts.jsonMode ? stripJsonCodeFences(content) : content.trim(),
      model,
      usage: data.usage,
    };
  } catch (err) {
    return {
      ok: false,
      text: '',
      model,
      error: err instanceof Error ? err.message : 'Groq network request failed.',
    };
  } finally {
    clearTimeout(timer);
  }
}
