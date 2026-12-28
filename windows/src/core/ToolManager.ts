import { isValidAmbientMood, type AmbientMood } from '../shared/myraaConfig';
import { chunkTextForNarration } from '../shared/narrationUtils';
import { validateOpenUrl, type OpenTargetKind } from '../shared/openValidator';
import type { AvatarNarrator } from './AvatarNarrator';
import { launchOpenTarget, type OpenLaunchResult } from './OpenLauncher';
import type { StateManager } from './StateManager';
import type {
  CrossAppTarget,
  MacPlannedMove,
  WorkspaceManager,
} from './WorkspaceManager';
import { formatBytes } from './WorkspacePlanner';

export interface IncomingToolCall {
  id?: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ToolCallResponse {
  id?: string;
  name: string;
  response: Record<string, unknown>;
}

export type ToolHandler = (
  args: Record<string, unknown>,
  context: ToolExecutionContext
) => Promise<Record<string, unknown>> | Record<string, unknown>;

export interface MacBackendApi {
  searchFiles: (params: {
    root_dir?: string;
    query?: string;
    extensions?: string | string[];
    full_disk_access_granted?: boolean;
  }) => Promise<Record<string, unknown>>;
  organizeFolder?: (params: {
    root_dir: string;
    rules?: string | Record<string, unknown>;
    dry_run?: boolean;
    auto_arrange?: boolean;
    destructive?: boolean;
    confirm_destructive?: boolean;
    show_overlay?: boolean;
  }) => Promise<Record<string, unknown>>;
  cancelArrange?: () => Promise<Record<string, unknown>>;
  undoOrganize?: (params: {
    log_id?: string;
  }) => Promise<Record<string, unknown>>;
  runAgentTask?: (params: {
    goal: string;
    initial_target?: string;
    initial_kind?: 'app' | 'url' | 'file';
    max_steps?: number;
  }) => Promise<Record<string, unknown>>;
  runAgentAction?: (params: {
    action: string;
    params: Record<string, unknown>;
    confirmed?: boolean;
  }) => Promise<Record<string, unknown>>;
  webSearch?: (params: {
    query: string;
    engine?: string;
  }) => Promise<Record<string, unknown>>;
  playSong?: (params: {
    query?: string;
    platform?: string;
    action?: string;
    autoplay?: boolean;
  }) => Promise<Record<string, unknown>>;
  getUserProfile?: () => Promise<Record<string, unknown>>;
  updateUserProfile?: (patch: Record<string, unknown>) => Promise<Record<string, unknown>>;
  listWorkflows?: () => Promise<Record<string, unknown>>;
  saveWorkflow?: (params: {
    name: string;
    description?: string;
    steps: Array<Record<string, unknown>>;
  }) => Promise<Record<string, unknown>>;
  runWorkflow?: (params: {
    name: string;
    resume_state?: Record<string, unknown>;
    confirmed?: boolean;
  }) => Promise<Record<string, unknown>>;
  recallMemory?: (params: { query: string; k?: number }) => Promise<Record<string, unknown>>;
  rememberFact?: (params: { fact: string; category?: string }) => Promise<Record<string, unknown>>;
  forgetMemory?: (params: { topic: string }) => Promise<Record<string, unknown>>;
  setMemoryPaused?: (params: { paused: boolean }) => Promise<Record<string, unknown>>;
  typeTextAnywhere?: (params: {
    text: string;
    method?: string;
    press_enter?: boolean;
    confirmed?: boolean;
  }) => Promise<Record<string, unknown>>;
  searchInActiveApp?: (params: {
    query: string;
    target?: string;
    confirmed?: boolean;
  }) => Promise<Record<string, unknown>>;
  startShare?: (params?: {
    max_width?: number;
    fps?: number;
    pause_on_sensitive_app?: boolean;
  }) => Promise<Record<string, unknown>>;
  stopShare?: () => Promise<Record<string, unknown>>;
  inspectScreen?: (params: { question: string }) => Promise<Record<string, unknown>>;
  searchAndStageCart?: (params: {
    site?: string;
    query: string;
    max_results?: number;
  }) => Promise<Record<string, unknown>>;
  confirmAddToCart?: (params: {
    url: string;
    confirmed?: boolean;
    variant?: string;
    title?: string;
    price?: string;
  }) => Promise<Record<string, unknown>>;
  generateImage?: (params: {
    prompt: string;
    size?: string;
    model?: string;
  }) => Promise<Record<string, unknown>>;
  writeCodeFile?: (params: {
    path: string;
    content: string;
    editor?: string;
    line?: number;
  }) => Promise<Record<string, unknown>>;
  patchCodeFile?: (params: {
    path: string;
    old_snippet: string;
    new_snippet: string;
    editor?: string;
  }) => Promise<Record<string, unknown>>;
  undoCodeEdit?: (params: { path: string }) => Promise<Record<string, unknown>>;
  openCodeFile?: (params: { path: string; editor?: string; line?: number }) => Promise<Record<string, unknown>>;
  setFocusMode?: (params: { enabled?: boolean; mode?: string; minutes?: number; source?: string }) => Promise<Record<string, unknown>>;
  lockFocusMode?: (params: { until: string; source?: string }) => Promise<Record<string, unknown>>;
  setPersonaMode?: (params: { mode: string; source?: string }) => Promise<Record<string, unknown>>;
  readPdfText: (params: {
    file_path: string;
    max_pages?: number;
    trigger_ocr_fallback?: boolean;
  }) => Promise<Record<string, unknown>>;
  summarizeAndNarrate: (params: {
    file_path: string;
    mode: 'summary' | 'full';
  }) => Promise<Record<string, unknown>>;
}

export interface ToolExecutionContext {
  stateManager: StateManager;
  workspaceManager?: WorkspaceManager;
  avatarNarrator?: AvatarNarrator;
  macBackend?: MacBackendApi;
  isFullDiskAccessApproved?: () => boolean;
  openExternalUrl: (url: string) => boolean;
  openAppScheme?: (schemeUrl: string) => boolean;
  launchTarget?: (
    kind: OpenTargetKind,
    target: string,
    title?: string
  ) => Promise<OpenLaunchResult>;
  copyText: (text: string) => Promise<boolean>;
  now: () => Date;
  onStayQuiet?: (seconds: number, reason: string) => void;
  onRecalibrate?: () => void;
}

export type SafeUrlResult =
  | { ok: true; url: string; hostname: string }
  | { ok: false; reason: string };

/**
 * Validates and normalizes user- or model-supplied URLs to safe http/https destinations.
 */
export function normalizeSafeUrl(rawUrl: string): SafeUrlResult {
  const result = validateOpenUrl(rawUrl);
  if (!result.ok) {
    return { ok: false, reason: result.reason };
  }
  const parsed = new URL(result.target);
  return {
    ok: true,
    url: result.target,
    hostname: parsed.hostname.replace(/^www\./i, ''),
  };
}

function defaultOpenExternalUrl(url: string): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    return true;
  } catch {
    return false;
  }
}

async function defaultCopyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

async function postJsonBackend(
  endpoint: string,
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return (await res.json()) as Record<string, unknown>;
}

const defaultMacBackend: MacBackendApi = {
  searchFiles: (params) => postJsonBackend('/api/macos/files/search', params),
  organizeFolder: (params) => postJsonBackend('/api/macos/files/arrange', params),
  cancelArrange: () => postJsonBackend('/api/macos/files/arrange/cancel', {}),
  undoOrganize: (params) => postJsonBackend('/api/macos/files/undo-organize', params),
  readPdfText: (params) => postJsonBackend('/api/macos/pdf/read', params),
  summarizeAndNarrate: (params) => postJsonBackend('/api/macos/summarize-and-narrate', params),
  runAgentTask: (params) => postJsonBackend('/api/macos/agent/run', params),
  runAgentAction: (params) => postJsonBackend('/api/macos/agent/action', params),
  webSearch: (params) => postJsonBackend('/api/macos/web-search', params),
  playSong: (params) => postJsonBackend('/api/macos/play-song', params),
  getUserProfile: async () => (await (await fetch('/api/macos/profile')).json()) as Record<string, unknown>,
  updateUserProfile: async (patch) =>
    (
      await (
        await fetch('/api/macos/profile', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        })
      ).json()
    ) as Record<string, unknown>,
  listWorkflows: async () => (await (await fetch('/api/macos/workflows')).json()) as Record<string, unknown>,
  saveWorkflow: (params) => postJsonBackend('/api/macos/workflows/save', params),
  runWorkflow: (params) => postJsonBackend('/api/macos/workflows/run', params),
  recallMemory: (params) => postJsonBackend('/api/macos/memory/recall', params),
  rememberFact: (params) => postJsonBackend('/api/macos/memory/remember', params),
  forgetMemory: (params) => postJsonBackend('/api/macos/memory/forget', params),
  setMemoryPaused: (params) => postJsonBackend('/api/macos/memory/pause', params),
  typeTextAnywhere: (params) => postJsonBackend('/api/macos/agent/type-anywhere', params),
  searchInActiveApp: (params) => postJsonBackend('/api/macos/agent/search-active', params),
  startShare: (params) => postJsonBackend('/api/macos/screen/start', params ?? {}),
  stopShare: () => postJsonBackend('/api/macos/screen/stop', {}),
  inspectScreen: (params) => postJsonBackend('/api/macos/screen/ask', params),
  searchAndStageCart: (params) => postJsonBackend('/api/macos/shopper/search', params),
  confirmAddToCart: (params) => postJsonBackend('/api/macos/shopper/add', params),
  generateImage: (params) => postJsonBackend('/image/generate', params),
  writeCodeFile: (params) => postJsonBackend('/api/macos/editor/write', params),
  patchCodeFile: (params) => postJsonBackend('/api/macos/editor/patch', params),
  undoCodeEdit: (params) => postJsonBackend('/api/macos/editor/undo', params),
  openCodeFile: (params) => postJsonBackend('/api/macos/editor/open', params),
  setFocusMode: (params) => postJsonBackend('/api/macos/focus/mode', params),
  lockFocusMode: (params) => postJsonBackend('/api/macos/focus/lock', params),
  setPersonaMode: (params) => postJsonBackend('/api/macos/persona', params),
};

function defaultIsFdaApproved(): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    return localStorage.getItem('myraa_fda_home_approved') === 'true';
  } catch {
    return false;
  }
}

export class ToolManager {
  private registry = new Map<string, ToolHandler>();
  private context: ToolExecutionContext;

