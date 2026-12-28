import fs from 'fs';
import os from 'os';
import path from 'path';
import { classifyActionSafety, type DestructiveCategory } from './agentLoop.ts';
import type { RunTelemetryManager } from './runTelemetry.ts';
import type { UserProfile, UserProfileStore } from './userProfile.ts';

export type WorkflowStepTool =
  | 'open_app'
  | 'open_url'
  | 'open_file'
  | 'focus_app'
  | 'hotkey'
  | 'type_text'
  | 'click_element'
  | 'menu_action'
  | 'web_search'
  | 'play_song'
  | 'organize_folder'
  | 'wait';

export interface WorkflowStep {
  tool: WorkflowStepTool;
  params: Record<string, unknown>;
  label?: string;
}

export interface WorkflowDefinition {
  name: string;
  slug: string;
  description: string;
  steps: WorkflowStep[];
  created_at: string;
  updated_at: string;
}

export interface WorkflowResumeState {
  workflowSlug: string;
  workflowName: string;
  runId: string;
  nextStepIndex: number;
  completedSteps: Array<Record<string, unknown>>;
}

export interface WorkflowRunResult {
  ok: boolean;
  status: 'completed' | 'awaiting_confirmation' | 'cancelled' | 'failed';
  run_id: string;
  name: string;
  slug: string;
  completedCount: number;
  totalSteps: number;
  steps: Array<Record<string, unknown>>;
  pendingAction?: {
    tool: string;
    params: Record<string, unknown>;
    category: DestructiveCategory | null;
    reason: string;
    stepIndex: number;
  };
  resumeState?: WorkflowResumeState;
  error?: string;
}

export function slugifyWorkflowName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  if (!slug) {
    throw new Error('Workflow name must contain at least one letter or digit.');
  }
  return slug;
}

const VALID_WORKFLOW_TOOLS = new Set<WorkflowStepTool>([
  'open_app',
  'open_url',
  'open_file',
  'focus_app',
  'hotkey',
  'type_text',
  'click_element',
  'menu_action',
  'web_search',
  'play_song',
  'organize_folder',
  'wait',
]);

function resolveDeepTemplates(
  value: unknown,
  profileStore: UserProfileStore,
  profile: UserProfile
): unknown {
  if (typeof value === 'string') {
    return profileStore.resolveTemplateValue(value, profile);
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveDeepTemplates(item, profileStore, profile));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = resolveDeepTemplates(v, profileStore, profile);
    }
    return out;
  }
  return value;
}

export function getStarterWorkflows(): Array<{ name: string; description: string; steps: WorkflowStep[] }> {
  return [
    {
      name: 'Study Setup',
      description: 'Opens your default browser, Claude/Gemini, and starts lofi study music.',
      steps: [
        { tool: 'open_app', params: { target: '{{browser}}' }, label: 'Open default browser' },
        { tool: 'open_app', params: { target: '{{claude}}' }, label: 'Open Claude AI' },
        {
          tool: 'play_song',
          params: { query: 'lofi hip hop study beats', platform: '{{music_app}}' },
          label: 'Play study music',
        },
      ],
    },
    {
      name: 'Edit Mode',
      description: 'Opens your code editor, default browser, and focuses your projects folder.',
      steps: [
        { tool: 'open_app', params: { target: '{{editor}}' }, label: 'Open code editor' },
        { tool: 'open_app', params: { target: '{{browser}}' }, label: 'Open browser' },
        { tool: 'open_file', params: { path: '{{projects}}' }, label: 'Open projects folder' },
      ],
    },
    {
      name: 'Trading Setup',
      description: 'Opens TradingView and your browser for market tracking (financial actions always require confirmation).',
      steps: [
        { tool: 'open_app', params: { target: 'TradingView' }, label: 'Open TradingView' },
        { tool: 'open_app', params: { target: '{{browser}}' }, label: 'Open browser' },
      ],
    },
  ];
}

export class WorkflowManager {
  readonly workflowsDir: string;
  private readonly profileStore: UserProfileStore;

  constructor(options: {
    workflowsDir?: string;
    profileStore: UserProfileStore;
    seedDefaults?: boolean;
  }) {
    this.workflowsDir =
      options.workflowsDir ?? path.join(os.homedir(), '.mayra', 'workflows');
    this.profileStore = options.profileStore;
    if (options.seedDefaults !== false) {
      this.ensureSeededDefaults();
    }
  }

  private ensureSeededDefaults() {
    try {
      fs.mkdirSync(this.workflowsDir, { recursive: true });
      const existing = fs.readdirSync(this.workflowsDir).filter((f) => f.endsWith('.json'));
      if (existing.length > 0) return;

      for (const wf of getStarterWorkflows()) {
        this.saveWorkflow(wf.name, wf.steps, wf.description);
      }
    } catch {
      // Ignore write failures in restricted environments
    }
  }

