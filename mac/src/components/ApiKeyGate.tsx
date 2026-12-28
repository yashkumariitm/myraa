import { useState } from 'react';
import { ArrowRight, Eye, EyeOff, KeyRound, Lock, Sparkles } from 'lucide-react';

interface ApiKeyGateProps {
  onConfigured: (info: { configured: boolean; masked: string | null; source: 'secrets' | 'env' | 'none' }) => void;
}

export function ApiKeyGate({ onConfigured }: ApiKeyGateProps) {
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = apiKey.trim();
    if (trimmed.length < 10) {
      setError('Enter a valid Gemini API key (at least 10 characters).');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/config/api-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: trimmed }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        configured?: boolean;
        masked?: string | null;
        source?: 'secrets' | 'env' | 'none';
        error?: string;
      };
      if (!res.ok || !data.ok || !data.configured) {
        setError(data.error || 'Could not save API key. Check that the backend server is running.');
        return;
      }
      setApiKey('');
      onConfigured({
        configured: true,
        masked: data.masked ?? null,
        source: data.source ?? 'secrets',
      });
    } catch {
      setError('Backend unreachable (127.0.0.1:3001). Start "npm run dev" and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#05060A]/96 px-4 backdrop-blur-2xl"
      role="dialog"
      aria-modal="true"
      aria-labelledby="apikey-gate-title"
    >
      {/* Subtle Galaxy backdrop glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_55%_45%_at_50%_40%,rgba(236,72,153,0.14),rgba(45,212,191,0.08),transparent)]"
      />

      <div className="relative w-full max-w-md overflow-hidden rounded-3xl border border-white/12 bg-[#0B0E17]/92 p-7 shadow-2xl shadow-black/60">
        <div className="mb-6 flex items-center gap-3.5">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-teal-300/25 bg-gradient-to-br from-teal-400/20 via-sky-500/15 to-pink-500/20 text-teal-200">
            <Sparkles className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h1
              id="apikey-gate-title"
              className="font-[family-name:var(--font-display)] text-xl font-semibold tracking-tight text-white"
            >
              Welcome to Myraa
            </h1>
            <p className="text-xs text-white/55">
              Enter your Gemini API key once to unlock live voice &amp; tools
            </p>
          </div>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div className="space-y-2">
            <label htmlFor="myraa-first-apikey" className="flex items-center gap-1.5 text-xs font-medium text-white/80">
              <KeyRound className="h-3.5 w-3.5 text-teal-300" aria-hidden="true" />
              <span>Gemini API Key</span>
            </label>
            <div className="relative">
              <input
                id="myraa-first-apikey"
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="AIzaSy…"
                autoFocus
                autoComplete="off"
                spellCheck={false}
                className="min-h-[46px] w-full rounded-2xl border border-white/12 bg-black/40 pl-4 pr-11 font-mono text-sm text-white placeholder:text-white/30 focus:border-teal-300/50 focus:outline-none focus:ring-2 focus:ring-teal-300/20"
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                aria-label={showKey ? 'Hide API key' : 'Show API key'}
                className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-xl text-white/55 hover:bg-white/10 hover:text-white cursor-pointer"
              >
                {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-xl border border-rose-400/25 bg-rose-500/12 px-3.5 py-2.5 text-xs leading-relaxed text-rose-100"
            >
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy || !apiKey.trim()}
            data-testid="myraa-apikey-continue"
            className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-teal-400/90 to-sky-400/90 text-sm font-semibold text-[#06070B] transition-all hover:brightness-110 disabled:opacity-45 cursor-pointer"
          >
            <span>{busy ? 'Saving securely…' : 'Save & Continue'}</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </form>

        <div className="mt-5 flex items-start gap-2 rounded-2xl border border-white/[0.06] bg-white/[0.025] px-3.5 py-3 text-[11px] leading-relaxed text-white/50">
          <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-teal-300/75" aria-hidden="true" />
          <p>
            Stored locally only in <span className="font-mono text-white/70">~/.mayra/secrets.json</span> (mode{' '}
            <span className="font-mono">0600</span>). You can change or remove it anytime inside{' '}
            <span className="text-white/75">Settings → Keys &amp; Cloud</span>.
          </p>
        </div>
      </div>
    </div>
  );
}
