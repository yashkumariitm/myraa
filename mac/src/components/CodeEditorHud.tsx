import { useCallback, useEffect, useState } from 'react';
import { Code2, ExternalLink, RotateCcw, X } from 'lucide-react';
import { subscribeSseEvent } from '../core/EventBus';

interface CodeEditorUpdate {
  ok: boolean;
  action?: 'created' | 'updated' | 'patched' | 'restored';
  editor?: 'vscode' | 'antigravity';
  filePath?: string;
  fileName?: string;
  line?: number;
  hasBackup?: boolean;
  lineCount?: number;
  diffPreview?: string;
  opened?: boolean;
  error?: string;
}

export function CodeEditorHud() {
  const [data, setData] = useState<CodeEditorUpdate | null>(null);
  const [busy, setBusy] = useState(false);

  const hydrate = useCallback(async () => {
    try {
      const res = await fetch('/api/macos/editor/status');
      const json = (await res.json()) as { lastState?: CodeEditorUpdate | null };
      if (json.lastState) setData(json.lastState);
    } catch {
      // ignore transient network check
    }
  }, []);

  useEffect(() => {
    void hydrate();
    const unsub = subscribeSseEvent('code_editor_update', (raw) => {
      try {
        const parsed = JSON.parse(String(raw.data)) as CodeEditorUpdate;
        setData(parsed);
      } catch {
        // ignore malformed event
      }
    });
    return () => {
      unsub();
    };
  }, [hydrate]);

  const handleOpen = useCallback(async () => {
    if (!data?.filePath) return;
    setBusy(true);
    try {
      await fetch('/api/macos/editor/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: data.filePath,
          editor: data.editor || 'vscode',
          line: data.line || 1,
        }),
      });
    } finally {
      setBusy(false);
    }
  }, [data]);

  const handleUndo = useCallback(async () => {
    if (!data?.filePath) return;
    setBusy(true);
    try {
      const res = await fetch('/api/macos/editor/undo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: data.filePath }),
      });
      const json = (await res.json()) as CodeEditorUpdate;
      setData(json);
    } finally {
      setBusy(false);
    }
  }, [data]);

  if (!data) return null;

  const editorLabel = data.editor === 'antigravity' ? 'Antigravity' : 'VS Code';
  const diffLines = (data.diffPreview || '').split('\n').slice(0, 20);

  return (
    <aside
      aria-label="Code editor bridge card"
      data-testid="myraa-code-editor-hud"
      className="fixed bottom-24 left-4 z-30 flex max-h-[58dvh] w-[min(92vw,370px)] flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#0C101B]/95 shadow-[0_20px_64px_rgba(0,0,0,0.78)] backdrop-blur-2xl animate-myraa-enter"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Code2 className="h-4 w-4 shrink-0 text-sky-300" aria-hidden="true" />
          <span className="truncate text-xs font-semibold text-white">
            {editorLabel} Bridge
          </span>
          {data.action && (
            <span className="rounded-md bg-white/10 px-1.5 py-0.5 text-[10px] font-medium capitalize text-teal-200">
              {data.action}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => setData(null)}
          aria-label="Close code editor card"
          className="flex h-7 w-7 items-center justify-center rounded-lg text-white/55 hover:bg-white/10 hover:text-white cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 space-y-2.5 overflow-y-auto p-3.5 text-xs">
        {data.filePath && (
          <p className="truncate font-mono text-[11px] text-white/80" title={data.filePath}>
            {data.filePath}
            {data.line ? `:${data.line}` : ''}
          </p>
        )}

        {!data.ok && data.error && (
          <p className="rounded-xl border border-rose-300/25 bg-rose-500/12 p-2.5 text-[11px] text-rose-100">
            {data.error}
          </p>
        )}

        {data.diffPreview && (
          <pre className="max-h-40 overflow-auto rounded-xl border border-white/10 bg-black/45 p-2.5 font-mono text-[10px] leading-relaxed">
            {diffLines.map((line, i) => (
              <span
                key={i}
                className={`block whitespace-pre ${
                  line.startsWith('+') && !line.startsWith('+++')
                    ? 'text-teal-300'
                    : line.startsWith('-') && !line.startsWith('---')
                      ? 'text-rose-300'
                      : line.startsWith('@@')
                        ? 'text-sky-300'
                        : 'text-white/60'
                }`}
              >
                {line}
              </span>
            ))}
          </pre>
        )}

        <div className="flex items-center gap-2 pt-0.5">
          {data.filePath && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleOpen()}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-white/12 px-3 py-2 text-[11px] font-medium text-white hover:bg-sky-400/25 cursor-pointer disabled:opacity-50"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Open in Editor</span>
            </button>
          )}
          {data.filePath && data.hasBackup && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleUndo()}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-amber-300/25 bg-amber-400/10 px-3 py-2 text-[11px] font-medium text-amber-100 hover:bg-amber-400/20 cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Undo (.bak)</span>
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