  saveWorkflow(
    name: string,
    steps: WorkflowStep[],
    description = ''
  ): { ok: boolean; workflow?: WorkflowDefinition; path?: string; error?: string } {
    let slug: string;
    try {
      slug = slugifyWorkflowName(name);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Invalid workflow name.' };
    }

    if (!Array.isArray(steps) || steps.length === 0) {
      return { ok: false, error: 'Workflow must include at least one step.' };
    }
    if (steps.length > 20) {
      return { ok: false, error: 'Workflows are limited to 20 steps maximum.' };
    }

    const validatedSteps: WorkflowStep[] = [];
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      if (!s || typeof s !== 'object' || !VALID_WORKFLOW_TOOLS.has(s.tool)) {
        return {
          ok: false,
          error: `Step ${i + 1} has unsupported tool "${String(s?.tool)}".`,
        };
      }
      validatedSteps.push({
        tool: s.tool,
        params: s.params && typeof s.params === 'object' ? s.params : {},
        ...(typeof s.label === 'string' && s.label.trim() ? { label: s.label.trim() } : {}),
      });
    }

    const now = new Date().toISOString();
    const targetPath = path.join(this.workflowsDir, `${slug}.json`);
    let createdAt = now;
    if (fs.existsSync(targetPath)) {
      try {
        const old = JSON.parse(fs.readFileSync(targetPath, 'utf8')) as Partial<WorkflowDefinition>;
        if (old.created_at) createdAt = old.created_at;
      } catch {
        // ignore
      }
    }

    const workflow: WorkflowDefinition = {
      name: name.trim(),
      slug,
      description: description.trim(),
      steps: validatedSteps,
      created_at: createdAt,
      updated_at: now,
    };

