/**
 * Settings → Permissions: what the agent may do without asking (src/permissions/rules.ts).
 *
 * Since 0.9 the category/site choices are a draft: this component reports them
 * upward and the page writes them with one Save. Bypass mode (chrome.storage.session)
 * toggles immediately for the current browser session only.
 */

import { useEffect, useState } from 'preact/hooks';
import {
  CATEGORIES,
  CATEGORY_INFO,
  DEFAULT_PERMISSIONS,
  type PermissionCategory,
  type PermissionChoice,
  type Permissions,
  withCategory,
  withoutSite,
} from '../permissions/rules';
import { BYPASS_KEY, DEFAULT_BYPASS, type BypassState, isBypassActive, normalizeBypass } from '../permissions/bypass';
import { sendToBackground } from '../sidepanel/api';

const CHOICE_LABEL: Record<PermissionChoice, string> = { allow: 'Allow', ask: 'Ask', block: 'Block' };

function Choices({ category, value, onPick }: { category: PermissionCategory; value: PermissionChoice; onPick: (c: PermissionChoice) => void }) {
  const { label, choices } = CATEGORY_INFO[category];
  return (
    <div class="perm-choices inline-flex shrink-0 rounded-lg border border-line bg-bg-1 p-0.5" role="radiogroup" aria-label={label}>
      {choices.map((choice) => (
        <button key={choice} type="button" role="radio" aria-checked={value === choice ? 'true' : 'false'}
          data-category={category} data-choice={choice}
          class={`rounded-md px-3 py-1 text-[12px] font-medium transition-colors ${value === choice
            ? choice === 'block' ? 'bg-danger-soft text-danger' : choice === 'allow' ? 'bg-ok-soft text-ok' : 'bg-accent-soft text-accent'
            : 'text-fg-2 hover:bg-bg-2 hover:text-fg-1'}`}
          onClick={() => onPick(choice)}>
          {CHOICE_LABEL[choice]}
        </button>
      ))}
    </div>
  );
}

const BYPASS_DURATIONS: Array<{ value: string; label: string; ms: number | null }> = [
  { value: 'session', label: 'Until Chrome closes', ms: null },
  { value: '30m', label: '30 minutes', ms: 30 * 60_000 },
  { value: '2h', label: '2 hours', ms: 2 * 60 * 60_000 },
];

