import { spawn } from 'child_process';
import readline from 'readline';
import type { RunTelemetryManager, TelemetryPhase, TelemetryStatus } from './runTelemetry.ts';

export interface CodeEditorResult {
  ok: boolean;
  run_id?: string;
  action?: 'created' | 'updated' | 'patched' | 'restored';
  editor?: 'vscode' | 'antigravity';
  filePath?: string;
  fileName?: string;
  line?: number;
  backupPath?: string | null;
  hasBackup?: boolean;
  lineCount?: number;
  diffPreview?: string;
  opened?: boolean;
  launchedVia?: string | null;
  openError?: string | null;
  errorCode?: string;
  error?: string;
}

export class CodeEditorBridge {
  readonly workspaceDir: string;
  private readonly pythonBin: string;
  private readonly scriptPath: string;
  private readonly telemetry: RunTelemetryManager;
  private readonly broadcastFn: (evt: Record<string, unknown>) => void;
  private lastState: CodeEditorResult | null = null;

  constructor(opts: {
    pythonBin: string;
    scriptPath: string;
    workspaceDir: string;
    telemetry: RunTelemetryManager;
    broadcast: (evt: Record<string, unknown>) => void;
  }) {
    this.pythonBin = opts.pythonBin;
    this.scriptPath = opts.scriptPath;
    this.workspaceDir = opts.workspaceDir;
    this.telemetry = opts.telemetry;
    this.broadcastFn = opts.broadcast;
  }

  getLastState(): CodeEditorResult | null {
    return this.lastState;
  }

  private runCli(
    action: 'write' | 'patch' | 'undo' | 'open',
    payload: Record<string, unknown>,
    runId?: string
  ): Promise<CodeEditorResult> {
    return new Promise<CodeEditorResult>((resolve) => {
      const fullPayload = {
        workspace_dir: this.workspaceDir,
        ...(runId ? { run_id: runId } : {}),
        ...payload,
      };
      const child = spawn(
        this.pythonBin,
        [this.scriptPath, action, '--payload', JSON.stringify(fullPayload)],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      );

      let result: CodeEditorResult | null = null;
      let stderrBuf = '';

      if (child.stdout) {
        const rl = readline.createInterface({ input: child.stdout });
        rl.on('line', (line) => {
          const trimmed = line.trim();
          if (!trimmed) return;
          try {
            const msg = JSON.parse(trimmed) as {
              event?: string;
              run_id?: string;
              phase?: TelemetryPhase;
              detail?: string;
              status?: TelemetryStatus;
              data?: CodeEditorResult;
            };
            if (msg.event === 'code_editor_step' && msg.run_id && msg.phase) {
              this.telemetry.runStep(
                msg.run_id,
                msg.phase,
                msg.detail || '',
                msg.status || 'ok'
              );
            } else if (msg.event === 'code_editor_result' && msg.data) {
              result = msg.data;
            }
          } catch {
            // ignore non-JSON stdout
          }
        });
      }

      if (child.stderr) {
        child.stderr.on('data', (chunk) => {
          stderrBuf += chunk.toString();
        });
      }

      child.on('error', (err) => {
        resolve({ ok: false, errorCode: 'SPAWN_ERROR', error: err.message });
      });

      child.on('close', () => {
        const out: CodeEditorResult = result ?? {
          ok: false,
          errorCode: 'EDITOR_BRIDGE_FAILED',
          error: stderrBuf.trim() || `Code editor bridge action "${action}" failed.`,
        };
        if (action === 'write' || action === 'patch' || action === 'undo') {
          if (out.ok) {
            this.lastState = out;
            this.broadcastFn({ event: 'code_editor_update', ...out });
          } else {
            this.broadcastFn({ event: 'code_editor_update', ...out });
          }
        }
        resolve(out);
      });
    });
  }

  writeCodeFile(params: {
    path: string;
    content: string;
    editor?: string;
    line?: number;
    open_editor?: boolean;
  }): Promise<CodeEditorResult> {
    const runId = this.telemetry.createRunId('write_code_file');
    return this.runCli(
      'write',
      {
        path: params.path,
        content: params.content,
        editor: params.editor || 'vscode',
        line: params.line ?? 1,
        open_editor: params.open_editor !== false,
      },
      runId
    );
  }

  patchCodeFile(params: {
    path: string;
    old_snippet: string;
    new_snippet: string;
    editor?: string;
    open_editor?: boolean;
  }): Promise<CodeEditorResult> {
    const runId = this.telemetry.createRunId('patch_code_file');
    return this.runCli(
      'patch',
      {
        path: params.path,
        old_snippet: params.old_snippet,
        new_snippet: params.new_snippet,
        editor: params.editor || 'vscode',
        open_editor: params.open_editor !== false,
      },
      runId
    );
  }

  undoCodeBackup(filePath: string): Promise<CodeEditorResult> {
    return this.runCli('undo', { path: filePath });
  }

  openInEditor(params: { path: string; editor?: string; line?: number }): Promise<CodeEditorResult> {
    return this.runCli('open', {
      path: params.path,
      editor: params.editor || 'vscode',
      line: params.line ?? 1,
    });
  }
}
