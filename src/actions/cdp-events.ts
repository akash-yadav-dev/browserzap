/**
 * One `chrome.debugger.onEvent` listener for the whole extension, dispatching by method (perf wave 1, A11 / audit F6).
 *
 * Every attached tab sends every Network, Page, Log and Runtime event to the service worker; with one listener per
 * module each event ran through six or seven functions that mostly ignored it. Modules now register the methods they
 * want: an exact method (`Page.javascriptDialogOpening`) or a whole domain (`Network.`, with the trailing dot). An
 * event costs two map lookups, and handlers run in registration order, as the listeners did.
 */

export type CdpEventHandler = (source: chrome.debugger.Debuggee, method: string, params: object | undefined) => void;

const byKey = new Map<string, CdpEventHandler[]>();
let installed = false;

function dispatch(source: chrome.debugger.Debuggee, method: string, params?: object): void {
  const dot = method.indexOf('.');
  const domain = dot > 0 ? byKey.get(method.slice(0, dot + 1)) : undefined;
  const exact = byKey.get(method);
  if (!domain && !exact) return;
  // Copied, so a handler that unsubscribes while running does not skip the next one.
  const handlers = domain && exact ? [...domain, ...exact] : [...(domain ?? exact ?? [])];
  for (const handler of handlers) {
    try {
      handler(source, method, params);
    } catch {
      // One module's handler failing never stops the others (they were separate listeners before).
    }
  }
}

/**
 * Receive the events named by `keys` (exact methods, or a domain as `"Network."`). Returns the function that stops
 * it, for a handler that lives only as long as one action.
 */
export function onCdpEvent(keys: string[], handler: CdpEventHandler): () => void {
  if (!installed) {
    chrome.debugger.onEvent.addListener(dispatch);
    installed = true;
  }
  for (const key of keys) {
    const list = byKey.get(key) ?? [];
    list.push(handler);
    byKey.set(key, list);
  }
  return () => {
    for (const key of keys) {
      const list = byKey.get(key);
      if (!list) continue;
      const at = list.indexOf(handler);
      if (at >= 0) list.splice(at, 1);
      if (!list.length) byKey.delete(key);
    }
  };
}