function BypassModeBox({ agentInBypass }: { agentInBypass: boolean }) {
  const [bypass, setBypass] = useState<BypassState>(DEFAULT_BYPASS);
  const [duration, setDuration] = useState<string>('session');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    chrome.storage?.session?.get(BYPASS_KEY).then((s) => {
      if (live) setBypass(normalizeBypass(s?.[BYPASS_KEY]));
    }).catch(() => {});
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'session' && changes[BYPASS_KEY]) setBypass(normalizeBypass(changes[BYPASS_KEY].newValue));
    };
    chrome.storage?.onChanged?.addListener(onChange);
    return () => {
      live = false;
      chrome.storage?.onChanged?.removeListener(onChange);
    };
  }, []);

  const active = isBypassActive(bypass);
  const apply = async (next: { enabled: boolean; durationMs?: number | null }) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await sendToBackground<{ ok?: boolean; bypass?: BypassState }>('set_bypass_mode', next);
      if (res?.bypass) setBypass(normalizeBypass(res.bypass));
    } finally {
      setBusy(false);
    }
  };
  const chosenMs = BYPASS_DURATIONS.find((d) => d.value === duration)?.ms ?? null;

  return (
    <div id="bypass-mode-card" class={`flex flex-col gap-3 rounded-xl border p-3.5 ${active ? 'border-warn-line bg-warn-soft' : 'border-line bg-bg-0'}`}>
      <div class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div class="min-w-0">
          <p class="m-0 flex items-center gap-2 text-[13px] font-semibold">
            Mode
            <span id="mode-pill" class={`pill ${active ? 'pill-warn' : 'pill-ok'}`}>{active ? 'Bypass mode' : 'Default mode'}</span>
          </p>
          <p class="hint m-0">
            {active
              ? 'Agents submit, delete, upload and type passwords without asking you. Payments still ask, card details are yours to type, and what you set to Block stays blocked.'
              : 'Agents ask you before they submit, delete or pay, and passwords are yours to type. Bypass mode skips all of that, except for payments, until Chrome closes or your timer ends. An agent can ask to start a task in bypass mode; only you can say yes.'}
          </p>
        </div>
        <button id="bypass-toggle-btn" type="button" disabled={busy}
          class={`btn shrink-0 ${active ? 'btn-danger' : 'btn-primary'}`}
          onClick={() => void apply(active
            ? { enabled: false }
            : { enabled: true, durationMs: chosenMs })}>
          {active ? 'Back to default mode' : 'Turn on bypass mode'}
        </button>
      </div>
      {agentInBypass && !active && (
        <div id="agent-bypass-note" class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warn-line bg-warn-soft px-3 py-2 text-[12px]">
          <span>An agent is working in bypass mode on its current task. You said yes when it started.</span>
          <button id="agent-bypass-off-btn" type="button" class="btn shrink-0" disabled={busy} onClick={() => void apply({ enabled: false })}>Back to default mode</button>
        </div>
      )}
      <div class="flex flex-wrap items-center gap-3 text-[12px]">
        <label for="bypass-duration" class="text-fg-2">Bypass mode lasts:</label>
        <select id="bypass-duration" class="w-auto" value={duration} disabled={active || busy}
          onChange={(e) => setDuration((e.target as HTMLSelectElement).value)}>
          {BYPASS_DURATIONS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
        </select>
        {active && bypass.expiresAt && (
          <span class="text-fg-2">Expires at {new Date(bypass.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
        )}
      </div>
    </div>
  );
}

export function PermissionsSection({ permissions, onChange, agentInBypass }: { permissions: Permissions; onChange: (next: Permissions) => void; agentInBypass: boolean }) {
  return (
    <div class="flex flex-col gap-5">
      <BypassModeBox agentInBypass={agentInBypass} />
      <p class="m-0 text-[13px] leading-relaxed text-fg-1">
        Typing, clicking and attaching files go ahead. A final action (submit, send, delete, pay) asks you first:
        <strong> Approve once</strong>, <strong>Deny</strong>, or <strong>Always allow on this site</strong>.
      </p>

      <ul id="perm-categories" class="m-0 flex list-none flex-col divide-y divide-line rounded-xl border border-line bg-bg-0 p-0">
        {CATEGORIES.map((category) => {
          const info = CATEGORY_INFO[category];
          return (
            <li key={category} class="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <div class="min-w-0">
                <p class="m-0 flex items-center gap-2 text-[13px] font-semibold">
                  {info.label}
                  <span class={`pill ${info.kind === 'commit' ? 'pill-warn' : 'pill-ok'}`}>{info.kind === 'commit' ? 'final' : 'preparation'}</span>
                </p>
                <p class="hint m-0">{info.examples}{category === 'payment' ? ' · always asks, can be blocked' : ''}</p>
              </div>
              <Choices category={category} value={permissions.categories[category]}
                onPick={(choice) => onChange(withCategory(permissions, category, choice))} />
            </li>
          );
        })}
      </ul>

      <div class="flex flex-col gap-2">
        <h3 class="panel-title m-0">Allowed on specific sites</h3>
        {permissions.sites.length === 0
          ? (
            <div id="perm-sites-empty" class="rounded-xl border border-dashed border-line bg-bg-0 p-3">
              <p class="m-0 text-[12px] text-fg-2">None yet. Choose <strong>Always allow on this site</strong> on an approval card to add one.</p>
            </div>
          )
          : (
            <ul id="perm-sites" class="m-0 flex list-none flex-col divide-y divide-line rounded-xl border border-line bg-bg-0 p-0">
              {permissions.sites.map((site) => (
                <li key={`${site.origin}|${site.category}`} class="flex items-center justify-between gap-3 p-3">
                  <span class="min-w-0">
                    <span class="block truncate text-[13px] font-medium">{site.origin.replace(/^https?:\/\//, '')}</span>
                    <span class="hint">{CATEGORY_INFO[site.category].label}</span>
                  </span>
                  <button type="button" class="btn btn-ghost perm-site-remove" data-origin={site.origin} data-category={site.category}
                    onClick={() => onChange(withoutSite(permissions, site.origin, site.category))}>Remove</button>
                </li>
              ))}
            </ul>
          )}
      </div>

      <div class="rounded-xl border border-line bg-bg-0 p-3">
        <p class="m-0 text-[13px] font-semibold">Always yours</p>
        <p class="hint m-0">Card and bank details: an agent never types them, in any mode. Passwords and one-time codes are yours too, except in bypass mode, where the agent can type the ones you gave it. When it is your turn, the page asks you: type, then press Done.</p>
      </div>

      <button id="perm-reset" type="button" class="btn btn-ghost self-start" onClick={() => onChange(DEFAULT_PERMISSIONS)}>Reset to defaults</button>
    </div>
  );
}