    try {
      fs.mkdirSync(this.workflowsDir, { recursive: true });
      fs.writeFileSync(targetPath, JSON.stringify(workflow, null, 2) + '\n', 'utf8');
      return { ok: true, workflow, path: targetPath };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to write workflow file.',
      };
    }
  }

  listWorkflows(): WorkflowDefinition[] {
    if (!fs.existsSync(this.workflowsDir)) return [];
    const results: WorkflowDefinition[] = [];
    for (const file of fs.readdirSync(this.workflowsDir).sort()) {
      if (!file.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(
          fs.readFileSync(path.join(this.workflowsDir, file), 'utf8')
        ) as WorkflowDefinition;
        if (parsed && parsed.slug && Array.isArray(parsed.steps)) {
          results.push(parsed);
        }
      } catch {
        // skip invalid file
      }
    }
    return results;
  }

  getWorkflow(nameOrSlug: string): WorkflowDefinition | null {
    const cleaned = nameOrSlug.trim().toLowerCase();
    if (!cleaned) return null;
    try {
      const slug = slugifyWorkflowName(cleaned);
      const exactPath = path.join(this.workflowsDir, `${slug}.json`);
      if (fs.existsSync(exactPath)) {
        return JSON.parse(fs.readFileSync(exactPath, 'utf8')) as WorkflowDefinition;
      }
    } catch {
      // fall through to fuzzy match
    }

    const all = this.listWorkflows();
    return (
      all.find((w) => w.name.toLowerCase() === cleaned || w.slug === cleaned) ??
      all.find((w) => w.name.toLowerCase().includes(cleaned) || w.slug.includes(cleaned)) ??
      null
    );
  }

  async runWorkflow(
    nameOrSlug: string,
    deps: {
      telemetry: RunTelemetryManager;
      executeStep: (
        tool: WorkflowStepTool,
        params: Record<string, unknown>,
        runId: string
      ) => Promise<Record<string, unknown>>;
      resumeState?: WorkflowResumeState;
      confirmed?: boolean;
    }
  ): Promise<WorkflowRunResult> {
    const wf = this.getWorkflow(deps.resumeState?.workflowSlug || nameOrSlug);
    const runId = deps.resumeState?.runId || deps.telemetry.createRunId('workflow');

    if (!wf) {
      const error = `Workflow "${nameOrSlug}" was not found in ~/.mayra/workflows/.`;
      deps.telemetry.runStep(runId, 'error', error, 'error', { tool: 'run_workflow' });
      return {
        ok: false,
        status: 'failed',
        run_id: runId,
        name: nameOrSlug,
        slug: '',
        completedCount: 0,
        totalSteps: 0,
        steps: [],
        error,
      };
    }

    const profile = this.profileStore.loadProfile();
    const startIdx = deps.resumeState?.nextStepIndex ?? 0;
    const completedSteps: Array<Record<string, unknown>> = deps.resumeState
      ? [...deps.resumeState.completedSteps]
      : [];

    if (!deps.resumeState) {
      deps.telemetry.runStep(
        runId,
        'intent',
        `Run workflow "${wf.name}" (${wf.steps.length} steps)`,
        'ok',
        { tool: `workflow:${wf.slug}` }
      );
      deps.telemetry.runStep(
        runId,
        'resolve',
        `Loaded profile (browser=${profile.default_browser}, music=${profile.default_music_app}, editor=${profile.default_code_editor})`,
        'ok',
        { tool: `workflow:${wf.slug}` }
      );
    }

    for (let i = startIdx; i < wf.steps.length; i++) {
      // Instant Esc kill switch check between every workflow step
      if (deps.telemetry.isCancelled(runId)) {
        deps.telemetry.runStep(
          runId,
          'error',
          `Workflow "${wf.name}" cancelled before step ${i + 1}`,
          'cancelled',
          { tool: `workflow:${wf.slug}` }
        );
        return {
          ok: false,
          status: 'cancelled',
          run_id: runId,
          name: wf.name,
          slug: wf.slug,
          completedCount: completedSteps.length,
          totalSteps: wf.steps.length,
          steps: completedSteps,
          error: 'Workflow cancelled via Esc kill switch.',
        };
      }

      const step = wf.steps[i];
      const resolvedParams = resolveDeepTemplates(
        step.params,
        this.profileStore,
        profile
      ) as Record<string, unknown>;
      const stepLabel = step.label || `${step.tool}`;

      // Safety gate before deleting files, sending messages, or financial/account actions
      const safety = classifyActionSafety(step.tool, resolvedParams);
      const isConfirmedHere = Boolean(deps.confirmed && deps.resumeState && i === startIdx);
      if (safety.tier === 'confirm' && !isConfirmedHere) {
        deps.telemetry.runStep(
          runId,
          'wait_focus',
          `Awaiting confirmation for step ${i + 1}: ${stepLabel} (${safety.category || 'confirm'})`,
          'skipped',
          { tool: `workflow:${wf.slug}` }
        );
        return {
          ok: true,
          status: 'awaiting_confirmation',
          run_id: runId,
          name: wf.name,
          slug: wf.slug,
          completedCount: completedSteps.length,
          totalSteps: wf.steps.length,
          steps: completedSteps,
          pendingAction: {
            tool: step.tool,
            params: resolvedParams,
            category: safety.category,
            reason: safety.reason || 'Confirmation required before executing this step.',
            stepIndex: i,
          },
          resumeState: {
            workflowSlug: wf.slug,
            workflowName: wf.name,
            runId,
            nextStepIndex: i,
            completedSteps,
          },
        };
      }

      deps.telemetry.runStep(
        runId,
        'act',
        `Step ${i + 1}/${wf.steps.length}: ${stepLabel}`,
        'running',
        { tool: `workflow:${wf.slug}` }
      );

      let res: Record<string, unknown>;
      if (step.tool === 'wait') {
        const ms = Math.min(5000, Math.max(100, Number(resolvedParams.ms ?? 600)));
        await new Promise((r) => setTimeout(r, ms));
        res = { ok: true, waitedMs: ms };
      } else {
        res = await deps.executeStep(step.tool, resolvedParams, runId);
      }

      if (!res.ok) {
        const errText = String(res.error || res.reason || `Step "${stepLabel}" failed.`);
        deps.telemetry.runStep(
          runId,
          'error',
          `Step ${i + 1} failed: ${errText}`,
          'error',
          { tool: `workflow:${wf.slug}` }
        );
        completedSteps.push({ step: i + 1, tool: step.tool, ok: false, error: errText });
        return {
          ok: false,
          status: 'failed',
          run_id: runId,
          name: wf.name,
          slug: wf.slug,
          completedCount: completedSteps.length,
          totalSteps: wf.steps.length,
          steps: completedSteps,
          error: errText,
        };
      }

      deps.telemetry.runStep(
        runId,
        'verify',
        `Verified step ${i + 1}: ${stepLabel}`,
        'ok',
        { tool: `workflow:${wf.slug}` }
      );
      completedSteps.push({ step: i + 1, tool: step.tool, label: stepLabel, ok: true, result: res });
    }

    deps.telemetry.runStep(
      runId,
      'done',
      `Workflow "${wf.name}" completed (${wf.steps.length}/${wf.steps.length} steps)`,
      'ok',
      { tool: `workflow:${wf.slug}` }
    );

    return {
      ok: true,
      status: 'completed',
      run_id: runId,
      name: wf.name,
      slug: wf.slug,
      completedCount: completedSteps.length,
      totalSteps: wf.steps.length,
      steps: completedSteps,
    };
  }
}
