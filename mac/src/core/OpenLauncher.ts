import {
  MACOS_APP_SCHEME_FALLBACKS,
  validateOpenRequest,
  type OpenTargetKind,
} from '../shared/openValidator';
import type { WorkspaceManager } from './WorkspaceManager';

export const MAC_BRIDGE_BASE_URL = 'http://127.0.0.1:4789';

export type LaunchChannel =
  | 'macos_bridge'
  | 'macos_open'
  | 'webbrowser_fallback'
  | 'browser_tab'
  | 'app_scheme'
  | 'workspace_file';

export interface OpenLaunchResult {
  ok: boolean;
  launched: boolean;
  kind: OpenTargetKind;
  target: string;
  displayName: string;
  confirmation?: string;
  launchedVia?: LaunchChannel;
  fallbackUrl?: string;
  error?: string;
}

export interface BridgeHealthStatus {
  available: boolean;
  platform?: string;
}

interface RemoteOpenResponse {
  ok?: boolean;
  launched?: boolean;
  remoteHost?: boolean;
  target?: string;
  displayName?: string;
  confirmation?: string;
  launchedVia?: LaunchChannel;
  error?: string;
}

function triggerAnchorLaunch(href: string, newTab: boolean): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const anchor = document.createElement('a');
    anchor.href = href;
    if (newTab) {
      anchor.target = '_blank';
    }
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

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<{ status: number; data: T } | null> {
  if (typeof fetch !== 'function') return null;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    controller && typeof setTimeout === 'function'
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller?.signal,
    });
    const data = (await res.json()) as T;
    return { status: res.status, data };
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function checkMacBridgeHealth(): Promise<BridgeHealthStatus> {
  const res = await fetchJsonWithTimeout<{ ok?: boolean; platform?: string }>(
    `${MAC_BRIDGE_BASE_URL}/health`,
    { method: 'GET' },
    650
  );
  if (res && res.status === 200 && res.data?.ok) {
    return { available: true, platform: res.data.platform };
  }
  return { available: false };
}

export interface OpenLauncherDependencies {
  workspaceManager?: WorkspaceManager;
  openExternalUrl?: (url: string) => boolean;
  openAppScheme?: (schemeUrl: string) => boolean;
  tryLocalBridge?: (
    kind: OpenTargetKind,
    target: string,
    title?: string
  ) => Promise<RemoteOpenResponse | null>;
  tryServerOpen?: (
    kind: OpenTargetKind,
    target: string,
    title?: string
  ) => Promise<RemoteOpenResponse | null>;
}

async function defaultTryLocalBridge(
  kind: OpenTargetKind,
  target: string,
  title?: string
): Promise<RemoteOpenResponse | null> {
  const res = await fetchJsonWithTimeout<RemoteOpenResponse>(
    `${MAC_BRIDGE_BASE_URL}/open`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, target, title }),
    },
    1200
  );
  return res ? res.data : null;
}

async function defaultTryServerOpen(
  kind: OpenTargetKind,
  target: string,
  title?: string
): Promise<RemoteOpenResponse | null> {
  const res = await fetchJsonWithTimeout<RemoteOpenResponse>(
    '/api/system/open',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, target, title }),
    },
    3500
  );
  return res ? res.data : null;
}

/**
 * Unified, safe OS & browser launcher for Myraa's openWebsite, openApp, and openFile tools.
 *
 * Execution order:
 * 1. Local MacBook Bridge (127.0.0.1:4789) -> real macOS `open` / `open -a` right on the user's Mac
 * 2. Backend `/api/system/open` -> real macOS `open` / `open -a` when server runs locally on macOS
 * 3. Safe browser / app-scheme / connected-workspace fallback
 */
