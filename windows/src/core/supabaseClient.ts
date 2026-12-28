/**
 * Zero-dependency Supabase Auth & `user_settings` (RLS) client for Myraa.
 *
 * Persists `calibrated: true` (plus `active_mode` & `default_editor`) in Supabase
 * when `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are configured and the user
 * is signed in, ALWAYS mirroring to local cache (`localStorage` + `/api/macos/config/calibration`)
 * so the slow calibration voice runs only on first run or manual Re-calibrate.
 */

export type MayraSyncMode = 'normal' | 'gf';
export type MayraEditorId = 'vscode' | 'antigravity';

export interface SupabaseUser {
  id: string;
  email?: string;
}

export interface SupabaseSession {
  access_token: string;
  refresh_token?: string;
  expires_at?: number;
  user: SupabaseUser;
}

export interface UserSettingsRow {
  user_id: string;
  calibrated: boolean;
  active_mode: MayraSyncMode;
  default_editor: MayraEditorId;
  focus_locked_until: string | null;
  updated_at?: string;
}

export interface SupabaseConfig {
  url: string;
  anonKey: string;
}

export const SESSION_STORAGE_KEY = 'myraa_supabase_session';
export const CALIBRATED_STORAGE_KEY = 'myraa_calibrated';

type FetchLike = typeof fetch;

export const DEFAULT_SUPABASE_URL = 'https://qhuaffmttanipqthkucu.supabase.co';
export const DEFAULT_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_tbYjewgER1OzSvq4iJl8Qg_U_HZjgtf';

function readEnvConfig(): SupabaseConfig {
  const meta = (typeof import.meta !== 'undefined' ? (import.meta as { env?: Record<string, string | undefined> }).env : undefined) || {};
  const url = String(meta.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL).trim().replace(/\/+$/, '');
  const anonKey = String(meta.VITE_SUPABASE_ANON_KEY || DEFAULT_SUPABASE_PUBLISHABLE_KEY).trim();
  return { url, anonKey };
}

function getStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export class SupabaseSettingsClient {
  readonly config: SupabaseConfig;
  private readonly fetchImpl: FetchLike;

  constructor(config?: Partial<SupabaseConfig>, fetchImpl?: FetchLike) {
    const envCfg = readEnvConfig();
    this.config = {
      url: (config?.url ?? envCfg.url).trim().replace(/\/+$/, ''),
      anonKey: (config?.anonKey ?? envCfg.anonKey).trim(),
    };
    this.fetchImpl = fetchImpl ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : (async () => {
      throw new Error('fetch unavailable');
    }) as FetchLike);
  }

  isConfigured(): boolean {
    return Boolean(this.config.url && this.config.anonKey && /^https?:\/\//i.test(this.config.url));
  }

  getSession(): SupabaseSession | null {
    const store = getStorage();
    if (!store) return null;
    try {
      const raw = store.getItem(SESSION_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as SupabaseSession;
      if (!parsed?.access_token || !parsed?.user?.id) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  saveSession(session: SupabaseSession | null): void {
    const store = getStorage();
    if (!store) return;
    try {
      if (!session) {
        store.removeItem(SESSION_STORAGE_KEY);
      } else {
        store.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
      }
    } catch {
      // ignore storage quota errors
    }
  }

  private authHeaders(accessToken?: string): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      apikey: this.config.anonKey,
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    };
  }

  async signInWithPassword(
    email: string,
    password: string
  ): Promise<{ ok: boolean; session?: SupabaseSession; error?: string }> {
    if (!this.isConfigured()) {
      return { ok: false, error: 'Supabase is not configured (set VITE_SUPABASE_URL & VITE_SUPABASE_ANON_KEY).' };
    }
    try {
      const res = await this.fetchImpl(`${this.config.url}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: this.authHeaders(),
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const data = (await res.json()) as Partial<SupabaseSession> & { error_description?: string; msg?: string };
      if (!res.ok || !data.access_token || !data.user?.id) {
        return { ok: false, error: data.error_description || data.msg || `Sign-in failed (${res.status})` };
      }
      const session: SupabaseSession = {
        access_token: data.access_token,
        refresh_token: data.refresh_token,
        expires_at: data.expires_at,
        user: data.user,
      };
      this.saveSession(session);
      return { ok: true, session };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Network error during sign-in.' };
    }
  }

  async signUp(
    email: string,
    password: string
  ): Promise<{ ok: boolean; session?: SupabaseSession; message?: string; error?: string }> {
    if (!this.isConfigured()) {
      return { ok: false, error: 'Supabase is not configured.' };
    }
    try {
      const res = await this.fetchImpl(`${this.config.url}/auth/v1/signup`, {
        method: 'POST',
        headers: this.authHeaders(),
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const data = (await res.json()) as Partial<SupabaseSession> & {
        id?: string;
        error_description?: string;
        msg?: string;
      };
      if (!res.ok) {
        return { ok: false, error: data.error_description || data.msg || `Sign-up failed (${res.status})` };
      }
      if (data.access_token && data.user?.id) {
        const session: SupabaseSession = {
          access_token: data.access_token,
          refresh_token: data.refresh_token,
          expires_at: data.expires_at,
          user: data.user,
        };
        this.saveSession(session);
        return { ok: true, session };
      }
      return { ok: true, message: 'Check your email to confirm your Supabase account.' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Network error during sign-up.' };
    }
  }

  async signOut(): Promise<void> {
    const session = this.getSession();
    if (this.isConfigured() && session?.access_token) {
      try {
        await this.fetchImpl(`${this.config.url}/auth/v1/logout`, {
          method: 'POST',
          headers: this.authHeaders(session.access_token),
        });
      } catch {
        // still clear local session
      }
    }
    this.saveSession(null);
  }

  async fetchUserSettings(): Promise<UserSettingsRow | null> {
    const session = this.getSession();
    if (!this.isConfigured() || !session?.access_token || !session.user?.id) return null;
    try {
      const qs = `user_id=eq.${encodeURIComponent(session.user.id)}&select=*`;
      const res = await this.fetchImpl(`${this.config.url}/rest/v1/user_settings?${qs}`, {
        method: 'GET',
        headers: this.authHeaders(session.access_token),
      });
      if (!res.ok) return null;
      const rows = (await res.json()) as UserSettingsRow[];
      return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
    } catch {
      return null;
    }
  }

  async upsertUserSettings(
    patch: Partial<Omit<UserSettingsRow, 'user_id'>>
  ): Promise<{ ok: boolean; row?: UserSettingsRow; error?: string }> {
    const session = this.getSession();
    if (!this.isConfigured() || !session?.access_token || !session.user?.id) {
      return { ok: false, error: 'Not signed in to Supabase.' };
    }
    const payload = {
      user_id: session.user.id,
      ...(typeof patch.calibrated === 'boolean' ? { calibrated: patch.calibrated } : {}),
      ...(patch.active_mode === 'normal' || patch.active_mode === 'gf'
        ? { active_mode: patch.active_mode }
        : {}),
      ...(patch.default_editor === 'vscode' || patch.default_editor === 'antigravity'
        ? { default_editor: patch.default_editor }
        : {}),
      ...(patch.focus_locked_until !== undefined ? { focus_locked_until: patch.focus_locked_until } : {}),
    };
    try {
      const res = await this.fetchImpl(`${this.config.url}/rest/v1/user_settings`, {
        method: 'POST',
        headers: {
          ...this.authHeaders(session.access_token),
          Prefer: 'resolution=merge-duplicates,return=representation',
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        return { ok: false, error: `Supabase upsert failed (${res.status})` };
      }
      const rows = (await res.json()) as UserSettingsRow[];
      return { ok: true, row: Array.isArray(rows) && rows[0] ? rows[0] : undefined };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Network error syncing settings.' };
    }
  }

  readLocalCalibrated(): boolean {
    const store = getStorage();
    if (!store) return false;
    try {
      return store.getItem(CALIBRATED_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  }

  writeLocalCalibrated(value: boolean): void {
    const store = getStorage();
    if (!store) return;
    try {
      store.setItem(CALIBRATED_STORAGE_KEY, value ? 'true' : 'false');
    } catch {
      // ignore
    }
  }

  /**
   * Loads `calibrated` from Supabase `user_settings` (when signed in), falling back
   * cleanly to local cache (`/api/macos/config` + `localStorage`).
   */
  async loadCalibratedWithFallback(): Promise<{
    calibrated: boolean;
    source: 'supabase' | 'local-api' | 'local-storage';
  }> {
    const remote = await this.fetchUserSettings();
    if (remote && typeof remote.calibrated === 'boolean') {
      this.writeLocalCalibrated(remote.calibrated);
      return { calibrated: remote.calibrated, source: 'supabase' };
    }
    try {
      const res = await this.fetchImpl('/api/macos/config');
      const data = (await res.json()) as { ok?: boolean; calibrated?: boolean };
      if (data?.ok && typeof data.calibrated === 'boolean') {
        this.writeLocalCalibrated(data.calibrated);
        return { calibrated: data.calibrated, source: 'local-api' };
      }
    } catch {
      // fallback cleanly to localStorage
    }
    return { calibrated: this.readLocalCalibrated(), source: 'local-storage' };
  }

  /**
   * Persists `calibrated` to local cache AND Supabase `user_settings` (when signed in).
   */
  async persistCalibratedWithFallback(value: boolean): Promise<{
    calibrated: boolean;
    syncedToSupabase: boolean;
    savedLocally: boolean;
  }> {
    this.writeLocalCalibrated(value);
    let savedLocally = false;
    try {
      const res = await this.fetchImpl('/api/macos/config/calibration', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ calibrated: value }),
      });
      savedLocally = res.ok;
    } catch {
      savedLocally = false;
    }
    const remoteRes = await this.upsertUserSettings({ calibrated: value });
    return {
      calibrated: value,
      syncedToSupabase: remoteRes.ok,
      savedLocally,
    };
  }
}

export const supabaseSettingsClient = new SupabaseSettingsClient();
