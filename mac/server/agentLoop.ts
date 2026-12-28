import { execFile } from 'child_process';
import { promisify } from 'util';
import type { GoogleGenAI } from '@google/genai';
import { DEFAULT_GROQ_MODEL, DEFAULT_GROQ_VISION_MODEL, groqChat } from './groqClient.ts';

const execFileAsync = promisify(execFile);

export const MAX_AGENT_STEPS = 6;

export type AgentToolName =
  | 'open_target'
  | 'focus_app'
  | 'hotkey'
  | 'type_text'
  | 'click_element'
  | 'menu_action'
  | 'read_pdf'
  | 'finish'
  | 'ask_user';

export type DestructiveCategory = 'delete' | 'send' | 'submit' | 'trade_payment';

export interface SafetyClassification {
  tier: 'auto' | 'confirm';
  category: DestructiveCategory | null;
  reason: string | null;
}

export interface AgentFallback {
  kind: 'shortcut' | 'ask_user';
  keys?: string[];
  suggestion: string;
}

export interface UiSnapshot {
  ok: boolean;
  appName?: string;
  bundleId?: string;
  windowTitle?: string;
  windowCount?: number;
  elements?: Array<{ role: string; name: string }>;
  screenshotBase64?: string;
  hasScreenshot?: boolean;
  errorCode?: string;
  reason?: string;
  fallback?: AgentFallback;
}

export interface AgentPlannedAction {
  tool: AgentToolName;
  params: Record<string, unknown>;
  thought?: string;
}

export interface AgentStepRecord {
  step: number;
  tool: AgentToolName;
  params: Record<string, unknown>;
  thought?: string;
  safetyTier: 'auto' | 'confirm';
  ok: boolean;
  beforeApp?: string;
  beforeWindow?: string;
  afterApp?: string;
  afterWindow?: string;
  stateChanged: boolean;
  result?: Record<string, unknown>;
  reason?: string;
  fallback?: AgentFallback;
}

export interface AgentResumeState {
  goal: string;
  targetApp?: string;
  nextStepNumber: number;
  pendingAction: AgentPlannedAction;
  safety: SafetyClassification;
  steps: AgentStepRecord[];
}

export interface AgentRunResult {
  ok: boolean;
  status: 'completed' | 'awaiting_confirmation' | 'needs_user' | 'failed' | 'max_steps_reached';
  goal: string;
  summary: string;
  stepCount: number;
  maxSteps: number;
  targetApp?: string;
  steps: AgentStepRecord[];
  pendingAction?: {
    tool: AgentToolName;
    params: Record<string, unknown>;
    category: DestructiveCategory | null;
    reason: string;
  };
  resumeState?: AgentResumeState;
  reason?: string;
  fallback?: AgentFallback;
}

export interface AgentRuntimeDeps {
  openTarget: (kind: 'app' | 'url' | 'file', target: string) => Promise<Record<string, unknown>>;
  inspectUi: (targetApp?: string, includeScreenshot?: boolean) => Promise<UiSnapshot>;
  waitForFocus: (target: string, timeoutMs?: number) => Promise<Record<string, unknown>>;
  runUiAction: (
    tool: Exclude<AgentToolName, 'open_target' | 'read_pdf' | 'finish' | 'ask_user'>,
    params: Record<string, unknown>
  ) => Promise<Record<string, unknown>>;
  readPdf: (filePath: string, maxPages?: number) => Promise<Record<string, unknown>>;
  planNextStep: (ctx: {
    goal: string;
    step: number;
    maxSteps: number;
    targetApp?: string;
    uiState: UiSnapshot;
    history: AgentStepRecord[];
  }) => Promise<AgentPlannedAction>;
  onEvent?: (evt: Record<string, unknown>) => void;
}

