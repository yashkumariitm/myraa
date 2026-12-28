/**
 * Optional Supabase Auth JWT verification helper for Myraa Ecosystem Hub.
 *
 * Uses ONLY the public publishable key (`sb_publishable_...`) — NEVER service_role.
 * Verifies a client's Supabase access token via GET /auth/v1/user so multi-user
 * hubs isolate every user's devices & commands safely.
 */

export const DEFAULT_SUPABASE_URL = 'https://qhuaffmttanipqthkucu.supabase.co';
export const DEFAULT_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_tbYjewgER1OzSvq4iJl8Qg_U_HZjgtf';

export async function verifySupabaseUserJwt(accessToken, opts = {}) {
  const token = String(accessToken || '').trim();
  if (!token) return { ok: false, error: 'Missing Supabase access token.' };
  const url = String(opts.url || process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/+$/, '');
  const publishableKey = String(
    opts.publishableKey || process.env.SUPABASE_PUBLISHABLE_KEY || DEFAULT_SUPABASE_PUBLISHABLE_KEY
  ).trim();

  try {
    const res = await fetch(`${url}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) {
      return { ok: false, error: `Invalid Supabase session (HTTP ${res.status})` };
    }
    const user = await res.json();
    return { ok: true, userId: user.id, email: user.email };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Supabase verification failed.' };
  }
}