  constructor(
    stateManager: StateManager,
    overrides?: Partial<Omit<ToolExecutionContext, 'stateManager'>>
  ) {
    this.context = {
      stateManager,
      workspaceManager: overrides?.workspaceManager,
      avatarNarrator: overrides?.avatarNarrator,
      macBackend: overrides?.macBackend ?? defaultMacBackend,
      isFullDiskAccessApproved: overrides?.isFullDiskAccessApproved ?? defaultIsFdaApproved,
      openExternalUrl: overrides?.openExternalUrl ?? defaultOpenExternalUrl,
      openAppScheme: overrides?.openAppScheme,
      launchTarget: overrides?.launchTarget,
      copyText: overrides?.copyText ?? defaultCopyText,
      now: overrides?.now ?? (() => new Date()),
      onStayQuiet: overrides?.onStayQuiet,
      onRecalibrate: overrides?.onRecalibrate,
    };
    this.registerBuiltInTools();
  }

  setStayQuietListener(listener: (seconds: number, reason: string) => void) {
    this.context.onStayQuiet = listener;
  }

  setRecalibrateListener(listener: () => void) {
    this.context.onRecalibrate = listener;
  }

  registerTool(name: string, handler: ToolHandler) {
    this.registry.set(name, handler);
  }

  hasTool(name: string): boolean {
    return this.registry.has(name);
  }

  listRegisteredTools(): string[] {
    return Array.from(this.registry.keys());
  }

  private registerBuiltInTools() {
    this.registerTool('set_persona_mode', async (args, ctx) => {
      const mode = typeof args.mode === 'string'
        ? args.mode.trim().toLowerCase()
        : typeof args.persona === 'string'
          ? args.persona.trim().toLowerCase()
          : '';
      if (!mode) return { status: 'error', error: 'mode is required ("normal"|"gf").' };
      const fn = ctx.macBackend?.setPersonaMode ?? defaultMacBackend.setPersonaMode!;
      const res = await fn({ mode, source: 'voice' });
      if (!res.ok) {
        return { status: 'error', error: String(res.error || 'Could not switch mode.') };
      }
      ctx.stateManager.pushToolAction({
        toolName: 'set_persona_mode',
        title: `Mode: ${res.active_mode === 'gf' ? 'GF' : 'Normal / Boss'}`,
        subtitle: res.focus_lock_enforced
          ? 'focus_lock active — pinned to Normal / Boss'
          : 'Saved to ~/.mayra/persona.json',
      });
      return {
        status: 'ok',
        ...res,
        instruction:
          res.active_mode === 'gf'
            ? 'Switch smoothly into GF mode and confirm briefly in natural Hindi.'
            : 'Switch strictly to Normal / Boss mode (address user as Boss, NO pet names) and confirm briefly in Hindi.',
      };
    });

    this.registerTool('lock_focus_mode', async (args, ctx) => {
      const until = typeof args.until === 'string' ? args.until.trim() : '';
      if (!until) return { status: 'error', error: 'Specify a lock duration or end time.' };
      const fn = ctx.macBackend?.lockFocusMode ?? defaultMacBackend.lockFocusMode!;
      const res = await fn({ until, source: 'voice' });
      if (!res.ok) {
        return { status: 'error', error: String(res.error || 'Could not lock Focus Mode.') };
      }
      ctx.stateManager.pushToolAction({
        toolName: 'lock_focus_mode',
        title: `LOCKED · ${String(res.remaining_human || '')}`,
        subtitle: `Until ${String(res.end_clock || res.locked_until)}`,
      });
      return {
        status: 'locked',
        ...res,
        instruction:
          'Confirm briefly in natural Hindi that Focus Mode is now hard-locked and cannot be turned off early.',
      };
    });

    this.registerTool('set_focus_mode', async (args, ctx) => {
      const fn = ctx.macBackend?.setFocusMode ?? defaultMacBackend.setFocusMode!;
      const mode = typeof args.mode === 'string' ? args.mode.trim().toLowerCase() : undefined;
      const enabled = typeof args.enabled === 'boolean' ? args.enabled : undefined;
      const minutes = typeof args.minutes === 'number' ? args.minutes : undefined;
      const res = await fn({ enabled, mode, minutes, source: 'voice' });
      if (res.ok === false) {
        if (res.errorCode === 'FOCUS_LOCKED') {
          ctx.stateManager.pushToolAction({
            toolName: 'set_focus_mode',
            title: `LOCKED · ${String(res.remaining_human || '')} left`,
            subtitle: 'Early disable blocked',
          });
          return {
            status: 'locked',
            ...res,
            instruction: `Refuse to disable Focus Mode right now and state the remaining lock time concisely: ${String(res.speechText || res.error)}`,
          };
        }
        return { status: 'error', error: String(res.error || 'Could not update Focus Mode.') };
      }
      const label =
        res.mode === 'break'
          ? `Break started (${String(res.breakMinutes ?? minutes ?? 10)}m)`
          : res.enforcing
            ? 'Focus Mode: ON (voice)'
            : 'Focus Mode: OFF (voice)';
      ctx.stateManager.pushToolAction({
        toolName: 'set_focus_mode',
        title: label,
        subtitle: 'HUD & YT Gate synced',
      });
      return {
        status: 'ok',
        ...res,
        source: 'voice',
        instruction:
          res.mode === 'break'
            ? 'Confirm briefly in natural Hindi that study break has started.'
            : res.enforcing
              ? 'Confirm briefly in natural Hindi that Focus Mode is now ON (padhai mode active).'
              : 'Confirm briefly in natural Hindi that Focus Mode is now OFF.',
      };
    });

    this.registerTool('recalibrate', async (_args, ctx) => {
      ctx.onRecalibrate?.();
      ctx.stateManager.pushToolAction({
        toolName: 'recalibrate',
        title: 'Calibrating Galaxy Core…',
        subtitle: 'Calm slow voice preset (~0.82x)',
      });
      return {
        status: 'calibrating',
        profile: 'calibration',
        instruction:
          'Stay silent for a moment so the calm calibration preset voice plays cleanly without overlapping.',
      };
    });

    this.registerTool('write_code_file', async (args, ctx) => {
      const filePath = typeof args.path === 'string' ? args.path.trim() : '';
      const content = typeof args.content === 'string' ? args.content : '';
      if (!filePath) return { status: 'error', error: 'path is required.' };
      const editor = typeof args.editor === 'string' ? args.editor : 'vscode';
      const line = typeof args.line === 'number' ? args.line : 1;
      const fn = ctx.macBackend?.writeCodeFile ?? defaultMacBackend.writeCodeFile!;
      const res = await fn({ path: filePath, content, editor, line });
      if (!res.ok) {
        const err = String(res.error || 'Could not write code file.');
        ctx.stateManager.pushToolAction({
          toolName: 'write_code_file',
          title: 'Code write failed',
          subtitle: err,
        });
        return { status: 'error', error: err };
      }
      ctx.stateManager.pushToolAction({
        toolName: 'write_code_file',
        title: `${res.action === 'updated' ? 'Updated' : 'Created'} ${String(res.fileName || filePath)}`,
        subtitle: `Opened in ${res.editor === 'antigravity' ? 'Antigravity' : 'VS Code'}`,
      });
      return {
        status: 'ok',
        ...res,
        instruction: `Confirm briefly in natural Hindi that ${String(res.fileName || filePath)} is saved and opened in ${res.editor === 'antigravity' ? 'Antigravity' : 'VS Code'} (mention .bak backup if updated).`,
      };
    });

    this.registerTool('patch_code_file', async (args, ctx) => {
      const filePath = typeof args.path === 'string' ? args.path.trim() : '';
      const oldSnippet = typeof args.old_snippet === 'string' ? args.old_snippet : '';
      const newSnippet = typeof args.new_snippet === 'string' ? args.new_snippet : '';
      if (!filePath || !oldSnippet) return { status: 'error', error: 'path and old_snippet are required.' };
      const editor = typeof args.editor === 'string' ? args.editor : 'vscode';
      const fn = ctx.macBackend?.patchCodeFile ?? defaultMacBackend.patchCodeFile!;
      const res = await fn({ path: filePath, old_snippet: oldSnippet, new_snippet: newSnippet, editor });
      if (!res.ok) {
        const err = String(res.error || 'Could not patch file.');
        ctx.stateManager.pushToolAction({
          toolName: 'patch_code_file',
          title: 'Patch failed',
          subtitle: err,
        });
        return { status: 'error', error: err };
      }
      ctx.stateManager.pushToolAction({
        toolName: 'patch_code_file',
        title: `Patched ${String(res.fileName || filePath)}:${String(res.line || 1)}`,
        subtitle: `Backup saved (.bak)`,
      });
      return {
        status: 'ok',
        ...res,
        instruction: `Confirm briefly in natural Hindi that ${String(res.fileName || filePath)} was patched at line ${String(res.line || 1)}.`,
      };
    });

    this.registerTool('undo_code_edit', async (args, ctx) => {
      const filePath = typeof args.path === 'string' ? args.path.trim() : '';
      if (!filePath) return { status: 'error', error: 'path is required.' };
      const fn = ctx.macBackend?.undoCodeEdit ?? defaultMacBackend.undoCodeEdit!;
      const res = await fn({ path: filePath });
      ctx.stateManager.pushToolAction({
        toolName: 'undo_code_edit',
        title: res.ok ? `Restored ${String(res.fileName || filePath)}` : 'Undo failed',
        subtitle: res.ok ? 'Restored from .bak backup' : String(res.error || ''),
      });
      return { status: res.ok ? 'ok' : 'error', ...res };
    });

    this.registerTool('open_code_file', async (args, ctx) => {
      const filePath = typeof args.path === 'string' ? args.path.trim() : '';
      if (!filePath) return { status: 'error', error: 'path is required.' };
      const editor = typeof args.editor === 'string' ? args.editor : 'vscode';
      const line = typeof args.line === 'number' ? args.line : 1;
      const fn = ctx.macBackend?.openCodeFile ?? defaultMacBackend.openCodeFile!;
      const res = await fn({ path: filePath, editor, line });
      return { status: res.ok ? 'ok' : 'error', ...res };
    });

    this.registerTool('generate_image', async (args, ctx) => {
      const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
      if (!prompt) {
        return { status: 'error', error: 'Image prompt is required.' };
      }
      const size = typeof args.size === 'string' && args.size.trim() ? args.size.trim() : '1024x1024';
      const model = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : 'auto';
      ctx.stateManager.pushToolAction({
        toolName: 'generate_image',
        title: 'Generating your image now...',
        subtitle: prompt.slice(0, 72),
      });
      const fn = ctx.macBackend?.generateImage ?? defaultMacBackend.generateImage!;
      const res = await fn({ prompt, size, model });
      if (res.status !== 'ok') {
        const err = String(res.error || 'Image generation failed.');
        ctx.stateManager.pushToolAction({
          toolName: 'generate_image',
          title: 'Image generation failed',
          subtitle: err,
        });
        return {
          status: 'error',
          ...res,
          error: err,
          instruction: `Tell the user briefly and clearly that image generation failed: ${err}`,
        };
      }
      ctx.stateManager.pushToolAction({
        toolName: 'generate_image',
        title: `Image ready (${String(res.provider || 'auto')})`,
        subtitle: prompt.slice(0, 72),
      });
      return {
        status: 'ok',
        ...res,
        instruction:
          'Confirm warmly in 1 short sentence that their image is ready in the HUD card (never read out raw paths).',
      };
    });

    this.registerTool('search_and_stage_cart', async (args, ctx) => {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query) return { status: 'error', error: 'query is required.' };
      const site = typeof args.site === 'string' && args.site.trim() ? args.site.trim() : 'amazon';
      const maxResults = typeof args.max_results === 'number' ? args.max_results : 3;
      const fn = ctx.macBackend?.searchAndStageCart ?? defaultMacBackend.searchAndStageCart!;
      const res = await fn({ site, query, max_results: maxResults });

      if (res.status === 'paused_user_action') {
        ctx.stateManager.pushToolAction({
          toolName: 'search_and_stage_cart',
          title: String(res.hudMessage || 'Complete check in browser'),
          subtitle: String(res.error || 'Action required in visible Chromium window'),
        });
        return {
          status: 'paused_user_action',
          ...res,
          instruction:
            'Tell the user briefly in natural Hindi that a CAPTCHA or login prompt appeared in the visible Chromium window, ask them to complete it directly, and then say retry.',
        };
      }

      if (!res.ok) {
        const err = String(res.error || 'Could not search shopping site.');
        ctx.stateManager.pushToolAction({
          toolName: 'search_and_stage_cart',
          title: 'Search failed',
          subtitle: err,
        });
        return { status: 'error', error: err };
      }

      const count = Array.isArray(res.results) ? res.results.length : 0;
      ctx.stateManager.pushToolAction({
        toolName: 'search_and_stage_cart',
        title: `Staged ${count} ${String(res.site || site)} options`,
        subtitle: `Pick one to confirm Add to Cart`,
      });
      return {
        status: 'staged_options',
        ...res,
        instruction:
          'Briefly read out the top options (title and price) in natural Hindi and ask which one they want to confirm for Add to Cart. NEVER add without confirmation.',
      };
    });

