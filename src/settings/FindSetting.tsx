import { useState } from 'preact/hooks';

// Search labels only. Never index a profile name, a pasted token or site CSS.
const destinations = [
  ['Appearance', 'theme-choice', 'theme light dark automatic'],
  ['Profile name', 'profile-input', 'account'],
  ['Other names', 'profile-aliases-input', 'profile aliases'],
  ['Chat history', 'history-days', 'retention days messages'],
  ['Permissions', 'heading-permissions', 'sites approval ask allow block bypass profile search'],
  ['Style fixes', 'heading-styles', 'css appearance'],
  ['Help', 'heading-help', 'troubleshooting support docs feedback security'],
  ['Bridge port', 'port-input', 'connection advanced reconnect'],
  ['Pairing token', 'token-input', 'bridge connection advanced setup'],
] as const;

export function FindSetting() {
  const [query, setQuery] = useState('');
  const words = query.trim().toLowerCase().split(/\s+/);
  const results = destinations.filter(([label, , tags]) =>
    words.every(word => (label.toLowerCase() + ' ' + tags).includes(word)));
  function jump(id: string) {
    const target = document.getElementById(id);
    if (!target) return;
    setQuery('');
    const focus = target.querySelector<HTMLElement>('button[aria-checked="true"]') ?? target;
    if (focus.tagName === 'H2') focus.tabIndex = -1;
    focus.focus({ preventScroll: true });
    requestAnimationFrame(() => focus.scrollIntoView({ block: 'center' }));
  }
  return (
    <div role="search" class="flex flex-col gap-2">
      <input type="text" id="find-setting" aria-label="Find a setting" placeholder="Find a setting" autocomplete="off"
        value={query} onInput={event => setQuery(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.isComposing) return;
          if (event.key === 'Escape') setQuery('');
          if (event.key === 'Enter' && results.length) {
            event.preventDefault();
            jump(results[0][1]);
          }
        }} />
      {query.trim() && <div class="flex flex-wrap gap-1.5">
        <span role="status" class="hint w-full">{results.length ? `${results.length} matches` : 'No matching settings'}</span>
        {results.map(([label, id]) => <button type="button" key={id} class="btn" onClick={() => jump(id)}>{label}</button>)}
      </div>}
    </div>
  );
}
