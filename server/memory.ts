import { execFile } from 'child_process';
import { promisify } from 'util';
import type { GoogleGenAI } from '@google/genai';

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
   * Post-turn LLM fact extractor (runs non-blocking after voice turns when GEMINI_API_KEY is available).
   * Respects pause toggle and refuses to extract/save secrets, passwords, or tokens.
   */
  async extractFactsWithGemini(
    ai: GoogleGenAI,
    userText: string,
    assistantText: string
  ): Promise<void> {
    if (!userText || userText.trim().length < 8) return;
    try {
      const status = await this.getStatus();
      if (status.paused) return;

      const res = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: [
          {
            role: 'user',
            parts: [
              {
                text:
                  `Extract 0 to 2 durable personal preferences, identity details, routines, or decisions worth remembering across restarts from this conversation turn.\n` +
                  `NEVER extract passwords, API keys, tokens, OTPs, bank/card numbers, or temporary chit-chat.\n` +
                  `Return strict JSON array: [{"key":"short_snake_key","fact":"concise statement","category":"preference|identity|decision|routine"}]. Return [] if nothing durable.\n\n` +
                  `User: ${userText.slice(0, 600)}\n` +
                  `Myraa: ${assistantText.slice(0, 600)}`,
              },
            ],
          },
        ],
        config: { responseMimeType: 'application/json' },
      });

      const raw = res.text?.trim() || '[]';
      const parsed = JSON.parse(raw) as Array<{
        key?: string;
        fact?: string;
        category?: string;
      }>;
      if (!Array.isArray(parsed)) return;

      for (const item of parsed.slice(0, 2)) {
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