const DESTRUCTIVE_PATTERNS: Array<[DestructiveCategory, RegExp]> = [
  [
    'delete',
    /\b(delete|remove|trash|erase|purge|clear\s+all|empty\s+trash|uninstall|permanently|wipe|rm\s+-rf|destroy|format)\b/i,
  ],
  [
    'trade_payment',
    /\b(pay|payment|checkout|purchase|buy\s+now|place\s+order|confirm\s+order|order\s+now|trade|sell\s+now|transfer|wire|withdraw|deposit|upi|send\s+money|authorize|subscribe|upgrade\s+plan|charge|refund|billing|bank|card|broker|change\s+password|reset\s+password|delete\s+account|close\s+account|sign\s+out\s+all|revoke\s+token)\b/i,
  ],
  [
    'send',
    /\b(send|publish|post\s+now|broadcast|tweet|reply\s+all|forward|dispatch|email\s+send|deliver|share\s+publicly)\b/i,
  ],
  [
    'submit',
    /\b(submit|finalize|confirm\s+and\s+send|sign\s+and\s+send|apply\s+now|approve\s+payment|reset\s+all)\b/i,
  ],
];

/**
 * Safe Action Tiering:
 * - auto: read, navigation, focus, safe typing, non-destructive clicks/shortcuts
 * - confirm: delete, send, submit, trade/payment
 */
export function classifyActionSafety(
  tool: string,
  params: Record<string, unknown> = {}
): SafetyClassification {
  const name = tool.trim().toLowerCase();

  if (
    name === 'open_target' ||
    name === 'focus_app' ||
    name === 'read_pdf' ||
    name === 'inspect_ui' ||
    name === 'wait_for_focus' ||
    name === 'finish' ||
    name === 'ask_user'
  ) {
    return { tier: 'auto', category: null, reason: null };
  }

  if (name === 'hotkey') {
    const rawKeys = params.keys;
    const tokens = Array.isArray(rawKeys)
      ? rawKeys.map((k) => String(k).trim().toLowerCase())
      : typeof rawKeys === 'string'
        ? rawKeys.split(/[+\s]+/).map((k) => k.trim().toLowerCase())
        : [];
    const keySet = new Set(tokens);
    if (
      (keySet.has('cmd') || keySet.has('command')) &&
      (keySet.has('backspace') || keySet.has('delete') || keySet.has('forwarddelete'))
    ) {
      return {
        tier: 'confirm',
        category: 'delete',
        reason: `Shortcut ${tokens.join('+')} deletes items and requires confirmation.`,
      };
    }
    if (
      (keySet.has('cmd') || keySet.has('command')) &&
      (keySet.has('return') || keySet.has('enter'))
    ) {
      return {
        tier: 'confirm',
        category: 'send',
        reason: `Shortcut ${tokens.join('+')} may send or submit content and requires confirmation.`,
      };
    }
    return { tier: 'auto', category: null, reason: null };
  }

  if (name === 'type_text') {
    const contextHint = String(params.intent ?? params.context ?? '');
    if (params.press_enter === true || params.pressEnter === true) {
      for (const [category, regex] of DESTRUCTIVE_PATTERNS) {
        if (regex.test(contextHint)) {
          return {
            tier: 'confirm',
            category,
            reason: `Typing and pressing Enter for a ${category.replace('_', '/')} action requires confirmation.`,
          };
        }
      }
    }
    return { tier: 'auto', category: null, reason: null };
  }

  if (name === 'click_element' || name === 'menu_action') {
    const parts: string[] = [];
    for (const key of ['label', 'name', 'element', 'menu_path', 'menuPath', 'intent']) {
      const val = params[key];
      if (Array.isArray(val)) parts.push(...val.map(String));
      else if (val) parts.push(String(val));
    }
    const combined = parts.join(' ').trim();
    for (const [category, regex] of DESTRUCTIVE_PATTERNS) {
      if (regex.test(combined)) {
        return {
          tier: 'confirm',
          category,
          reason: `Action "${combined}" involves ${category.replace('_', '/')} and requires explicit confirmation.`,
        };
      }
    }
    return { tier: 'auto', category: null, reason: null };
  }

  return { tier: 'auto', category: null, reason: null };
}

function didUiStateChange(
  before: UiSnapshot,
  after: UiSnapshot,
  actionResult: Record<string, unknown>
): boolean {
  if (actionResult.stateChanged === true) return true;
  if (before.appName !== after.appName) return true;
  if (before.windowTitle !== after.windowTitle) return true;
  if (before.windowCount !== after.windowCount) return true;
  if ((before.elements?.length ?? 0) !== (after.elements?.length ?? 0)) return true;
  if (typeof actionResult.charCount === 'number' && actionResult.charCount > 0) return true;
  return false;
}

