/**
 * Origin resolver & transparent fetch/EventSource shim for Tauri v2 (`tauri://localhost`).
 *
 * In the browser (http://localhost:3001), relative backend paths like `/api/...`,
 * `/image/...`, `/images/...`, and `/focus/...` resolve to the Express server directly.
 * Inside the packaged macOS `Myraa.app` (`tauri://localhost`), relative URLs would hit
 * `tauri://localhost/api/...` and fail, breaking every feature except voice.
 *
 * Calling `installTauriBackendShim()` once at boot transparently routes those backend
 * requests to `http://127.0.0.1:3001` while keeping the single shared EventSource intact.
 */

export const DEFAULT_BACKEND_ORIGIN = 'http://127.0.0.1:3001';

const BACKEND_PATH_RE = /^\/(?:api|image|images|focus)(?:\/|\?|$)/;

let shimInstalled = false;

export function isTauriAppOrigin(loc?: Pick<Location, 'protocol' | 'hostname' | 'host'>): boolean {
  const target = loc ?? (typeof window !== 'undefined' ? window.location : undefined);
  if (!target) return false;
  return (
    target.protocol === 'tauri:' ||
    target.protocol === 'file:' ||
    target.hostname === 'tauri.localhost' ||
    !target.host
  );
}

export function resolveBackendUrl(
  url: string,
  origin: string = DEFAULT_BACKEND_ORIGIN,
  loc?: Pick<Location, 'protocol' | 'hostname' | 'host'>
): string {
  if (!url || !BACKEND_PATH_RE.test(url)) return url;
  if (!isTauriAppOrigin(loc)) return url;
  return `${origin.replace(/\/+$/, '')}${url}`;
}

export function installTauriBackendShim(origin: string = DEFAULT_BACKEND_ORIGIN): boolean {
  if (shimInstalled || typeof window === 'undefined' || !isTauriAppOrigin()) {
    return false;
  }
  shimInstalled = true;

  // 1. Wrap window.fetch for relative backend paths (`/api/*`, `/image/*`, `/images/*`, `/focus/*`)
  if (typeof window.fetch === 'function') {
    const origFetch = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (typeof input === 'string') {
        return origFetch(resolveBackendUrl(input, origin), init);
      }
      if (input instanceof URL) {
        const href = input.pathname + input.search + input.hash;
        if (input.origin === window.location.origin && BACKEND_PATH_RE.test(href)) {
          return origFetch(resolveBackendUrl(href, origin), init);
        }
        return origFetch(input, init);
      }
      // Request object
      if (typeof Request !== 'undefined' && input instanceof Request) {
        try {
          const parsed = new URL(input.url);
          const rel = parsed.pathname + parsed.search + parsed.hash;
          if (parsed.origin === window.location.origin && BACKEND_PATH_RE.test(rel)) {
            return origFetch(new Request(resolveBackendUrl(rel, origin), input), init);
          }
        } catch {
          // leave request untouched
        }
      }
      return origFetch(input, init);
    };
  }

  // 2. Wrap window.EventSource so EventBus.ts's single shared SSE stream connects to 127.0.0.1:3001
  if (typeof window.EventSource === 'function') {
    const OrigEventSource = window.EventSource;
    const WrappedEventSource = function (
      this: EventSource,
      url: string | URL,
      eventSourceInitDict?: EventSourceInit
    ) {
      const nextUrl =
        typeof url === 'string'
          ? resolveBackendUrl(url, origin)
          : resolveBackendUrl(url.pathname + url.search, origin);
      return new OrigEventSource(nextUrl, eventSourceInitDict);
    } as unknown as typeof EventSource;
    WrappedEventSource.prototype = OrigEventSource.prototype;
    Object.defineProperties(WrappedEventSource, {
      CONNECTING: { value: OrigEventSource.CONNECTING },
      OPEN: { value: OrigEventSource.OPEN },
      CLOSED: { value: OrigEventSource.CLOSED },
    });
    window.EventSource = WrappedEventSource;
  }

  return true;
}
