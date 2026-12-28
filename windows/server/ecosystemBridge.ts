import WebSocket from 'ws';

export interface EcosystemBridgeOptions {
  hubWsUrl: string;
  token: string;
  role: 'mac' | 'windows';
  deviceId: string;
  deviceName: string;
  localApiBase?: string;
}

/**
 * Connects Myraa desktop (Mac or Windows) to the shared Myraa Ecosystem Hub
 * so Android/Mac/Windows can send cross-device commands to each other.
 */
export function startEcosystemBridge(opts: EcosystemBridgeOptions) {
  const localBase = (opts.localApiBase || 'http://127.0.0.1:3001').replace(/\/+$/, '');
  const capabilities = [
    'open_target',
    'close_app',
    'web_search',
    'play_song',
    'organize_folder',
    'type_text_anywhere',
  ].join(',');

  const sep = opts.hubWsUrl.includes('?') ? '&' : '?';
  const qs = new URLSearchParams({
    token: opts.token,
    role: opts.role,
    deviceId: opts.deviceId,
    name: opts.deviceName,
    capabilities,
  });

  const ws = new WebSocket(`${opts.hubWsUrl}${sep}${qs.toString()}`);

  async function executeLocalTool(tool: string, params: Record<string, unknown>) {
    try {
      let endpoint = '';
      let body: Record<string, unknown> = params;

      if (tool === 'open_target') {
        endpoint = '/api/system/open';
        body = { kind: params.kind || 'app', target: params.target || params.app || '' };
      } else if (tool === 'close_app') {
        endpoint = '/api/system/close';
        body = { appName: params.appName || params.target || params.app || '' };
      } else if (tool === 'web_search') {
        endpoint = '/api/macos/web-search';
      } else if (tool === 'play_song') {
        endpoint = '/api/macos/play-song';
      } else if (tool === 'organize_folder') {
        endpoint = '/api/macos/files/arrange';
      } else if (tool === 'type_text_anywhere') {
        endpoint = '/api/macos/type-text';
      } else {
        return { ok: false, error: `Unsupported desktop tool: ${tool}` };
      }

      const res = await fetch(`${localBase}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as Record<string, unknown>;
      return { ok: res.ok && data.ok !== false, detail: data };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Local API execution failed.' };
    }
  }

  ws.on('message', async (raw) => {
    try {
      const msg = JSON.parse(String(raw)) as {
        event?: string;
        cmdId?: string;
        tool?: string;
        params?: Record<string, unknown>;
      };
      if (msg.event === 'command' && msg.cmdId && msg.tool) {
        const result = await executeLocalTool(msg.tool, msg.params ?? {});
        ws.send(JSON.stringify({ event: 'command_result', cmdId: msg.cmdId, ...result }));
      }
    } catch {
      // ignore malformed frames
    }
  });

  return {
    sendCommand: (target: 'android' | 'mac' | 'windows' | string, tool: string, params: Record<string, unknown> = {}, confirmed = false) => {
      ws.send(JSON.stringify({ event: 'command', reqId: `desk_${Date.now()}`, target, tool, params, confirmed }));
    },
    close: () => ws.close(),
  };
}
