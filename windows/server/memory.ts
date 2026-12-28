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

export interface SupabaseMemorySession {
  userId: string;
  accessToken: string;
  supabaseUrl?: string;
  publishableKey?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_SUPABASE_URL = 'https://qhuaffmttanipqthkucu.supabase.co';
const DEFAULT_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_tbYjewgER1OzSvq4iJl8Qg_U_HZjgtf';

export function sanitizeMemoryUserId(raw?: string | null): string | null {
  const clean = (raw || '').trim().toLowerCase();
  if (!clean) return null;
  if (UUID_RE.test(clean)) return clean;
  if (clean === 'guest') return 'guest';
  return null;
}

export class MemoryBridge {
  private readonly pythonBin: string;
  private readonly scriptPath: string;
  private activeUserId: string | null = null;
  private activeAccessToken: string | null = null;
  private supabaseUrl = DEFAULT_SUPABASE_URL;
  private publishableKey = DEFAULT_SUPABASE_PUBLISHABLE_KEY;

  constructor(pythonBin: string, scriptPath: string) {
    this.pythonBin = pythonBin;
    this.scriptPath = scriptPath;
  }

  getActiveUserId(): string | null {
    return this.activeUserId;
  }

  async setActiveUser(session: SupabaseMemorySession | null): Promise<{
    ok: boolean;
    scopedToUser: boolean;
    userId: string | null;
    pulledFacts: number;
  }> {
    if (!session || !session.userId || !session.accessToken) {
      this.activeUserId = null;
      this.activeAccessToken = null;
      return { ok: true, scopedToUser: false, userId: null, pulledFacts: 0 };
    }
    const safeId = sanitizeMemoryUserId(session.userId);
    if (!safeId || safeId === 'guest') {
      throw new Error('Invalid Supabase user_id UUID for memory isolation.');
    }
    this.activeUserId = safeId;
    this.activeAccessToken = session.accessToken.trim();
    if (session.supabaseUrl) this.supabaseUrl = session.supabaseUrl.trim().replace(/\/+$/, '');
    if (session.publishableKey) this.publishableKey = session.publishableKey.trim();

    const pulledFacts = await this.pullFactsFromSupabase();
    return { ok: true, scopedToUser: true, userId: safeId, pulledFacts };
  }

  clearActiveUser(): void {
    this.activeUserId = null;
    this.activeAccessToken = null;
  }

  private supaHeaders(): Record<string, string> | null {
    if (!this.activeUserId || !this.activeAccessToken) return null;
    return {
      'Content-Type': 'application/json',
      apikey: this.publishableKey,
      Authorization: `Bearer ${this.activeAccessToken}`,
    };
  }

  async pullFactsFromSupabase(): Promise<number> {
    const headers = this.supaHeaders();
    if (!headers || !this.activeUserId) return 0;
    try {
      const qs = `user_id=eq.${encodeURIComponent(this.activeUserId)}&select=fact_key,fact,category,tags`;
      const res = await fetch(`${this.supabaseUrl}/rest/v1/memory_facts?${qs}`, {
        method: 'GET',
        headers,
      });
      if (!res.ok) return 0;
      const rows = (await res.json()) as Array<{
        fact_key?: string;
        fact?: string;
        category?: string;
        tags?: string[];
      }>;
      if (!Array.isArray(rows)) return 0;
      let count = 0;
      for (const row of rows) {
        if (row?.fact && row.fact.trim().length >= 3) {
          await this.run('remember', {
            fact: row.fact.trim(),
            key: row.fact_key,
            category: row.category || 'preference',
            tags: Array.isArray(row.tags) ? row.tags : undefined,
          });
          count += 1;
        }
      }
      return count;
    } catch {
      return 0;
    }
  }

  private async pushFactToSupabase(fact: string, opts?: { key?: string; category?: string; tags?: string[] }): Promise<void> {
    const headers = this.supaHeaders();
    if (!headers || !this.activeUserId) return;
    const factKey =
      (opts?.key || fact.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 64)) ||
      `fact_${Date.now()}`;
    try {
      await fetch(`${this.supabaseUrl}/rest/v1/memory_facts`, {
        method: 'POST',
        headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          user_id: this.activeUserId,
          fact_key: factKey,
          fact: fact.trim(),
          category: opts?.category ?? 'preference',
          tags: opts?.tags ?? [],
        }),
      });
    } catch {
      // Non-fatal offline fallback; local per-user store remains intact
    }
  }

  private async deleteTopicFromSupabase(topic: string): Promise<void> {
    const headers = this.supaHeaders();
    if (!headers || !this.activeUserId) return;
    const cleaned = topic.trim();
    if (!cleaned || cleaned.length < 2) return;
    try {
      const pattern = `*${cleaned}*`;
      const qs = `user_id=eq.${encodeURIComponent(this.activeUserId)}&or=(fact.ilike.${encodeURIComponent(pattern)},fact_key.ilike.${encodeURIComponent(pattern)})`;
      await fetch(`${this.supabaseUrl}/rest/v1/memory_facts?${qs}`, {
        method: 'DELETE',
        headers,
      });
    } catch {
      // Non-fatal
    }
  }

  private async run<T = Record<string, unknown>>(
    action: string,
    payload: Record<string, unknown> = {},
    timeoutMs = 8000
  ): Promise<T> {
    const scopedPayload: Record<string, unknown> = {
      ...payload,
      user_id: this.activeUserId ?? 'guest',
    };
    try {
      const { stdout } = await execFileAsync(
        this.pythonBin,
        [this.scriptPath, action, '--payload', JSON.stringify(scopedPayload)],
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

  async getStatus(): Promise<Record<string, unknown> & { scopedToUser: boolean; supabaseSynced: boolean }> {
    const status = await this.run<Record<string, unknown>>('status');
    return {
      ...status,
      scopedToUser: Boolean(this.activeUserId),
      supabaseSynced: Boolean(this.activeUserId && this.activeAccessToken),
    };
  }

  appendTurn(sessionId: string, role: 'user' | 'assistant', text: string, tags: string[] = []) {
    return this.run<Record<string, unknown>>('append-turn', {
      session_id: sessionId,
      role,
      text,
      tags,
    });
  }

  async rememberFact(fact: string, opts?: { key?: string; category?: string; tags?: string[] }) {
    const res = await this.run<Record<string, unknown>>('remember', {
      fact,
      key: opts?.key,
      category: opts?.category ?? 'preference',
      tags: opts?.tags,
    });
    if (res.ok !== false && this.activeUserId && this.activeAccessToken) {
      const savedFact = typeof res.fact === 'object' && res.fact && 'fact' in res.fact
        ? String((res.fact as { fact: unknown }).fact)
        : fact;
      const savedKey = typeof res.fact === 'object' && res.fact && 'key' in res.fact
        ? String((res.fact as { key: unknown }).key)
        : opts?.key;
      void this.pushFactToSupabase(savedFact, { key: savedKey, category: opts?.category, tags: opts?.tags });
    }
    return res;
  }

  recallMemory(query = '', k = 6) {
    return this.run<MemoryRecallResult>('recall', { query, k });
  }

  async forgetTopic(topic: string) {
    const res = await this.run<Record<string, unknown>>('forget', { topic });
    if (res.ok !== false) {
      void this.deleteTopicFromSupabase(topic);
    }
    return res;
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
