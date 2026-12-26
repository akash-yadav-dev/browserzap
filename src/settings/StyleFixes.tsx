/** Settings → Style fixes: the CSS an agent saved for a site (src/styles/rules.ts, 0.9). */

import { useState } from 'preact/hooks';
import {
  MAX_CSS_BYTES,
  cssBytes,
  removeStyle,
  setStyleEnabled,
  siteStyleBytes,
  type StyleStore,
} from '../styles/rules';

/**
 * The draft's style fixes (src/settings/draft.ts): On/Off and Remove change the
 * draft, and nothing reaches a page until the page's Save. A removed fix stays
 * listed, struck through, until Save or Discard, so a mis-click is visible.
 */
export function StyleFixesSection({ store, saved, onChange }: { store: StyleStore; saved: StyleStore; onChange: (next: StyleStore) => void }) {
  const save = onChange;
  const removed = new Set(Object.values(saved.sites).flat().map((fix) => fix.id)
    .filter((id) => !Object.values(store.sites).flat().some((fix) => fix.id === id)));
  const shown: StyleStore = { ...store, sites: { ...store.sites } };
  for (const [origin, fixes] of Object.entries(saved.sites)) {
    const gone = fixes.filter((fix) => removed.has(fix.id));
    if (gone.length) shown.sites[origin] = [...(shown.sites[origin] ?? []), ...gone];
  }
  const [copied, setCopied] = useState('');
  const origins = Object.keys(shown.sites).sort();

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
                {shown.sites[origin].map((fix) => removed.has(fix.id) ? (
                  <article key={fix.id} class="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2 opacity-60" data-style-id={fix.id} data-style-removed="true">
                    <span class="min-w-0 text-[13px] line-through">{fix.label || 'Style fix'}</span>
                    <span class="hint m-0">Removed when you save</span>
                  </article>
                ) : (
                  <article key={fix.id} class="flex flex-col gap-2 border-t border-line pt-2" data-style-id={fix.id}>
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <span class="min-w-0 text-[13px] font-medium">{fix.label || 'Style fix'}</span>
                      <div class="flex items-center gap-1.5">
                        <button type="button" role="switch" aria-checked={fix.enabled ? 'true' : 'false'}
                          class="btn btn-ghost" data-style-toggle={fix.id} disabled={Boolean(fix.disabledReason)}
                          title={fix.disabledReason}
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
                      {cssBytes(fix.css)} bytes{fix.disabledReason ? ` · ${fix.disabledReason}` : fix.enabled ? '' : ' · turned off, not applied'}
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