const VALID_PLANNER_TOOLS = new Set<AgentToolName>([
  'focus_app',
  'hotkey',
  'type_text',
  'click_element',
  'menu_action',
  'read_pdf',
  'finish',
  'ask_user',
]);

export function createGeminiAgentPlanner(
  ai: GoogleGenAI | null,
  profileContext?: string,
  getGroqConfig?: () => { apiKey: string; model: string; visionModel?: string } | null
) {
  return async (ctx: {
    goal: string;
    step: number;
    maxSteps: number;
    targetApp?: string;
    uiState: UiSnapshot;
    history: AgentStepRecord[];
  }): Promise<AgentPlannedAction> => {
    const compactHistory = ctx.history.map((h) => ({
      step: h.step,
      tool: h.tool,
      params: h.params,
      ok: h.ok,
      stateChanged: h.stateChanged,
      afterApp: h.afterApp,
      afterWindow: h.afterWindow,
      reason: h.reason,
      fallback: h.fallback,
    }));

    const elementsList = (ctx.uiState.elements ?? [])
      .slice(0, 24)
      .map((e) => `${e.role}: ${e.name}`)
      .join('\n');

    const promptText =
      `You are Myraa's human-like macOS execution loop (OBSERVE -> ACT -> VERIFY, step ${ctx.step} of ${ctx.maxSteps}).\n` +
      (profileContext ? `${profileContext}\n\n` : '') +
      `Goal: ${ctx.goal}\n` +
      `OBSERVE:\n` +
      `- Target app/focus hint: ${ctx.targetApp || 'none'}\n` +
      `- Active app: ${ctx.uiState.appName || 'unknown'} (${ctx.uiState.bundleId || ''})\n` +
      `- Active window title: ${ctx.uiState.windowTitle || '(untitled)'}\n` +
      `- Visible UI elements:\n${elementsList || '(none reported)'}\n\n` +
      `Previous steps:\n${JSON.stringify(compactHistory)}\n\n` +
      `Pick EXACTLY ONE next tool to progress toward the goal (respect the user's preferred browser/editor/music app/folders/shortcuts above):\n` +
      `- focus_app: { "target": "<app name or bundle id>" }\n` +
      `- hotkey: { "keys": ["cmd", "l"], "target_app": "<optional app>" }\n` +
      `- type_text: { "text": "...", "press_enter": true|false, "intent": "<context>" }\n` +
      `- click_element: { "label": "<button or control name>", "role": "<optional role>", "intent": "<context>" }\n` +
      `- menu_action: { "menu_path": ["File", "New Tab"], "intent": "<context>" }\n` +
      `- read_pdf: { "file_path": "...", "max_pages": 15 }\n` +
      `- finish: { "summary": "<concise spoken-friendly Hindi summary>" }\n` +
      `- ask_user: { "reason": "<what is unclear/missing>", "suggestion": "<how user can help>" }\n\n` +
      `Return strict JSON ONLY with shape: { "tool": "...", "params": { ... }, "thought": "<short reason>" }.`;

    let raw = '';
    const groqCfg = getGroqConfig?.() ?? null;
    if (groqCfg?.apiKey) {
      const useVision = Boolean(ctx.uiState.screenshotBase64);
      const groqRes = await groqChat({
        apiKey: groqCfg.apiKey,
        model: useVision
          ? groqCfg.visionModel || DEFAULT_GROQ_VISION_MODEL
          : groqCfg.model || DEFAULT_GROQ_MODEL,
        prompt: promptText,
        imageBase64: ctx.uiState.screenshotBase64 || undefined,
        imageMimeType: useVision ? 'image/jpeg' : undefined,
        jsonMode: true,
        temperature: 0.2,
        maxTokens: 1400,
        timeoutMs: useVision ? 20000 : 15000,
      });
      if (groqRes.ok && groqRes.text) {
        raw = groqRes.text;
      }
    }

    if (!raw) {
      if (!ai) {
        return {
          tool: 'ask_user',
          params: {
            reason: ctx.uiState.screenshotBase64
              ? 'Groq vision planning failed and no Gemini API key fallback is configured.'
              : 'Groq planner failed and no Gemini API key fallback is configured.',
            suggestion: 'Check your Groq API key/model in Settings → Keys or add a Gemini fallback key.',
          },
        };
      }
      const parts: Array<Record<string, unknown>> = [{ text: promptText }];
      if (ctx.uiState.screenshotBase64) {
        parts.push({
          inlineData: {
            mimeType: 'image/jpeg',
            data: ctx.uiState.screenshotBase64,
          },
        });
      }

      const res = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: [{ role: 'user', parts: parts as never }],
        config: { responseMimeType: 'application/json' },
      });

      raw = res.text?.trim() || '{}';
    }
    const parsed = JSON.parse(raw) as {
      tool?: string;
      params?: Record<string, unknown>;
      thought?: string;
    };

    const toolCandidate = String(parsed.tool || 'ask_user').trim().toLowerCase() as AgentToolName;
    if (!VALID_PLANNER_TOOLS.has(toolCandidate)) {
      return {
        tool: 'ask_user',
        params: {
          reason: `Planner suggested unsupported tool "${toolCandidate}".`,
          suggestion: 'Clarify the next step you want on screen.',
        },
        thought: parsed.thought,
      };
    }

    return {
      tool: toolCandidate,
      params: parsed.params && typeof parsed.params === 'object' ? parsed.params : {},
      thought: parsed.thought,
    };
  };
}