export async function launchOpenTarget(
  kind: OpenTargetKind,
  rawTarget: string,
  title?: string,
  deps?: OpenLauncherDependencies
): Promise<OpenLaunchResult> {
  const validated = validateOpenRequest(kind, rawTarget, title);
  if (!validated.ok) {
    return {
      ok: false,
      launched: false,
      kind,
      target: rawTarget,
      displayName: title || rawTarget,
      error: validated.reason,
    };
  }

  const tryBridge = deps?.tryLocalBridge ?? defaultTryLocalBridge;
  const tryServer = deps?.tryServerOpen ?? defaultTryServerOpen;
  const openExternal =
    deps?.openExternalUrl ?? ((url: string) => triggerAnchorLaunch(url, true));
  const openScheme =
    deps?.openAppScheme ?? ((scheme: string) => triggerAnchorLaunch(scheme, false));

  // 1. Try local MacBook Bridge first (works even when Myraa is hosted on Cloud Run)
  const bridgeResp = await tryBridge(validated.kind, validated.target, validated.displayName);
  if (bridgeResp) {
    if (bridgeResp.ok && bridgeResp.launched) {
      return {
        ok: true,
        launched: true,
        kind: validated.kind,
        target: bridgeResp.target || validated.target,
        displayName: bridgeResp.displayName || validated.displayName,
        confirmation: bridgeResp.confirmation || validated.confirmation,
        launchedVia: 'macos_bridge',
      };
    }
    if (bridgeResp.error) {
      return {
        ok: false,
        launched: false,
        kind: validated.kind,
        target: validated.target,
        displayName: validated.displayName,
        error: bridgeResp.error,
      };
    }
  }

  // 2. Try Myraa's own backend `/api/system/open` (executes native macOS `open` when running locally on Mac)
  const serverResp = await tryServer(validated.kind, validated.target, validated.displayName);
  if (serverResp && !serverResp.remoteHost) {
    if (serverResp.ok && serverResp.launched) {
      return {
        ok: true,
        launched: true,
        kind: validated.kind,
        target: serverResp.target || validated.target,
        displayName: serverResp.displayName || validated.displayName,
        confirmation: serverResp.confirmation || validated.confirmation,
        launchedVia: serverResp.launchedVia || 'macos_open',
      };
    }
    if (serverResp.error) {
      return {
        ok: false,
        launched: false,
        kind: validated.kind,
        target: validated.target,
        displayName: validated.displayName,
        error: serverResp.error,
      };
    }
  }

  // 3. Smart fallbacks when neither native macOS server nor MacBook Bridge is active
  if (validated.kind === 'url') {
    const launched = openExternal(validated.target);
    return {
      ok: true,
      launched,
      kind: 'url',
      target: validated.target,
      displayName: validated.displayName,
      confirmation: validated.confirmation,
      launchedVia: 'browser_tab',
      fallbackUrl: validated.target,
    };
  }

  if (validated.kind === 'app') {
    const scheme = MACOS_APP_SCHEME_FALLBACKS[validated.displayName];
    if (scheme) {
      const launched = openScheme(scheme);
      if (launched) {
        return {
          ok: true,
          launched: true,
          kind: 'app',
          target: validated.displayName,
          displayName: validated.displayName,
          confirmation: `Opening ${validated.displayName}`,
          launchedVia: 'app_scheme',
        };
      }
    }
    return {
      ok: false,
      launched: false,
      kind: 'app',
      target: validated.displayName,
      displayName: validated.displayName,
      error: `Could not launch ${validated.displayName} directly from the cloud browser. Start the MacBook Launcher Bridge in Workspace to launch any desktop app with macOS open.`,
    };
  }

  // File fallback: check connected Workspace folder
  if (deps?.workspaceManager) {
    const openedWorkspace = await deps.workspaceManager.openConnectedFile(validated.target);
    if (openedWorkspace.ok) {
      return {
        ok: true,
        launched: true,
        kind: 'file',
        target: openedWorkspace.fileName || validated.displayName,
        displayName: openedWorkspace.fileName || validated.displayName,
        confirmation: `Opened ${openedWorkspace.fileName || validated.displayName}`,
        launchedVia: 'workspace_file',
        fallbackUrl: openedWorkspace.previewUrl,
      };
    }
  }

  return {
    ok: false,
    launched: false,
    kind: 'file',
    target: validated.target,
    displayName: validated.displayName,
    error: `File "${validated.displayName}" was not found. Connect its folder in Workspace or start the MacBook Launcher Bridge to open local Mac files directly.`,
  };
}
