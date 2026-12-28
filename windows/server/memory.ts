import { execFile } from 'child_process';
import { promisify } from 'util';
import type { GoogleGenAI } from '@google/genai';
import { DEFAULT_GROQ_MODEL, groqChat } from './groqClient.ts';

const execFileAsync = promisify(execFile);

export interface MemoryFact {
  id: string;
  key: string;
  fact: string;
  category: string;
  tags: string[];
  updated_at: string;
}

export interface MemoryRecallResult {
  ok: boolean;
  query: string;
  k: number;
  paused: boolean;
  count: number;
  items: Array<Record<string, unknown>>;
  promptSnippet: string;
}

export class MemoryBridge {
  private readonly pythonBin: string;
  private readonly scriptPath: string;

  constructor(pythonBin: string, scriptPath: string) {
    this.pythonBin = pythonBin;
    this.scriptPath = scriptPath;
  }

  private async run<T = Record<string, unknown>>(
    action: string,
    payload: Record<string, unknown> = {},
    timeoutMs = 8000
  ): Promise<T> {
    try {
      const { stdout } = await execFileAsync(
        this.pythonBin,
        [this.scriptPath, action, '--payload', JSON.stringify(payload)],
        { shell: false, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }
      );
      return JSON.parse(stdout.trim()) as T;
    } catch (err) {
      if (err && typeof err === 'object' && 'stdout' in err && typeof err.stdout === 'string') {
        const trimmed = err.stdout.trim();
        if (trimmed.startsWith('{')) {
          try {
            return JSON.parse(trimmed) as T;
          } catch {
            // fall through
          }
        }
      }
      throw err;
    }
  }

  getStatus() {
    return this.run<Record<string, unknown>>('status');
  }

  appendTurn(sessionId: string, role: 'user' | 'assistant', text: string, tags: string[] = []) {
    return this.run<Record<string, unknown>>('append-turn', {
      session_id: sessionId,
      role,
      text,
      tags,
    });
  }

  rememberFact(fact: string, opts?: { key?: string; category?: string; tags?: string[] }) {
    return this.run<Record<string, unknown>>('remember', {
      fact,
      key: opts?.key,
      category: opts?.category ?? 'preference',
      tags: opts?.tags,
    });
  }

  recallMemory(query = '', k = 6) {
    return this.run<MemoryRecallResult>('recall', { query, k });
  }

  forgetTopic(topic: string) {
    return this.run<Record<string, unknown>>('forget', { topic });
  }

  setPaused(paused: boolean) {
    return this.run<Record<string, unknown>>('pause', { paused });
  }

  /**
   * Post-turn LLM fact extractor (runs non-blocking after voice turns).
   * Prefers Groq (`openai/gpt-oss-120b`) to preserve Gemini quota, falling back to Gemini if unavailable.
   * Respects pause toggle and refuses to extract/save secrets, passwords, or tokens.
   */
  async extractFactsWithGemini(
    ai: GoogleGenAI | null,
    userText: string,
    assistantText: string,
    groq?: { apiKey: string; model?: string } | null
  ): Promise<void> {
    if (!userText || userText.trim().length < 8) return;
    if (!groq?.apiKey && !ai) return;
    try {
      const status = await this.getStatus();
      if (status.paused) return;

      const extractionPrompt =
        `Extract 0 to 2 durable personal preferences, identity details, routines, or decisions worth remembering across restarts from this conversation turn.\n` +
        `NEVER extract passwords, API keys, tokens, OTPs, bank/card numbers, or temporary chit-chat.\n` +
        `Return strict JSON object: {"facts":[{"key":"short_snake_key","fact":"concise statement","category":"preference|identity|decision|routine"}]}. Return {"facts":[]} if nothing durable.\n\n` +
        `User: ${userText.slice(0, 600)}\n` +
        `Myraa: ${assistantText.slice(0, 600)}`;

      let raw = '';
      if (groq?.apiKey) {
        const groqRes = await groqChat({
          apiKey: groq.apiKey,
          model: groq.model || DEFAULT_GROQ_MODEL,
          prompt: extractionPrompt,
          jsonMode: true,
          temperature: 0.1,
          maxTokens: 1200,
          timeoutMs: 12000,
        });
        if (groqRes.ok && groqRes.text) {
          raw = groqRes.text;
        }
      }

      if (!raw && ai) {
        const res = await ai.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: [
            {
              role: 'user',
              parts: [{ text: extractionPrompt }],
            },
          ],
          config: { responseMimeType: 'application/json' },
        });
        raw = res.text?.trim() || '';
      }

      if (!raw) return;
      const parsed = JSON.parse(raw) as
        | { facts?: Array<{ key?: string; fact?: string; category?: string }> }
        | Array<{ key?: string; fact?: string; category?: string }>;
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.facts) ? parsed.facts : [];

      for (const item of list.slice(0, 2)) {
        if (item?.fact && item.fact.trim().length >= 5) {
          await this.rememberFact(item.fact.trim(), {
            key: item.key,
            category: item.category || 'preference',
          });
        }
      }
    } catch {
      // Non-blocking best-effort fact extraction
    }
  }
}