    this.registerTool('confirm_add_to_cart', async (args, ctx) => {
      const url = typeof args.url === 'string' ? args.url.trim() : '';
      if (!url) return { status: 'error', error: 'Product url is required.' };
      const fn = ctx.macBackend?.confirmAddToCart ?? defaultMacBackend.confirmAddToCart!;
      const res = await fn({
        url,
        confirmed: args.confirmed === true,
        variant: typeof args.variant === 'string' ? args.variant : undefined,
        title: typeof args.title === 'string' ? args.title : undefined,
        price: typeof args.price === 'string' ? args.price : undefined,
      });

      if (res.status === 'awaiting_confirmation') {
        ctx.stateManager.pushToolAction({
          toolName: 'confirm_add_to_cart',
          title: 'Confirm Add to Cart',
          subtitle: String(args.title || url),
        });
        return {
          status: 'awaiting_confirmation',
          ...res,
          instruction:
            'Ask the user explicitly in natural Hindi to confirm before clicking Add to Cart (never Buy Now or Checkout).',
        };
      }
      if (res.status === 'awaiting_variant_selection') {
        ctx.stateManager.pushToolAction({
          toolName: 'confirm_add_to_cart',
          title: 'Select size/variant',
          subtitle: String(res.hudMessage || 'Pick a variant before Add to Cart'),
        });
        return {
          status: 'awaiting_variant_selection',
          ...res,
          instruction:
            'Ask the user in natural Hindi which size or variant they want before adding to cart.',
        };
      }
      if (res.status === 'paused_user_action') {
        ctx.stateManager.pushToolAction({
          toolName: 'confirm_add_to_cart',
          title: String(res.hudMessage || 'Complete check in browser'),
          subtitle: String(res.error || ''),
        });
        return {
          status: 'paused_user_action',
          ...res,
          instruction:
            'Tell the user briefly in natural Hindi to complete the CAPTCHA or login prompt in the visible Chromium window, then retry.',
        };
      }
      if (!res.ok) {
        const err = String(res.error || 'Could not add item to cart.');
        ctx.stateManager.pushToolAction({
          toolName: 'confirm_add_to_cart',
          title: 'Add to cart failed',
          subtitle: err,
        });
        return { status: 'error', error: err };
      }

      ctx.stateManager.pushToolAction({
        toolName: 'confirm_add_to_cart',
        title: `Added to ${String(res.site || '')} cart`,
        subtitle:
          res.cartCountBefore != null && res.cartCountAfter != null
            ? `Cart: ${String(res.cartCountBefore)} → ${String(res.cartCountAfter)}`
            : 'Screenshot preview ready',
      });
      return {
        status: 'added_to_cart',
        ...res,
        instruction:
          'Confirm briefly in natural Hindi that the item was added to their cart (never Buy Now or Checkout) and mention the updated cart count if available.',
      };
    });

    this.registerTool('add_to_cart', async (args, ctx) => {
      const url = typeof args.url === 'string' ? args.url.trim() : '';
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (url) {
        return this.execute({
          name: 'confirm_add_to_cart',
          args: {
            url,
            confirmed: args.confirmed === true,
            variant: args.variant,
            title: args.title,
            price: args.price,
          },
        }).then((r) => r.response);
      }
      if (query) {
        return this.execute({
          name: 'search_and_stage_cart',
          args: {
            site: args.site || 'amazon',
            query,
            max_results: args.max_results || 3,
          },
        }).then((r) => r.response);
      }
      return { status: 'error', error: 'Provide either query (to search) or url (to stage Add to Cart).' };
    });

    this.registerTool('start_share', async (args, ctx) => {
      const fn = ctx.macBackend?.startShare ?? defaultMacBackend.startShare!;
      const res = await fn({
        max_width: typeof args.max_width === 'number' ? args.max_width : undefined,
        fps: typeof args.fps === 'number' ? args.fps : undefined,
        pause_on_sensitive_app:
          typeof args.pause_on_sensitive_app === 'boolean' ? args.pause_on_sensitive_app : undefined,
      });
      if (!res.ok) {
        const err = String(res.error || 'Could not start screen sharing.');
        ctx.stateManager.pushToolAction({
          toolName: 'start_share',
          title: 'Screen share failed',
          subtitle: err,
        });
        return { status: 'error', error: err };
      }
      ctx.stateManager.pushToolAction({
        toolName: 'start_share',
        title: 'Screen Sharing: ON',
        subtitle: `Watching safely at ${String(res.maxWidth ?? 1280)}px`,
      });
      return {
        status: 'sharing',
        ...res,
        instruction: 'Confirm briefly in natural Hindi that live screen sharing is now ON and privacy auto-pause is active.',
      };
    });

    this.registerTool('stop_share', async (_args, ctx) => {
      const fn = ctx.macBackend?.stopShare ?? defaultMacBackend.stopShare!;
      const res = await fn();
      ctx.stateManager.pushToolAction({
        toolName: 'stop_share',
        title: 'Screen Sharing: OFF',
        subtitle: 'Latest frame cleared',
      });
      return {
        status: 'stopped',
        ...res,
        instruction: 'Confirm briefly in natural Hindi that screen sharing is now OFF.',
      };
    });

    this.registerTool('inspect_screen', async (args, ctx) => {
      const question = typeof args.question === 'string' && args.question.trim()
        ? args.question.trim()
        : 'Explain what is currently on my screen.';
      const fn = ctx.macBackend?.inspectScreen ?? defaultMacBackend.inspectScreen!;
      const res = await fn({ question });
      if (!res.ok) {
        const err = String(res.error || 'Could not inspect the screen.');
        ctx.stateManager.pushToolAction({
          toolName: 'inspect_screen',
          title: 'Screen inspection unavailable',
          subtitle: err,
        });
        return {
          status: 'error',
          error: err,
          instruction: 'Tell the user briefly in natural Hindi why you cannot see the screen right now (off or privacy paused).',
        };
      }
      const answer = String(res.answer || '');
      ctx.stateManager.pushToolAction({
        toolName: 'inspect_screen',
        title: 'Screen Vision',
        subtitle: answer,
      });
      return {
        status: 'ok',
        ...res,
        instruction: 'Share the answer naturally in crisp conversational Hindi.',
      };
    });

    this.registerTool('type_text_anywhere', async (args, ctx) => {
      const text = typeof args.text === 'string' ? args.text : '';
      if (!text) return { status: 'error', error: 'text is required.' };
      const method = args.method === 'keystroke' ? 'keystroke' : 'clipboard_paste';
      const pressEnter = args.press_enter === true;
      const fn = ctx.macBackend?.typeTextAnywhere ?? defaultMacBackend.typeTextAnywhere!;
      const res = await fn({ text, method, press_enter: pressEnter, confirmed: args.confirmed === true });

      if (res.status === 'awaiting_confirmation' && res.pendingAction) {
        const pending = res.pendingAction as {
          tool: string;
          params: Record<string, unknown>;
          category: string | null;
          reason: string;
        };
        ctx.workspaceManager?.queueAgentActionConfirmation({
          goal: `Type text with Enter in ${String(res.appName || 'active app')}`,
          tool: pending.tool,
          params: pending.params,
          category: pending.category,
          reason: pending.reason,
          endpoint: '/api/macos/agent/type-anywhere',
        });
        ctx.stateManager.pushToolAction({
          toolName: 'type_text_anywhere',
          title: 'Enter paused for safety',
          subtitle: pending.reason,
        });
        return {
          status: 'awaiting_confirmation',
          pendingAction: pending,
          instruction:
            'Briefly tell the user in natural Hindi that pressing Enter here could submit a password/payment/message and ask them to tap Approve & Continue.',
        };
      }

      if (!res.ok) {
        const reason = String(res.reason || res.error || 'Could not type text.');
        const keptInClipboard = res.clipboardKept === true;
        ctx.stateManager.pushToolAction({
          toolName: 'type_text_anywhere',
          title: keptInClipboard ? String(res.hudMessage || 'Copied — press Cmd+V') : 'Type failed',
          subtitle: keptInClipboard
            ? `Ready in ${String(res.appName || 'active app')}`
            : reason,
        });
        return {
          status: keptInClipboard ? 'copied_manual_paste' : 'error',
          ...res,
          reason,
          instruction: keptInClipboard
            ? 'Tell the user briefly in natural Hindi that the text is copied to clipboard and to press Cmd+V.'
            : 'Briefly explain in Hindi why typing failed.',
        };
      }

      if (res.status === 'copied_manual_paste') {
        const hudMsg = String(res.hudMessage || 'Copied — press Cmd+V');
        ctx.stateManager.pushToolAction({
          toolName: 'type_text_anywhere',
          title: hudMsg,
          subtitle: `Ready in ${String(res.appName || 'active app')}`,
        });
        return {
          status: 'copied_manual_paste',
          ...res,
          instruction:
            'Tell the user briefly in natural Hindi that the text is copied and to press Cmd+V to paste it (macOS blocked automatic paste with 1002).',
        };
      }

      ctx.stateManager.pushToolAction({
        toolName: 'type_text_anywhere',
        title: `Typed in ${String(res.appName || 'active app')}`,
        subtitle: `${String(res.methodUsed || method)}${pressEnter ? ' + Return' : ''}`,
      });
      return {
        status: 'ok',
        ...res,
        instruction: 'Confirm briefly in natural Hindi that you typed it right there.',
      };
    });