export async function runMacUiScriptJson<T = Record<string, unknown>>(
  pythonBin: string,
  uiScriptPath: string,
  action: string,
  payload: Record<string, unknown> = {},
  timeoutMs = 15000
): Promise<T> {
  try {
    const { stdout } = await execFileAsync(
      pythonBin,
      [uiScriptPath, action, '--payload', JSON.stringify(payload)],
      { shell: false, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }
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

export interface RunAgentLoopParams {
  goal: string;
  initialTarget?: string;
  initialKind?: 'app' | 'url' | 'file';
  maxSteps?: number;
  includeScreenshot?: boolean;
  resumeState?: AgentResumeState;
  confirmed?: boolean;
}

/**
 * Executes a bounded multi-step macOS automation loop (max 6 steps).
 * - Opens initial target (if provided) and enforces wait-for-focus guard before UI interactions.
 * - Inspects active app + UI/screenshot before planning each step.
 * - Enforces safe action tiering: pauses on delete/send/submit/trade_payment until confirmed.
 * - Returns structured failure (`reason` + `fallback`) instead of silently stopping.
 */
export async function runBoundedAgentLoop(
  params: RunAgentLoopParams,
  deps: AgentRuntimeDeps
): Promise<AgentRunResult> {
  const maxSteps = Math.max(1, Math.min(MAX_AGENT_STEPS, Math.round(params.maxSteps ?? MAX_AGENT_STEPS)));
  const goal = (params.resumeState?.goal || params.goal || '').trim();
  const steps: AgentStepRecord[] = params.resumeState ? [...params.resumeState.steps] : [];
  let targetApp = params.resumeState?.targetApp ?? (params.initialKind === 'app' ? params.initialTarget : undefined);
  let startStep = params.resumeState ? params.resumeState.nextStepNumber : 1;
  let queuedAction: AgentPlannedAction | null = params.resumeState ? params.resumeState.pendingAction : null;
  let queuedConfirmed = Boolean(params.resumeState && params.confirmed);

  const emit = (evt: Record<string, unknown>) => {
    try {
      deps.onEvent?.(evt);
    } catch {
      // ignore observer errors
    }
  };

  // Step 0: Initial open_target when starting a fresh multi-step workflow
  if (!params.resumeState && params.initialTarget) {
    const kind = params.initialKind || 'app';
    const before = await deps.inspectUi(undefined, false);
    const openRes = await deps.openTarget(kind, params.initialTarget);
    if (!openRes.ok) {
      const reason = String(openRes.error || `Could not open ${params.initialTarget}.`);
      const fallback: AgentFallback = {
        kind: 'ask_user',
        suggestion: `Verify "${params.initialTarget}" exists on this Mac and try again.`,
      };
      steps.push({
        step: 1,
        tool: 'open_target',
        params: { kind, target: params.initialTarget },
        safetyTier: 'auto',
        ok: false,
        beforeApp: before.appName,
        beforeWindow: before.windowTitle,
        stateChanged: false,
        reason,
        fallback,
      });
      return {
        ok: false,
        status: 'failed',
        goal,
        summary: reason,
        stepCount: steps.length,
        maxSteps,
        targetApp,
        steps,
        reason,
        fallback,
      };
    }

    if (kind === 'app') {
      targetApp = String(openRes.displayName || openRes.target || params.initialTarget);
      await deps.waitForFocus(targetApp, 4500);
    }

    const after = await deps.inspectUi(targetApp, false);
    if (!targetApp && after.appName) {
      targetApp = after.appName;
    }

    const stepRec: AgentStepRecord = {
      step: 1,
      tool: 'open_target',
      params: { kind, target: params.initialTarget },
      safetyTier: 'auto',
      ok: true,
      beforeApp: before.appName,
      beforeWindow: before.windowTitle,
      afterApp: after.appName,
      afterWindow: after.windowTitle,
      stateChanged: didUiStateChange(before, after, openRes),
      result: openRes,
    };
    steps.push(stepRec);
    startStep = 2;
    emit({ event: 'agent_step_done', step: stepRec });
  }

  for (let stepNum = startStep; stepNum <= maxSteps; stepNum++) {
    const uiState = await deps.inspectUi(targetApp, params.includeScreenshot !== false);
    if (!targetApp && uiState.appName) {
      targetApp = uiState.appName;
    }

    let action: AgentPlannedAction;
    if (queuedAction) {
      action = queuedAction;
      queuedAction = null;
    } else {
      action = await deps.planNextStep({
        goal,
        step: stepNum,
        maxSteps,
        targetApp,
        uiState,
        history: steps,
      });
    }

    emit({ event: 'agent_step_start', step: stepNum, tool: action.tool, params: action.params });

    if (action.tool === 'finish') {
      const summary = String(action.params.summary || 'Task completed.');
      const rec: AgentStepRecord = {
        step: stepNum,
        tool: 'finish',
        params: action.params,
        thought: action.thought,
        safetyTier: 'auto',
        ok: true,
        beforeApp: uiState.appName,
        beforeWindow: uiState.windowTitle,
        afterApp: uiState.appName,
        afterWindow: uiState.windowTitle,
        stateChanged: false,
      };
      steps.push(rec);
      return {
        ok: true,
        status: 'completed',
        goal,
        summary,
        stepCount: steps.length,
        maxSteps,
        targetApp,
        steps,
      };
    }

    if (action.tool === 'ask_user') {
      const reason = String(action.params.reason || 'Need your guidance to proceed.');
      const fallback: AgentFallback = {
        kind: 'ask_user',
        suggestion: String(action.params.suggestion || 'Clarify what you would like me to click or do next.'),
      };
      const rec: AgentStepRecord = {
        step: stepNum,
        tool: 'ask_user',
        params: action.params,
        thought: action.thought,
        safetyTier: 'auto',
        ok: false,
        beforeApp: uiState.appName,
        beforeWindow: uiState.windowTitle,
        stateChanged: false,
        reason,
        fallback,
      };
      steps.push(rec);
      return {
        ok: false,
        status: 'needs_user',
        goal,
        summary: reason,
        stepCount: steps.length,
        maxSteps,
        targetApp,
        steps,
        reason,
        fallback,
      };
    }

    // Safe Action Tiering check
    const safety = classifyActionSafety(action.tool, action.params);
    if (safety.tier === 'confirm' && !queuedConfirmed) {
      const resumeState: AgentResumeState = {
        goal,
        targetApp,
        nextStepNumber: stepNum,
        pendingAction: action,
        safety,
        steps,
      };
      emit({
        event: 'agent_paused_confirm',
        step: stepNum,
        tool: action.tool,
        category: safety.category,
        reason: safety.reason,
      });
      return {
        ok: true,
        status: 'awaiting_confirmation',
        goal,
        summary: safety.reason || 'Confirmation required before continuing.',
        stepCount: steps.length,
        maxSteps,
        targetApp,
        steps,
        pendingAction: {
          tool: action.tool,
          params: action.params,
          category: safety.category,
          reason: safety.reason || 'Explicit confirmation required for this action.',
        },
        resumeState,
      };
    }
    queuedConfirmed = false;

    // Wait-for-focus guard before any UI interaction tool
    const needsFocus =
      action.tool === 'hotkey' ||
      action.tool === 'type_text' ||
      action.tool === 'click_element' ||
      action.tool === 'menu_action';
    const focusTarget =
      typeof action.params.target_app === 'string' && action.params.target_app.trim()
        ? action.params.target_app.trim()
        : targetApp;

    if (needsFocus && focusTarget) {
      const focusRes = await deps.waitForFocus(focusTarget, 4500);
      if (!focusRes.ok) {
        const reason = String(
          focusRes.reason || `Target app "${focusTarget}" did not come to the front.`
        );
        const fallback = (focusRes.fallback as AgentFallback | undefined) ?? {
          kind: 'ask_user',
          suggestion: `Bring "${focusTarget}" to the front and retry.`,
        };
        const rec: AgentStepRecord = {
          step: stepNum,
          tool: action.tool,
          params: action.params,
          thought: action.thought,
          safetyTier: safety.tier,
          ok: false,
          beforeApp: uiState.appName,
          beforeWindow: uiState.windowTitle,
          stateChanged: false,
          reason,
          fallback,
        };
        steps.push(rec);
        return {
          ok: false,
          status: 'failed',
          goal,
          summary: reason,
          stepCount: steps.length,
          maxSteps,
          targetApp,
          steps,
          reason,
          fallback,
        };
      }
    }

    // Execute the selected action
    let actionRes: Record<string, unknown>;
    if (action.tool === 'read_pdf') {
      actionRes = await deps.readPdf(
        String(action.params.file_path || ''),
        typeof action.params.max_pages === 'number' ? action.params.max_pages : 15
      );
    } else if (action.tool === 'focus_app') {
      actionRes = await deps.runUiAction('focus_app', action.params);
      if (actionRes.ok && actionRes.appName) {
        targetApp = String(actionRes.appName);
      }
    } else {
      actionRes = await deps.runUiAction(
        action.tool as Exclude<AgentToolName, 'open_target' | 'read_pdf' | 'finish' | 'ask_user'>,
        action.params
      );
    }

    const afterState = await deps.inspectUi(targetApp, false);
    const changed = didUiStateChange(uiState, afterState, actionRes);

    if (!actionRes.ok) {
      const reason = String(actionRes.error || actionRes.reason || `${action.tool} failed.`);
      const fallback: AgentFallback =
        (actionRes.fallback as AgentFallback | undefined) ?? {
          kind: 'ask_user',
          suggestion: `Could not execute ${action.tool}. Ask the user for the shortcut or next action.`,
        };
      const rec: AgentStepRecord = {
        step: stepNum,
        tool: action.tool,
        params: action.params,
        thought: action.thought,
        safetyTier: safety.tier,
        ok: false,
        beforeApp: uiState.appName,
        beforeWindow: uiState.windowTitle,
        afterApp: afterState.appName,
        afterWindow: afterState.windowTitle,
        stateChanged: changed,
        result: actionRes,
        reason,
        fallback,
      };
      steps.push(rec);
      emit({ event: 'agent_step_done', step: rec });
      return {
        ok: false,
        status: 'failed',
        goal,
        summary: reason,
        stepCount: steps.length,
        maxSteps,
        targetApp,
        steps,
        reason,
        fallback,
      };
    }

    const stepRec: AgentStepRecord = {
      step: stepNum,
      tool: action.tool,
      params: action.params,
      thought: action.thought,
      safetyTier: safety.tier,
      ok: true,
      beforeApp: uiState.appName,
      beforeWindow: uiState.windowTitle,
      afterApp: afterState.appName,
      afterWindow: afterState.windowTitle,
      stateChanged: changed,
      result: actionRes,
    };
    steps.push(stepRec);
    emit({ event: 'agent_step_done', step: stepRec });
  }

  return {
    ok: true,
    status: 'max_steps_reached',
    goal,
    summary: `Completed ${maxSteps} bounded steps on macOS.`,
    stepCount: steps.length,
    maxSteps,
    targetApp,
    steps,
  };
}
