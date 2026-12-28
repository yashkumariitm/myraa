/**
 * Shared single-connection SSE client for `/api/macos/telemetry/stream`.
 *
 * Browsers limit HTTP/1.1 connections to 6 per origin. Sharing one EventSource
 * across all HUD cards prevents socket starvation so API calls, images, and
 * toggles stay instant.
 */

type SseListener = (event: MessageEvent) => void;

let sharedSource: EventSource | null = null;
const listenerMap = new Map<string, Set<SseListener>>();
const attachedEvents = new Set<string>();

function ensureSource(): EventSource | null {
  if (typeof EventSource === 'undefined') return null;
  if (!sharedSource) {
    sharedSource = new EventSource('/api/macos/telemetry/stream');
    attachedEvents.clear();
  }
  return sharedSource;
}

function attachEventType(src: EventSource, eventName: string) {
  if (attachedEvents.has(eventName)) return;
  attachedEvents.add(eventName);
  src.addEventListener(eventName, (raw) => {
    const subs = listenerMap.get(eventName);
    if (!subs || subs.size === 0) return;
    for (const cb of subs) {
      try {
        cb(raw as MessageEvent);
      } catch {
        // isolate subscriber errors
      }
    }
  });
}

export function subscribeSseEvent(eventName: string, listener: SseListener): () => void {
  const src = ensureSource();
  if (!src) return () => {};

  let subs = listenerMap.get(eventName);
  if (!subs) {
    subs = new Set();
    listenerMap.set(eventName, subs);
  }
  subs.add(listener);
  attachEventType(src, eventName);

  return () => {
    const current = listenerMap.get(eventName);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      listenerMap.delete(eventName);
    }
    if (listenerMap.size === 0 && sharedSource) {
      sharedSource.close();
      sharedSource = null;
      attachedEvents.clear();
    }
  };
}