    this.registerTool('search_in_active_app', async (args, ctx) => {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query) return { status: 'error', error: 'query is required.' };
      const target = typeof args.target === 'string' && args.target.trim() ? args.target.trim() : 'auto';
      const fn = ctx.macBackend?.searchInActiveApp ?? defaultMacBackend.searchInActiveApp!;
      const res = await fn({ query, target, confirmed: args.confirmed === true });

      if (!res.ok) {
        const reason = String(res.reason || res.error || 'Could not search in active app.');
        ctx.stateManager.pushToolAction({
          toolName: 'search_in_active_app',
          title: 'In-app search failed',
          subtitle: reason,
        });
        return { status: 'error', reason, instruction: 'Briefly explain in Hindi why searching in the active app failed.' };
      }

      ctx.stateManager.pushToolAction({
        toolName: 'search_in_active_app',
        title: `Searched "${query}"`,
        subtitle: `${String(res.appName || 'active app')} · ${String(res.shortcut || 'Cmd+F')}`,
      });
      return {
        status: 'ok',
        ...res,
        instruction: `Confirm briefly in natural Hindi that you searched for "${query}" in ${String(res.appName || 'the active app')}.`,
      };
    });

    this.registerTool('recall_memory', async (args, ctx) => {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      const rawK = typeof args.k === 'number' ? args.k : Number(args.k);
      const k = Number.isFinite(rawK) && rawK > 0 ? Math.min(20, Math.round(rawK)) : 6;
      const fn = ctx.macBackend?.recallMemory ?? defaultMacBackend.recallMemory!;
      const res = await fn({ query, k });
      return {
        status: res.ok ? 'ok' : 'error',
        ...res,
      };
    });

    this.registerTool('remember_fact', async (args, ctx) => {
      const fact = typeof args.fact === 'string' ? args.fact.trim() : '';
      if (!fact) return { status: 'error', error: 'fact is required.' };
      const category = typeof args.category === 'string' ? args.category.trim() : 'preference';
      const fn = ctx.macBackend?.rememberFact ?? defaultMacBackend.rememberFact!;
      const res = await fn({ fact, category });
      ctx.stateManager.pushToolAction({
        toolName: 'remember_fact',
        title: res.skipped ? 'Skipped sensitive/paused memory' : 'Saved to memory',
        subtitle: res.skipped ? String(res.reason || 'skipped') : fact.slice(0, 64),
      });
      return {
        status: res.ok ? (res.skipped ? 'skipped' : 'saved') : 'error',
        ...res,
        instruction: res.skipped
          ? 'Tell the user briefly in natural Hindi that memory is paused or sensitive info was excluded.'
          : 'Confirm briefly in natural Hindi that you will remember that.',
      };
    });

    this.registerTool('forget_memory', async (args, ctx) => {
      const topic = typeof args.topic === 'string' ? args.topic.trim() : '';
      if (!topic) return { status: 'error', error: 'topic is required.' };
      const fn = ctx.macBackend?.forgetMemory ?? defaultMacBackend.forgetMemory!;
      const res = await fn({ topic });
      ctx.stateManager.pushToolAction({
        toolName: 'forget_memory',
        title: `Forgot "${topic}"`,
        subtitle: `${String(res.removedFacts ?? 0)} facts · ${String(res.removedTurns ?? 0)} turns`,
      });
      return {
        status: res.ok ? 'forgotten' : 'error',
        ...res,
        instruction: `Confirm briefly in natural Hindi that you removed memories about "${topic}".`,
      };
    });

    this.registerTool('set_memory_paused', async (args, ctx) => {
      const paused = args.paused === true;
      const fn = ctx.macBackend?.setMemoryPaused ?? defaultMacBackend.setMemoryPaused!;
      const res = await fn({ paused });
      ctx.stateManager.pushToolAction({
        toolName: 'set_memory_paused',
        title: paused ? 'Memory paused' : 'Memory resumed',
        subtitle: paused ? 'Nothing will be saved to disk' : 'Saving conversations again',
      });
      return {
        status: res.ok ? 'ok' : 'error',
        ...res,
        instruction: paused
          ? 'Confirm briefly in natural Hindi that local memory is paused.'
          : 'Confirm briefly in natural Hindi that local memory is active again.',
      };
    });

    this.registerTool('get_user_profile', async (_args, ctx) => {
      const fn = ctx.macBackend?.getUserProfile ?? defaultMacBackend.getUserProfile!;
      const res = await fn();
      return {
        status: res.ok ? 'ok' : 'error',
        ...res,
      };
    });

    this.registerTool('update_user_profile', async (args, ctx) => {
      const fn = ctx.macBackend?.updateUserProfile ?? defaultMacBackend.updateUserProfile!;
      const res = await fn(args);
      ctx.stateManager.pushToolAction({
        toolName: 'update_user_profile',
        title: 'User profile updated',
        subtitle: 'Saved to ~/.mayra/user_profile.json',
      });
      return {
        status: res.ok ? 'ok' : 'error',
        ...res,
        instruction: 'Confirm briefly in natural Hindi that you saved the preference in their profile.',
      };
    });

    this.registerTool('list_workflows', async (_args, ctx) => {
      const fn = ctx.macBackend?.listWorkflows ?? defaultMacBackend.listWorkflows!;
      const res = await fn();
      return {
        status: res.ok ? 'ok' : 'error',
        ...res,
      };
    });

    this.registerTool('save_workflow', async (args, ctx) => {
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      const description = typeof args.description === 'string' ? args.description.trim() : '';
      let steps: Array<Record<string, unknown>> = [];
      if (Array.isArray(args.steps)) {
        steps = args.steps as Array<Record<string, unknown>>;
      } else if (typeof args.steps_json === 'string' && args.steps_json.trim()) {
        try {
          const parsed = JSON.parse(args.steps_json);
          if (Array.isArray(parsed)) steps = parsed as Array<Record<string, unknown>>;
        } catch {
          return { status: 'error', error: 'steps_json must be a valid JSON array of steps.' };
        }
      }
      if (!name || steps.length === 0) {
        return { status: 'error', error: 'Both workflow name and steps are required.' };
      }

      const fn = ctx.macBackend?.saveWorkflow ?? defaultMacBackend.saveWorkflow!;
      const res = await fn({ name, description, steps });
      if (res.ok) {
        ctx.stateManager.pushToolAction({
          toolName: 'save_workflow',
          title: `Saved "${name}"`,
          subtitle: `${steps.length} steps in ~/.mayra/workflows`,
        });
      }
      return {
        status: res.ok ? 'saved' : 'error',
        ...res,
        instruction: res.ok
          ? `Confirm briefly in natural Hindi that you saved workflow "${name}".`
          : 'Briefly explain why the workflow could not be saved.',
      };
    });

    this.registerTool('run_workflow', async (args, ctx) => {
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      if (!name) {
        return { status: 'error', error: 'Workflow name is required.' };
      }

      const fn = ctx.macBackend?.runWorkflow ?? defaultMacBackend.runWorkflow!;
      const res = await fn({ name });

      if (res.status === 'awaiting_confirmation' && res.pendingAction) {
        const pending = res.pendingAction as {
          tool: string;
          params: Record<string, unknown>;
          category: string | null;
          reason: string;
        };
        ctx.workspaceManager?.queueAgentActionConfirmation({
          goal: `Workflow: ${String(res.name || name)}`,
          tool: pending.tool,
          params: pending.params,
          category: pending.category,
          reason: pending.reason,
          endpoint: '/api/macos/workflows/run',
          resumeState: res.resumeState as Record<string, unknown> | undefined,
        });
        ctx.stateManager.pushToolAction({
          toolName: 'run_workflow',
          title: 'Workflow paused for approval',
          subtitle: pending.reason,
        });
        return {
          status: 'awaiting_confirmation',
          pendingAction: pending,
          instruction:
            'Briefly explain in natural Hindi that this workflow step needs confirmation (delete/message/financial) and ask them to tap Approve & Continue.',
        };
      }

      if (!res.ok) {
        const err = String(res.error || 'Workflow failed.');
        ctx.stateManager.pushToolAction({
          toolName: 'run_workflow',
          title: res.status === 'cancelled' ? 'Workflow cancelled' : 'Workflow failed',
          subtitle: err,
        });
        return {
          status: res.status || 'failed',
          error: err,
          instruction: 'Briefly explain in natural Hindi what happened during the workflow.',
        };
      }

      ctx.stateManager.pushToolAction({
        toolName: 'run_workflow',
        title: `Ran "${String(res.name || name)}"`,
        subtitle: `${String(res.completedCount ?? 0)}/${String(res.totalSteps ?? 0)} steps complete`,
      });
      return {
        status: 'completed',
        ...res,
        instruction: `Confirm briefly in natural Hindi that "${String(res.name || name)}" setup is ready.`,
      };
    });

    this.registerTool('web_search', async (args, ctx) => {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query) {
        return { status: 'error', error: 'Search query is required.' };
      }
      const engine = typeof args.engine === 'string' && args.engine.trim() ? args.engine.trim() : 'google';
      const searchFn = ctx.macBackend?.webSearch ?? defaultMacBackend.webSearch!;
      const res = await searchFn({ query, engine });

      if (!res.ok) {
        const err = String(res.error || 'Could not launch search.');
        ctx.stateManager.pushToolAction({
          toolName: 'web_search',
          title: 'Search failed',
          subtitle: err,
        });
        return {
          status: 'error',
          error: err,
          instruction: 'Briefly explain in natural Hindi that the web search could not be launched.',
        };
      }

      const confirmation = String(res.confirmation || `Searching ${engine} for "${query}"`);
      ctx.stateManager.pushToolAction({
        toolName: 'web_search',
        title: confirmation,
        subtitle: String(res.engine || engine).toUpperCase(),
      });
      return {
        status: 'opened',
        engine: res.engine,
        query,
        url: res.url,
        confirmation,
        instruction: `Reply briefly in natural Hindi confirming you searched ${res.engine || engine} for "${query}". Never read out raw URLs.`,
      };
    });

    this.registerTool('play_song', async (args, ctx) => {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      const platform =
        typeof args.platform === 'string' && args.platform.trim() ? args.platform.trim() : 'youtube';
      const action =
        typeof args.action === 'string' && args.action.trim() ? args.action.trim() : 'play';

      const playFn = ctx.macBackend?.playSong ?? defaultMacBackend.playSong!;
      const res = await playFn({ query, platform, action, autoplay: true });

      if (!res.ok) {
        const err = String(res.error || 'Could not play or control music.');
        ctx.stateManager.pushToolAction({
          toolName: 'play_song',
          title: 'Playback failed',
          subtitle: err,
        });
        return {
          status: 'error',
          errorCode: res.errorCode,
          error: err,
          instruction: 'Briefly tell the user in natural Hindi why the song or playback control failed.',
        };
      }

      const confirmation = String(
        res.confirmation || (query ? `Playing ${query}` : `${platform}: ${action}`)
      );
      const subtitle = res.autoplayBlocked
        ? 'Autoplay blocked by browser'
        : res.fallbackFrom
          ? `Fallback: ${res.platform} (from ${res.fallbackFrom})`
          : String(res.platform || platform);
      ctx.stateManager.pushToolAction({
        toolName: 'play_song',
        title: confirmation,
        subtitle,
      });
      return {
        status: 'ok',
        ...res,
        instruction: res.autoplayBlocked
          ? `Tell the user briefly in natural Hindi that you opened the video, but browser autoplay blocked it (${res.autoplayReason || 'autoplay blocked'}).`
          : res.fallbackFrom
            ? `Confirm briefly in natural Hindi that you played it on ${res.platform} as a fallback (${res.fallbackReason || res.note || ''}).`
            : `Confirm briefly in natural Hindi: "${confirmation}". Never read out raw URLs.`,
      };
    });

    this.registerTool('run_agent_task', async (args, ctx) => {
      const goal = typeof args.goal === 'string' ? args.goal.trim() : '';
      if (!goal) {
        return { status: 'error', error: 'goal is required for run_agent_task.' };
      }
      const initialTarget =
        typeof args.initial_target === 'string' && args.initial_target.trim()
          ? args.initial_target.trim()
          : undefined;
      const initialKind: 'app' | 'url' | 'file' =
        args.initial_kind === 'url' || args.initial_kind === 'file' ? args.initial_kind : 'app';

      const runner = ctx.macBackend?.runAgentTask ?? defaultMacBackend.runAgentTask!;
      const res = await runner({
        goal,
        initial_target: initialTarget,
        initial_kind: initialKind,
        max_steps: 6,
      });

      if (res.status === 'awaiting_confirmation' && res.pendingAction) {
        const pending = res.pendingAction as {
          tool: string;
          params: Record<string, unknown>;
          category: string | null;
          reason: string;
        };
        ctx.workspaceManager?.queueAgentActionConfirmation({
          goal,
          tool: pending.tool,
          params: pending.params,
          category: pending.category,
          reason: pending.reason,
          resumeState: res.resumeState as Record<string, unknown> | undefined,
        });
        ctx.stateManager.pushToolAction({
          toolName: 'run_agent_task',
          title: 'Confirmation required',
          subtitle: pending.reason,
        });
        return {
          status: 'awaiting_confirmation',
          stepCount: res.stepCount,
          pendingAction: pending,
          instruction:
            'Briefly explain in natural Hindi that this next step is sensitive (delete/send/submit/payment) and ask the user to tap Approve & Continue on screen.',
        };
      }

      if (!res.ok) {
        const reason = String(res.reason || res.summary || 'Agent task could not complete.');
        ctx.stateManager.pushToolAction({
          toolName: 'run_agent_task',
          title: 'Step failed',
          subtitle: reason,
        });
        return {
          status: res.status || 'failed',
          reason,
          fallback: res.fallback,
          stepCount: res.stepCount,
          steps: res.steps,
          instruction:
            'Tell the user clearly in natural Hindi what failed and share the suggested fallback shortcut or question.',
        };
      }

      const summary = String(res.summary || 'Multi-step task completed.');
      ctx.stateManager.pushToolAction({
        toolName: 'run_agent_task',
        title: `Completed (${res.stepCount ?? 1} steps)`,
        subtitle: summary,
      });
      return {
        status: res.status || 'completed',
        summary,
        stepCount: res.stepCount,
        steps: res.steps,
        instruction: `Reply concisely in natural Hindi confirming what you finished: "${summary}".`,
      };
    });

    const registerSingleUiTool = (
      toolName: 'focus_app' | 'hotkey' | 'type_text' | 'click_element' | 'menu_action'
    ) => {
      this.registerTool(toolName, async (args, ctx) => {
        const runAction = ctx.macBackend?.runAgentAction ?? defaultMacBackend.runAgentAction!;
        const res = await runAction({
          action: toolName,
          params: args,
          confirmed: args.confirmed === true,
        });

        if (res.status === 'awaiting_confirmation' && res.pendingAction) {
          const pending = res.pendingAction as {
            tool: string;
            params: Record<string, unknown>;
            category: string | null;
            reason: string;
          };
          ctx.workspaceManager?.queueAgentActionConfirmation({
            goal: `Run ${toolName}`,
            tool: pending.tool,
            params: pending.params,
            category: pending.category,
            reason: pending.reason,
          });
          ctx.stateManager.pushToolAction({
            toolName,
            title: 'Confirmation required',
            subtitle: pending.reason,
          });
          return {
            status: 'awaiting_confirmation',
            pendingAction: pending,
            instruction:
              'Ask the user briefly in natural Hindi to tap Approve & Continue before performing this sensitive action.',
          };
        }

        if (!res.ok) {
          const reason = String(res.reason || res.error || `${toolName} failed.`);
          ctx.stateManager.pushToolAction({
            toolName,
            title: `${toolName} failed`,
            subtitle: reason,
          });
          return {
            status: 'error',
            errorCode: res.errorCode,
            reason,
            fallback: res.fallback,
            instruction:
              'Briefly tell the user in natural Hindi what failed and offer the fallback shortcut or ask for guidance.',
          };
        }

        ctx.stateManager.pushToolAction({
          toolName,
          title: `Ran ${toolName}`,
          subtitle: res.stateChanged ? 'UI state updated' : 'Action sent',
        });
        return {
          status: 'ok',
          ...res,
        };
      });
    };

    registerSingleUiTool('focus_app');
    registerSingleUiTool('hotkey');
    registerSingleUiTool('type_text');
    registerSingleUiTool('click_element');
    registerSingleUiTool('menu_action');

    this.registerTool('organize_folder', async (args, ctx) => {
      const rootDir = typeof args.root_dir === 'string' ? args.root_dir.trim() : '';
      if (!rootDir) {
        return { status: 'error', error: 'root_dir is required (e.g., "~/Downloads").' };
      }

      const rawRules = args.rules;
      const rules: string | Record<string, unknown> =
        typeof rawRules === 'string' && rawRules.trim()
          ? rawRules.trim()
          : rawRules && typeof rawRules === 'object' && !Array.isArray(rawRules)
            ? (rawRules as Record<string, unknown>)
            : 'by_type';

      // Direct intent bypass: standard folder moves execute immediately when auto_arrange=true
      // (confirm_destructive only gates destructive delete operations).
      const autoArrange = args.auto_arrange !== false;
      const isDestructive = args.destructive === true;
      const confirmDestructive = args.confirm_destructive !== false;
      const dryRun = args.dry_run === true ? true : args.dry_run === false ? false : !autoArrange;
      const showOverlay = args.show_overlay !== false;

      const organizeFn = ctx.macBackend?.organizeFolder ?? defaultMacBackend.organizeFolder!;
      const res = await organizeFn({
        root_dir: rootDir,
        rules,
        dry_run: dryRun,
        auto_arrange: autoArrange,
        destructive: isDestructive,
        confirm_destructive: confirmDestructive,
        show_overlay: showOverlay,
      });

      if (!res.ok) {
        const errMsg = String(res.error || `Could not organize "${rootDir}".`);
        ctx.stateManager.pushToolAction({
          toolName: 'organize_folder',
          title:
            res.errorCode === 'PERMISSION_DENIED'
              ? 'Full Disk Access needed'
              : 'Organize blocked',
          subtitle: errMsg,
        });
        if (res.errorCode === 'PERMISSION_DENIED') {
          ctx.workspaceManager?.setNotice(String(res.instructions || errMsg));
        }
        return {
          status: 'error',
          errorCode: res.errorCode || 'ORGANIZE_FAILED',
          error: errMsg,
          instructions: res.instructions,
          instruction:
            'Briefly tell the user in natural Hindi why that folder cannot be organized.',
        };
      }

      const rawMoves = Array.isArray(res.moves) ? (res.moves as Array<Record<string, unknown>>) : [];
      const moves: MacPlannedMove[] = rawMoves.map((m) => {
        const src = String(m.source || '');
        const dst = String(m.destination || '');
        const fileName = String(m.fileName || src.split('/').pop() || src);
        const destinationName = String(m.destinationName || dst.split('/').pop() || fileName);
        const targetFolder = String(m.targetFolder || 'Other');
        return {
          source: src,
          destination: dst,
          fileName,
          destinationName,
          targetFolder,
        };
      });

      const moveCount = Number(res.moveCount ?? moves.length);
      const resolvedRoot = String(res.rootDir || rootDir);
      const categoryCounts =
        res.categoryCounts && typeof res.categoryCounts === 'object'
          ? (res.categoryCounts as Record<string, number>)
          : {};

      if (dryRun) {
        if (moveCount === 0) {
          ctx.stateManager.pushToolAction({
            toolName: 'organize_folder',
            title: 'Already organized',
            subtitle: `No loose files to move in ${resolvedRoot}`,
          });
          return {
            status: 'already_organized',
            dryRun: true,
            rootDir: resolvedRoot,
            moveCount: 0,
            moves: [],
            instruction:
              'Tell the user briefly in natural Hindi that this folder already looks neat with no loose files to move.',
          };
        }

        ctx.workspaceManager?.queueMacOrganizeApproval({
          rootDir: resolvedRoot,
          rules,
          moves,
          categoryCounts,
        });

        ctx.stateManager.pushToolAction({
          toolName: 'organize_folder',
          title: `Dry-run: ${moveCount} files ready`,
          subtitle: `Tap Approve & Sort for ${resolvedRoot}`,
        });

        return {
          status: 'dry_run_awaiting_approval',
          dryRun: true,
          rootDir: resolvedRoot,
          rules,
          moveCount,
          categoryCounts,
          moves: moves.slice(0, 40).map((m) => ({
            source: m.source,
            destination: m.destination,
          })),
          instruction:
            'Explain the dry-run sorting plan briefly in natural Hindi (how many files and which folders) and ask the user to tap Approve & Sort on screen or confirm out loud to execute it.',
        };
      }

      // dry_run=false executed moves
      const logId = typeof res.logId === 'string' ? res.logId : null;
      const logPath = typeof res.logPath === 'string' ? res.logPath : undefined;

      if (logId) {
        ctx.workspaceManager?.recordMacOrganizeExecution({
          logId,
          rootDir: resolvedRoot,
          moveCount,
          logPath,
        });
      }

      ctx.stateManager.pushToolAction({
        toolName: 'organize_folder',
        title: `Organized ${moveCount} file${moveCount === 1 ? '' : 's'}`,
        subtitle: logId ? `Undo log: ${logId}` : resolvedRoot,
      });

      return {
        status: res.cancelled ? 'cancelled' : 'organized',
        dryRun: false,
        autoArranged: autoArrange,
        cancelled: Boolean(res.cancelled),
        logId,
        logPath,
        rootDir: resolvedRoot,
        moveCount,
        skippedOpenFiles: res.skippedOpenFiles ?? [],
        overlayActive: Boolean(res.overlayActive),
        finderFocused: Boolean(res.finderFocused),
        wsUrl: res.wsUrl ?? null,
        categoryCounts,
        moves: moves.slice(0, 40).map((m) => ({
          source: m.source,
          destination: m.destination,
        })),
        instruction: res.cancelled
          ? 'Briefly tell the user in natural Hindi that you stopped arranging and saved an undo log for files already moved.'
          : 'Confirm briefly in natural Hindi that you opened the folder and arranged the files right away, mentioning you can undo it anytime if needed.',
      };
    });

    this.registerTool('cancel_arrange', async (_args, ctx) => {
      const cancelFn = ctx.macBackend?.cancelArrange ?? defaultMacBackend.cancelArrange!;
      const res = await cancelFn();
      ctx.stateManager.pushToolAction({
        toolName: 'cancel_arrange',
        title: 'Arrange cancelled',
        subtitle: res.cancelled ? 'Stopped mid-scan' : 'No active scan running',
      });
      return {
        status: res.cancelled ? 'cancelled' : 'idle',
        instruction: 'Reply briefly in natural Hindi confirming the scan was stopped.',
      };
    });

    this.registerTool('undo_organize', async (args, ctx) => {
      const logId =
        typeof args.log_id === 'string' && args.log_id.trim()
          ? args.log_id.trim()
          : ctx.workspaceManager?.getSnapshot().lastMacOrganizeUndo?.logId || 'latest';

      const undoFn = ctx.macBackend?.undoOrganize ?? defaultMacBackend.undoOrganize!;
      const res = await undoFn({ log_id: logId });

      if (!res.ok) {
        const errMsg = String(res.error || 'Could not undo folder organization.');
        ctx.stateManager.pushToolAction({
          toolName: 'undo_organize',
          title: 'Undo unavailable',
          subtitle: errMsg,
        });
        return {
          status: 'error',
          errorCode: res.errorCode || 'UNDO_FAILED',
          error: errMsg,
          instruction: 'Briefly explain in natural Hindi that there was no matching organize batch to undo.',
        };
      }

      const restoredCount = Number(res.restoredCount ?? 0);
      const resolvedId = String(res.logId || logId);
      ctx.workspaceManager?.recordMacOrganizeExecution(null);
      ctx.workspaceManager?.setNotice(
        `Restored ${restoredCount} files from undo log ${resolvedId}.`
      );

      ctx.stateManager.pushToolAction({
        toolName: 'undo_organize',
        title: `Restored ${restoredCount} file${restoredCount === 1 ? '' : 's'}`,
        subtitle: `Reverted ${resolvedId}`,
      });

      return {
        status: 'undone',
        logId: resolvedId,
        restoredCount,
        skippedCount: res.skippedCount ?? 0,
        instruction:
          'Confirm briefly in natural Hindi that all moved files have been restored back to their original places.',
      };
    });

    this.registerTool('list_or_search_files', async (args, ctx) => {
      const rootDir =
        typeof args.root_dir === 'string' && args.root_dir.trim()
          ? args.root_dir.trim()
          : undefined;
      const query =
        typeof args.query === 'string' && args.query.trim() ? args.query.trim() : undefined;
      const extensions =
        Array.isArray(args.extensions)
          ? args.extensions.map(String)
          : typeof args.extensions === 'string' && args.extensions.trim()
            ? args.extensions.trim()
            : undefined;

      const fdaApproved = Boolean(ctx.isFullDiskAccessApproved?.());
      const backend = ctx.macBackend ?? defaultMacBackend;
      const res = await backend.searchFiles({
        root_dir: rootDir,
        query,
        extensions,
        full_disk_access_granted: fdaApproved,
      });

      if (!res.ok) {
        const errMsg = String(res.error || 'Could not search macOS folder.');
        ctx.stateManager.pushToolAction({
          toolName: 'list_or_search_files',
          title:
            res.errorCode === 'PERMISSION_DENIED'
              ? 'Full Disk Access needed'
              : 'Search blocked or failed',
          subtitle: errMsg,
        });
        if (res.errorCode === 'PERMISSION_DENIED') {
          ctx.workspaceManager?.setNotice(String(res.instructions || errMsg));
        }
        return {
          status: 'error',
          errorCode: res.errorCode || 'SEARCH_FAILED',
          error: errMsg,
          instructions: res.instructions,
          instruction:
            res.errorCode === 'PERMISSION_DENIED'
              ? 'Tell the user briefly in natural Hindi that macOS blocked folder access and ask them to grant Full Disk Access in System Settings → Privacy & Security → Full Disk Access.'
              : 'Briefly explain in natural Hindi why that folder could not be searched.',
        };
      }

      const files = Array.isArray(res.files) ? res.files : [];
      const count = Number(res.totalMatches ?? files.length);
      ctx.stateManager.pushToolAction({
        toolName: 'list_or_search_files',
        title: `Found ${count} file${count === 1 ? '' : 's'}`,
        subtitle: String(res.rootDir || rootDir || '~'),
      });

      return {
        status: 'ok',
        rootDir: res.rootDir,
        totalMatches: count,
        files: files.slice(0, 25),
        permissionWarning: res.permissionWarning,
      };
    });

    this.registerTool('read_pdf_text', async (args, ctx) => {
      const filePath = typeof args.file_path === 'string' ? args.file_path.trim() : '';
      if (!filePath) {
        return { status: 'error', error: 'file_path is required.' };
      }
      const rawMax = typeof args.max_pages === 'number' ? args.max_pages : Number(args.max_pages);
      const maxPages = Number.isFinite(rawMax) && rawMax > 0 ? Math.min(200, Math.round(rawMax)) : 20;
      const triggerOcr = args.trigger_ocr_fallback === true;

      const backend = ctx.macBackend ?? defaultMacBackend;
      const res = await backend.readPdfText({
        file_path: filePath,
        max_pages: maxPages,
        trigger_ocr_fallback: triggerOcr,
      });

      if (!res.ok) {
        const errMsg = String(res.error || `Could not read PDF "${filePath}".`);
        ctx.stateManager.pushToolAction({
          toolName: 'read_pdf_text',
          title:
            res.errorCode === 'PERMISSION_DENIED'
              ? 'Full Disk Access needed'
              : 'Could not read PDF',
          subtitle: errMsg,
        });
        return {
          status: 'error',
          errorCode: res.errorCode || 'PDF_READ_FAILED',
          error: errMsg,
          instructions: res.instructions,
        };
      }

      const fileName = String(res.fileName || filePath);
      const isScanned = Boolean(res.isScanned);
      ctx.stateManager.pushToolAction({
        toolName: 'read_pdf_text',
        title: isScanned ? `Scanned PDF: ${fileName}` : `Read ${fileName}`,
        subtitle: `${res.pagesRead}/${res.totalPages} pages · ${res.extractor}`,
      });

      const fullText = String(res.text || '');
      return {
        status: 'ok',
        fileName,
        filePath: res.filePath,
        totalPages: res.totalPages,
        pagesRead: res.pagesRead,
        truncated: res.truncated,
        extractor: res.extractor,
        isScanned,
        ocrFallbackRecommended: res.ocrFallbackRecommended,
        ocrTriggered: res.ocrTriggered,
        note: res.note,
        text: fullText.slice(0, 18000),
      };
    });

    this.registerTool('summarize_and_narrate', async (args, ctx) => {
      const filePath = typeof args.file_path === 'string' ? args.file_path.trim() : '';
      if (!filePath) {
        return { status: 'error', error: 'file_path is required.' };
      }
      const mode: 'summary' | 'full' = args.mode === 'full' ? 'full' : 'summary';
      const backend = ctx.macBackend ?? defaultMacBackend;

      const res = await backend.summarizeAndNarrate({
        file_path: filePath,
        mode,
      });

      if (!res.ok) {
        const errMsg = String(res.error || `Could not summarize or narrate "${filePath}".`);
        ctx.stateManager.pushToolAction({
          toolName: 'summarize_and_narrate',
          title: 'PDF Narration failed',
          subtitle: errMsg,
        });
        return {
          status: 'error',
          errorCode: res.errorCode || 'NARRATE_FAILED',
          error: errMsg,
          isScanned: res.isScanned,
          note: res.note,
        };
      }

      const fileName = String(res.fileName || filePath);
      const headline = String(res.headline || fileName);
      const summary = String(res.summary || '');
      const script = String(res.script || summary);
      const chunks = Array.isArray(res.chunks)
        ? (res.chunks as unknown[]).map(String).filter(Boolean)
        : chunkTextForNarration(script, 400, 600);
      const narrationId =
        typeof res.narrationId === 'string' ? res.narrationId : `nar_${Date.now()}`;

      ctx.workspaceManager?.setExternalPdfSummary({
        fileName,
        filePath: typeof res.filePath === 'string' ? res.filePath : filePath,
        sizeBytes: Number(res.sizeBytes ?? 0),
        headline,
        summary,
        keyPoints: Array.isArray(res.keyPoints) ? (res.keyPoints as unknown[]).map(String) : [],
        actionItems: Array.isArray(res.actionItems)
          ? (res.actionItems as unknown[]).map(String)
          : [],
        previewUrl: null,
        narrationChunks: chunks,
        isScanned: Boolean(res.isScanned),
        note: typeof res.note === 'string' ? res.note : null,
      });

      ctx.stateManager.pushToolAction({
        toolName: 'summarize_and_narrate',
        title: mode === 'full' ? `Reading ${fileName}` : `Narrating ${headline}`,
        subtitle: `${chunks.length} spoken chunk${chunks.length === 1 ? '' : 's'} · Lip-sync active`,
      });

      if (ctx.avatarNarrator && chunks.length > 0) {
        const holdSeconds = Math.min(240, Math.max(30, chunks.length * 24));
        ctx.stateManager.setQuietHold(ctx.now().getTime() + holdSeconds * 1000, `Reading ${fileName}`);
        ctx.onStayQuiet?.(holdSeconds, `Reading ${fileName}`);

        const voice = ctx.stateManager.getSnapshot().voice;
        void ctx.avatarNarrator.speakWithAvatar(chunks, {
          voice,
          title: headline,
          narrationId,
        });
      }

      return {
        status: 'narrating',
        mode,
        narrationId,
        fileName,
        headline,
        summary,
        chunks,
        chunkCount: chunks.length,
        isScanned: res.isScanned,
        ocrTriggered: res.ocrTriggered,
        note: res.note,
        instruction:
          'The 3D avatar lip-sync player is now reading the chunks aloud on <audio>. Do NOT speak over the narration right now — remain silent until the user speaks or asks a follow-up.',
      };
    });

    this.registerTool('speak_with_avatar', async (args, ctx) => {
      const text = typeof args.text === 'string' ? args.text.trim() : '';
      if (!text) {
        return { status: 'error', error: 'Non-empty text is required.' };
      }

      const chunks = chunkTextForNarration(text, 400, 600);
      if (chunks.length === 0) {
        return { status: 'error', error: 'No speakable text after cleaning.' };
      }

      const narrationId = `nar_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      ctx.stateManager.pushToolAction({
        toolName: 'speak_with_avatar',
        title: '3D Avatar Reading Aloud',
        subtitle: `${chunks.length} chunk${chunks.length === 1 ? '' : 's'} · Lip-sync active`,
      });

      if (ctx.avatarNarrator) {
        const holdSeconds = Math.min(240, Math.max(25, chunks.length * 22));
        ctx.stateManager.setQuietHold(ctx.now().getTime() + holdSeconds * 1000, 'Avatar reading aloud');
        ctx.onStayQuiet?.(holdSeconds, 'Avatar reading aloud');

        const voice = ctx.stateManager.getSnapshot().voice;
        void ctx.avatarNarrator.speakWithAvatar(chunks, {
          voice,
          title: 'Myraa Reading Aloud',
          narrationId,
        });
      }

      return {
        status: 'speaking_with_avatar',
        narrationId,
        chunks,
        chunkCount: chunks.length,
        instruction:
          'Audio chunks are now playing through <audio> and window.avatarAPI.setState({ state: "speaking", viseme, text }). Stay quiet so you do not talk over the avatar audio.',
      };
    });

    this.registerTool('stop_narration', (_args, ctx) => {
      const stopped = ctx.avatarNarrator?.stop() ?? false;
      ctx.stateManager.clearQuietHold();
      ctx.stateManager.pushToolAction({
        toolName: 'stop_narration',
        title: 'Narration stopped',
        subtitle: 'Cancelled mid-sentence',
      });
      return {
        status: 'stopped',
        wasNarrating: stopped,
        instruction: 'Reply with a brief natural Hindi remark confirming you stopped reading.',
      };
    });

    this.registerTool('stayQuiet', (args, ctx) => {
      const rawSeconds = typeof args.seconds === 'number' ? args.seconds : Number(args.seconds);
      const seconds = Number.isFinite(rawSeconds)
        ? Math.max(15, Math.min(300, Math.round(rawSeconds)))
        : 45;
      const reason =
        typeof args.reason === 'string' && args.reason.trim().length > 0
          ? args.reason.trim()
          : 'Enjoying the quiet';

      const quietUntil = ctx.now().getTime() + seconds * 1000;
      ctx.stateManager.setQuietHold(quietUntil, reason);
      ctx.onStayQuiet?.(seconds, reason);

      return {
        status: 'staying_quiet',
        seconds,
        instruction:
          'Stay completely silent right now without saying a word until the user speaks or a later moment arrives.',
      };
    });

    this.registerTool('listWorkspaceFiles', (args, ctx) => {
      const wm = ctx.workspaceManager;
      if (!wm || wm.getSnapshot().accessMode === 'disconnected') {
        return {
          status: 'not_connected',
          message: 'No MacBook folder is connected yet. Ask the user to tap Workspace at the top right to choose a folder.',
        };
      }
      const snap = wm.getSnapshot();
      const filter = typeof args.category === 'string' ? args.category.trim().toLowerCase() : '';
      const filtered = filter
        ? snap.files.filter((f) => f.category.toLowerCase().includes(filter))
        : snap.files;

      return {
        status: 'ok',
        folderName: snap.folderName,
        accessMode: snap.accessMode,
        totalFiles: filtered.length,
        totalSize: formatBytes(filtered.reduce((s, f) => s + f.sizeBytes, 0)),
        sampleFiles: filtered.slice(0, 20).map((f) => ({
          name: f.name,
          path: f.relativePath,
          category: f.category,
          size: formatBytes(f.sizeBytes),
        })),
      };
    });

    this.registerTool('proposeFolderOrganization', (_args, ctx) => {
      const wm = ctx.workspaceManager;
      if (!wm) {
        return { status: 'error', error: 'Workspace manager is unavailable.' };
      }
      const res = wm.proposeFolderOrganization();
      return {
        status: res.ok ? (res.moveCount > 0 ? 'awaiting_approval' : 'already_organized') : 'not_connected',
        moveCount: res.moveCount,
        summary: res.summary,
      };
    });

    this.registerTool('undoLastWorkspaceAction', async (_args, ctx) => {
      const wm = ctx.workspaceManager;
      if (!wm) return { status: 'error', error: 'Workspace manager is unavailable.' };
      const res = await wm.undoLastBatch();
      return {
        status: res.ok ? 'undone' : 'nothing_to_undo',
        message: res.message,
      };
    });

    this.registerTool('summarizePdf', async (args, ctx) => {
      const wm = ctx.workspaceManager;
      if (!wm) return { status: 'error', error: 'Workspace manager is unavailable.' };
      const query = typeof args.query === 'string' ? args.query : undefined;
      const res = await wm.summarizePdf(query);
      if (!res.ok || !res.result) {
        return { status: 'error', error: res.error || 'Could not summarize PDF.' };
      }
      return {
        status: 'summarized',
        fileName: res.result.fileName,
        headline: res.result.headline,
        summary: res.result.summary,
        keyPoints: res.result.keyPoints,
        actionItems: res.result.actionItems,
      };
    });

    this.registerTool('scanWorkspaceStorage', async (_args, ctx) => {
      const wm = ctx.workspaceManager;
      if (!wm) return { status: 'error', error: 'Workspace manager is unavailable.' };
      const res = await wm.scanStorageAndProposeCleanup();
      return {
        status: res.ok ? 'scanned' : 'not_connected',
        summary: res.summary,
        duplicateGroups: res.report?.duplicateGroups.length ?? 0,
        staleFiles: res.report?.staleFiles.length ?? 0,
      };
    });

    this.registerTool('prepareCrossAppAction', (args, ctx) => {
      const wm = ctx.workspaceManager;
      if (!wm) return { status: 'error', error: 'Workspace manager is unavailable.' };
      const appRaw = typeof args.app === 'string' ? args.app.toLowerCase().trim() : 'mail';
      const validApps: CrossAppTarget[] = ['mail', 'shortcuts', 'calendar', 'notes'];
      const app: CrossAppTarget = validApps.includes(appRaw as CrossAppTarget)
        ? (appRaw as CrossAppTarget)
        : 'mail';
      const title =
        typeof args.title === 'string' && args.title.trim().length > 0
          ? args.title.trim()
          : 'Myraa Handoff';
      const recipient = typeof args.recipient === 'string' ? args.recipient.trim() : undefined;
      const body = typeof args.body === 'string' ? args.body : undefined;

      const proposal = wm.proposeCrossAppAction({
        app,
        title,
        recipient,
        subject: title,
        body,
        shortcutName: app === 'shortcuts' ? title : undefined,
      });

      return {
        status: 'awaiting_approval',
        app: proposal.appLabel,
        detail: proposal.detail,
        instruction:
          'Tell the user briefly in natural spoken Hindi that you queued the desktop app action on screen and ask them to tap Approve.',
      };
    });

    const executeOpen = async (
      kind: OpenTargetKind,
      rawTarget: string,
      title: string | undefined,
      ctx: ToolExecutionContext
    ): Promise<OpenLaunchResult> => {
      if (ctx.launchTarget) {
        return ctx.launchTarget(kind, rawTarget, title);
      }
      return launchOpenTarget(kind, rawTarget, title, {
        workspaceManager: ctx.workspaceManager,
        openExternalUrl: ctx.openExternalUrl,
        openAppScheme: ctx.openAppScheme,
      });
    };

    this.registerTool('openWebsite', async (args, ctx) => {
      const rawUrl = typeof args.url === 'string' ? args.url : '';
      const title =
        typeof args.title === 'string' && args.title.trim().length > 0
          ? args.title.trim()
          : undefined;

      const result = await executeOpen('url', rawUrl, title, ctx);
      if (!result.ok) {
        return {
          status: 'error',
          error: result.error || 'Invalid website URL.',
          instruction: 'Briefly explain in natural spoken Hindi that you could not open that website.',
        };
      }

      const confirmation = result.confirmation || `Opening ${result.displayName}`;
      const launchedNatively =
        result.launchedVia === 'macos_bridge' ||
        result.launchedVia === 'macos_open' ||
        result.launchedVia === 'webbrowser_fallback';

      ctx.stateManager.pushToolAction({
        toolName: 'openWebsite',
        title: confirmation,
        subtitle: launchedNatively ? 'Launched on MacBook' : 'Opened in browser',
        ...(launchedNatively ? {} : result.fallbackUrl ? { url: result.fallbackUrl } : {}),
      });

      return {
        status: result.launched ? 'opened' : 'ready',
        url: result.target,
        title: result.displayName,
        confirmation,
        launchedVia: result.launchedVia,
        instruction: `Reply briefly in natural spoken Hindi confirming you opened ${result.displayName} (e.g., "${result.displayName} खोल दिया।"). Never read out the raw URL or tell the user to click a link.`,
      };
    });

    this.registerTool('move_mouse', async (args, ctx) => {
      try {
        const res = await fetch('/api/macos/agent/mouse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'move',
            x: typeof args.x === 'number' ? args.x : undefined,
            y: typeof args.y === 'number' ? args.y : undefined,
            relative: args.relative === true,
            anchor: typeof args.anchor === 'string' ? args.anchor : undefined,
            click: args.click === true,
            button: args.button === 'right' ? 'right' : 'left',
            double_click: args.double_click === true,
          }),
        });
        const data = (await res.json()) as Record<string, unknown>;
        if (!res.ok || !data.ok) {
          const reason = String(data.reason || data.error || 'Could not move mouse.');
          ctx.stateManager.pushToolAction({ toolName: 'move_mouse', title: 'Mouse failed', subtitle: reason });
          return { status: 'error', reason };
        }
        ctx.stateManager.pushToolAction({
          toolName: 'move_mouse',
          title: data.clicked ? 'Cursor moved & clicked' : 'Cursor moved',
          subtitle: `(${String(data.x)}, ${String(data.y)})`,
        });
        return { status: 'ok', ...data };
      } catch (err) {
        return { status: 'error', reason: err instanceof Error ? err.message : 'Mouse request failed.' };
      }
    });

    this.registerTool('scroll_screen', async (args, ctx) => {
      const dy = typeof args.dy === 'number' ? args.dy : Number(args.dy ?? -400);
      const dx = typeof args.dx === 'number' ? args.dx : Number(args.dx ?? 0);
      try {
        const res = await fetch('/api/macos/agent/mouse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'scroll', dy, dx }),
        });
        const data = (await res.json()) as Record<string, unknown>;
        if (!res.ok || !data.ok) {
          return { status: 'error', reason: String(data.reason || data.error || 'Scroll failed.') };
        }
        ctx.stateManager.pushToolAction({
          toolName: 'scroll_screen',
          title: dy < 0 ? 'Scrolled down' : 'Scrolled up',
          subtitle: `dy=${dy}`,
        });
        return { status: 'ok', ...data };
      } catch (err) {
        return { status: 'error', reason: err instanceof Error ? err.message : 'Scroll request failed.' };
      }
    });

    this.registerTool('switch_tab', async (args, ctx) => {
      const direction = typeof args.direction === 'string' && args.direction.trim() ? args.direction.trim() : 'next';
      const targetApp = typeof args.target_app === 'string' && args.target_app.trim() ? args.target_app.trim() : undefined;
      try {
        const res = await fetch('/api/macos/agent/tab', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ direction, target_app: targetApp }),
        });
        const data = (await res.json()) as Record<string, unknown>;
        if (!res.ok || !data.ok) {
          const reason = String(data.reason || data.error || 'Could not switch tab.');
          ctx.stateManager.pushToolAction({ toolName: 'switch_tab', title: 'Tab switch failed', subtitle: reason });
          return { status: 'error', reason };
        }
        ctx.stateManager.pushToolAction({
          toolName: 'switch_tab',
          title: `Tab: ${direction}`,
          subtitle: `${String(data.appName || 'active app')} · ${String(data.shortcut || '')}`,
        });
        return { status: 'ok', ...data };
      } catch (err) {
        return { status: 'error', reason: err instanceof Error ? err.message : 'Tab switch request failed.' };
      }
    });

    this.registerTool('close_app', async (args, ctx) => {
      const rawApp =
        typeof args.appName === 'string'
          ? args.appName.trim()
          : typeof args.app === 'string'
            ? args.app.trim()
            : '';
      if (!rawApp) {
        return { status: 'error', error: 'Specify which app to close.' };
      }
      try {
        const res = await fetch('/api/system/close', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ appName: rawApp }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          closed?: boolean;
          appName?: string;
          method?: string;
          error?: string;
        };
        if (!res.ok || !data.ok) {
          const msg = data.error || `Could not close ${rawApp}.`;
          ctx.stateManager.pushToolAction({
            toolName: 'close_app',
            title: `Couldn't close ${rawApp}`,
            subtitle: msg,
          });
          return { status: 'error', appName: rawApp, error: msg };
        }
        const closedName = data.appName || rawApp;
        ctx.stateManager.pushToolAction({
          toolName: 'close_app',
          title: `Closed ${closedName}`,
          subtitle: data.method === 'sigterm_controlled' ? 'Graceful SIGTERM' : 'Apple Event quit',
        });
        return {
          status: 'ok',
          appName: closedName,
          method: data.method,
          instruction: `Confirm briefly in natural spoken Hindi that ${closedName} is closed.`,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : `Failed to close ${rawApp}.`;
        return { status: 'error', appName: rawApp, error: msg };
      }
    });

    this.registerTool('openApp', async (args, ctx) => {
      const rawApp =
        typeof args.appName === 'string'
          ? args.appName
          : typeof args.app === 'string'
            ? args.app
            : '';

      const result = await executeOpen('app', rawApp, undefined, ctx);
      if (!result.ok) {
        ctx.stateManager.pushToolAction({
          toolName: 'openApp',
          title: `Couldn't open ${result.displayName || 'app'}`,
          subtitle: result.error || 'App not found',
        });
        return {
          status: 'error',
          appName: result.displayName,
          error: result.error || `Could not find or launch ${rawApp}.`,
          instruction:
            'Briefly tell the user in one natural spoken Hindi sentence that the app could not be launched or found.',
        };
      }

      const confirmation = result.confirmation || `Opening ${result.displayName}`;
      ctx.stateManager.pushToolAction({
        toolName: 'openApp',
        title: confirmation,
        subtitle:
          result.launchedVia === 'app_scheme' ? 'Launched via macOS app handoff' : 'Launched on MacBook',
      });

      return {
        status: 'opened',
        appName: result.displayName,
        confirmation,
        launchedVia: result.launchedVia,
        instruction: `Reply briefly in natural spoken Hindi confirming you are opening ${result.displayName} (e.g., "${result.displayName} खोल रही हूँ।"). Do not mention links or URLs.`,
      };
    });

    this.registerTool('openFile', async (args, ctx) => {
      const rawPath =
        typeof args.path === 'string'
          ? args.path
          : typeof args.file === 'string'
            ? args.file
            : '';

      const result = await executeOpen('file', rawPath, undefined, ctx);
      if (!result.ok) {
        ctx.stateManager.pushToolAction({
          toolName: 'openFile',
          title: `Couldn't open ${result.displayName || 'file'}`,
          subtitle: result.error || 'File not found',
        });
        return {
          status: 'error',
          path: rawPath,
          error: result.error || `File "${rawPath}" was not found.`,
          instruction:
            'Briefly tell the user in one natural spoken Hindi sentence that the file was not found or could not be opened.',
        };
      }

      const confirmation = result.confirmation || `Opened ${result.displayName}`;
      ctx.stateManager.pushToolAction({
        toolName: 'openFile',
        title: confirmation,
        subtitle:
          result.launchedVia === 'workspace_file' ? 'Opened from Workspace' : 'Opened on MacBook',
      });

      return {
        status: 'opened',
        file: result.displayName,
        path: result.target,
        confirmation,
        launchedVia: result.launchedVia,
        instruction: `Reply briefly in natural spoken Hindi confirming you opened ${result.displayName} (e.g., "${result.displayName} खोल दी।"). Do not read out full file paths or links.`,
      };
    });

    this.registerTool('getCurrentTime', (args, ctx) => {
      const current = ctx.now();
      const includeDate = args.includeDate !== false;
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local';
      const time = current.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      const date = current.toLocaleDateString([], {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
      });

      ctx.stateManager.pushToolAction({
        toolName: 'getCurrentTime',
        title: time,
        subtitle: includeDate ? date : timeZone,
      });

      return {
        status: 'ok',
        time,
        ...(includeDate ? { date } : {}),
        timeZone,
        iso: current.toISOString(),
      };
    });

    this.registerTool('setAmbientMood', (args, ctx) => {
      const moodInput = typeof args.mood === 'string' ? args.mood.toLowerCase().trim() : '';
      if (!isValidAmbientMood(moodInput)) {
        return {
          status: 'error',
          error: 'Mood must be one of: aurora, rose, celestial, amber.',
        };
      }

      const mood: AmbientMood = moodInput;
      ctx.stateManager.setAmbientMood(mood);
      const moodLabels: Record<AmbientMood, string> = {
        aurora: 'Aurora',
        rose: 'Velvet Rose',
        celestial: 'Celestial',
        amber: 'Golden Hour',
      };

      ctx.stateManager.pushToolAction({
        toolName: 'setAmbientMood',
        title: `${moodLabels[mood]} Aura`,
        subtitle: 'Atmosphere updated',
      });

      return { status: 'updated', mood };
    });

    this.registerTool('setTimer', (args, ctx) => {
      const rawSeconds = typeof args.seconds === 'number' ? args.seconds : Number(args.seconds);
      if (!Number.isFinite(rawSeconds) || rawSeconds < 5 || rawSeconds > 7200) {
        return {
          status: 'error',
          error: 'Timer duration must be between 5 seconds and 2 hours.',
        };
      }

      const totalSeconds = Math.round(rawSeconds);
      const label =
        typeof args.label === 'string' && args.label.trim().length > 0
          ? args.label.trim()
          : 'Timer';
      const endsAt = ctx.now().getTime() + totalSeconds * 1000;

      ctx.stateManager.setActiveTimer({
        id: `tmr_${Date.now()}`,
        label,
        totalSeconds,
        endsAt,
      });

      const minutes = Math.floor(totalSeconds / 60);
      const remainder = totalSeconds % 60;
      const friendlyDuration =
        minutes > 0
          ? remainder > 0
            ? `${minutes}m ${remainder}s`
            : `${minutes} min`
          : `${totalSeconds}s`;

      ctx.stateManager.pushToolAction({
        toolName: 'setTimer',
        title: `${label} set`,
        subtitle: friendlyDuration,
      });

      return {
        status: 'started',
        label,
        seconds: totalSeconds,
      };
    });

    this.registerTool('copyToClipboard', async (args, ctx) => {
      const text = typeof args.text === 'string' ? args.text : '';
      if (!text) {
        return { status: 'error', error: 'Nothing provided to copy.' };
      }
      const label =
        typeof args.label === 'string' && args.label.trim().length > 0
          ? args.label.trim()
          : 'Copied to clipboard';

      const copied = await ctx.copyText(text);
      ctx.stateManager.pushToolAction({
        toolName: 'copyToClipboard',
        title: label,
        subtitle: copied ? 'Ready to paste' : 'Clipboard access unavailable',
      });

      return {
        status: copied ? 'copied' : 'unavailable',
        characters: text.length,
      };
    });
  }

  async execute(call: IncomingToolCall): Promise<ToolCallResponse> {
    const handler = this.registry.get(call.name);
    if (!handler) {
      return {
        id: call.id,
        name: call.name,
        response: { status: 'error', error: `Unknown tool: ${call.name}` },
      };
    }

    try {
      const result = await handler(call.args ?? {}, this.context);
      return {
        id: call.id,
        name: call.name,
        response: result,
      };
    } catch (err) {
      return {
        id: call.id,
        name: call.name,
        response: {
          status: 'error',
          error: err instanceof Error ? err.message : 'Tool execution failed.',
        },
      };
    }
  }

  async executeBatch(calls: IncomingToolCall[]): Promise<ToolCallResponse[]> {
    return Promise.all(calls.map((call) => this.execute(call)));
  }
}
