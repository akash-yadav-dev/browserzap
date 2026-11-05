/** Settings → Style fixes: the CSS an agent saved for a site (src/styles/rules.ts, 0.9). */

import { useEffect, useState } from 'preact/hooks';
import {
  MAX_CSS_BYTES,
  STYLES_KEY,
  cssBytes,
  normalizeStyles,
  removeStyle,
  setStyleEnabled,
  siteStyleBytes,
  type StyleStore,
} from '../styles/rules';

function useStyles(): [StyleStore, (next: StyleStore) => void] {
  const [store, setStore] = useState<StyleStore>({ version: 1, sites: {} });
  useEffect(() => {
    chrome.storage.local.get(STYLES_KEY).then((s) => setStore(normalizeStyles(s[STYLES_KEY]))).catch(() => {});
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && changes[STYLES_KEY]) setStore(normalizeStyles(changes[STYLES_KEY].newValue));
    };
    chrome.storage.onChanged.addListener(onChange);
    return () => chrome.storage.onChanged.removeListener(onChange);
  }, []);
  const save = (next: StyleStore) => {
    setStore(next);
    void chrome.storage.local.set({ [STYLES_KEY]: next });
  };
  return [store, save];
}

export function StyleFixesSection() {
  const [store, save] = useStyles();
  const [copied, setCopied] = useState('');
  const origins = Object.keys(store.sites).sort();

  const copy = async (id: string, css: string) => {
    try {
      await navigator.clipboard.writeText(css);
      setCopied(id);
    } catch {
      setCopied('');
    }
  };

  return (
    <div class="flex flex-col gap-4">
      <p class="m-0 text-[13px] text-fg-1">
        CSS your agent added to try a change without editing a site’s code. It is applied again on every page load of
        that site, kept on this computer, and limited to {MAX_CSS_BYTES / 1024} KB per site.
      </p>

      {origins.length === 0
        ? (
          <p id="styles-empty" class="hint m-0">
            No style fixes yet. Ask your agent to change how part of a page looks (“make this header 64 px tall”), and
            its CSS appears here — ready to copy, turn off or remove.
          </p>
        )
        : (
          <div id="styles-sites" class="flex flex-col gap-4">
            {origins.map((origin) => (
              <section key={origin} class="flex flex-col gap-2 rounded-xl border border-line bg-bg-0 p-3" data-style-origin={origin}>
                <header class="flex flex-wrap items-center justify-between gap-2">
                  <h3 class="panel-title m-0 min-w-0 truncate">{origin.replace(/^https?:\/\//, '')}</h3>
                  <span class="hint m-0">{siteStyleBytes(store, origin)} / {MAX_CSS_BYTES} bytes</span>
                </header>
                {store.sites[origin].map((fix) => (
                  <article key={fix.id} class="flex flex-col gap-2 border-t border-line pt-2" data-style-id={fix.id}>
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <span class="min-w-0 text-[13px] font-medium">{fix.label || 'Style fix'}</span>
                      <div class="flex items-center gap-1.5">
                        <button type="button" role="switch" aria-checked={fix.enabled ? 'true' : 'false'}
                          class="btn btn-ghost" data-style-toggle={fix.id}
                          onClick={() => save(setStyleEnabled(store, fix.id, !fix.enabled))}>
                          {fix.enabled ? 'On' : 'Off'}
                        </button>
                        <button type="button" class="btn btn-ghost" data-style-copy={fix.id} onClick={() => void copy(fix.id, fix.css)}>
                          {copied === fix.id ? 'Copied' : 'Copy CSS'}
                        </button>
                        <button type="button" class="btn btn-ghost" data-style-remove={fix.id} onClick={() => save(removeStyle(store, fix.id))}>
                          Remove
                        </button>
                      </div>
                    </div>
                    <pre class="m-0 max-h-40 overflow-auto rounded-lg border border-line bg-bg-1 p-2 text-[12px]"><code>{fix.css}</code></pre>
                    <p class="hint m-0">
                      {cssBytes(fix.css)} bytes{fix.enabled ? '' : ' · turned off, not applied'}
                    </p>
                  </article>
                ))}
              </section>
            ))}
          </div>
        )}
    </div>
  );
}
