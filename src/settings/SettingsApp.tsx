/**
 * BrowserZap settings, a page of its own (settings.html, the extension's options
 * page). The side panel's gear opens it. Everything is stored in this browser
 * profile (chrome.storage.local).
 *
 * Since 0.9 the page keeps every editable setting as a draft: permission
 * categories, site allowances, Reset to defaults, chat history, the profile
 * name and its other names, style fixes, the bridge port and a new pairing
 * token all wait for one Save (src/settings/draft.ts). The Save bar is always
 * on screen: Save and Discard are off until something changes. Actions that are
 * not settings keep their own button: Reconnect, Copy CSS, and the licence box's
 * Activate.
 *
 * Field ids (#port-input, #token-input, #profile-input, #profile-aliases-input,
 * #history-days, …) are kept from the old side-panel sheet. A pasted token is
 * held in page state until Save and never rendered back.
 */

import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { panelRequest, sendToBackground, useExtensionState } from '../sidepanel/api';
import { type DeviceInfo, type PlanInfo, PANEL_SESSION, connectionOf } from '../sidepanel/Header';
import { PERMISSIONS_KEY, type Permissions, normalizePermissions } from '../permissions/rules';
import {
  BRIDGE_PORT_KEY,
  DEFAULT_SETTINGS,
  HISTORY_DAYS_KEY,
  PROFILE_LABEL_KEY,
  STORAGE_KEYS,
  type SettingsValues,
  dirtySections,
  isDirty,
  normalizeBridgePort,
  normalizeHistoryDays,
  normalizeProfileLabel,
  rebaseDraft,
  valuesFromStorage,
} from './draft';
import { PermissionsSection } from './Permissions';
import { ProfileSearchSection } from './ProfileSearch';
import { StyleFixesSection } from './StyleFixes';
import { STYLES_KEY, normalizeStyles, type StyleStore } from '../styles/rules';
import { PROFILE_ALIASES_KEY, MAX_PROFILE_ALIAS_LENGTH, MAX_PROFILE_ALIASES, aliasText, normalizeAliases } from './aliases';

const SITE = 'https://browserzap.com';

const SECTIONS = [
  { id: 'general', label: 'General' },
  { id: 'permissions', label: 'Permissions' },
  { id: 'styles', label: 'Style fixes' },
  { id: 'plan', label: 'Plan' },
  { id: 'help', label: 'Help' },
  { id: 'advanced', label: 'Advanced' },
] as const;

function Card({ id, title, children }: { id: string; title: string; children: ComponentChildren }) {
  return (
    <section id={`section-${id}`} aria-labelledby={`heading-${id}`} class="settings-card scroll-mt-20 flex flex-col gap-4 rounded-2xl border border-line bg-bg-1 p-4 shadow-[0_1px_2px_#00000008] sm:p-5">
      <h2 id={`heading-${id}`} class="m-0 text-[15px] font-semibold tracking-[-0.01em]">{title}</h2>
      {children}
    </section>
  );
}

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: ComponentChildren; children: ComponentChildren }) {
  return (
    <div class="flex flex-col gap-1.5">
      <label for={htmlFor} class="meta font-medium">{label}</label>
      {children}
      {hint && <p class="hint leading-relaxed">{hint}</p>}
    </div>
  );
}

function ChangedMark({ changed }: { changed: boolean }) {
  if (!changed) return null;
  return (
    <>
      <span class="ml-1 inline-block size-1.5 rounded-full bg-accent align-middle" title="Unsaved changes" aria-hidden="true" />
      <span class="sr-only"> (unsaved changes)</span>
    </>
  );
}

function General({ connected, label, profileLabel, historyDays, profileDraft, aliasesDraft, onProfileChange, onAliasesChange, onHistoryChange }: {
  connected: boolean;
  label: string;
  profileLabel: string;
  historyDays: number;
  profileDraft: string;
  aliasesDraft: string;
  onProfileChange: (value: string) => void;
  onAliasesChange: (value: string) => void;
  onHistoryChange: (days: number) => void;
}) {
  // "Other names" (B1): one comma-separated field; the list is parsed on save,
  // so a half-typed name never reaches the bridge.
  const aliasCount = normalizeAliases(aliasesDraft).length;
  return (
    <>
      <p class="m-0 flex flex-wrap items-center gap-1.5 text-[13px]">
        <span class={`inline-block size-2 rounded-full ${connected ? 'bg-ok' : 'bg-fg-2'}`} aria-hidden="true" />
        <span>{connected ? 'Connected to your agent bridge' : label}</span>
        <span class="text-fg-2">· BrowserZap {chrome.runtime.getManifest().version}</span>
      </p>
      <Field label="Profile name" htmlFor="profile-input" hint={profileLabel
        ? `Agents see this profile as “${profileLabel}”. A name tells them which account is which when BrowserZap runs in several Chrome profiles.`
        : 'A name tells your agent which account is which when BrowserZap runs in several Chrome profiles.'}>
        <input type="text" id="profile-input" class="max-w-md" placeholder={profileLabel || 'e.g. Work'} maxLength={40} autocomplete="off"
          value={profileDraft} onInput={(e) => onProfileChange((e.target as HTMLInputElement).value)} />
      </Field>
      <Field label="Other names" htmlFor="profile-aliases-input"
        hint={`Something you might call this profile — “office”, “work laptop”. Your agent matches these too. Up to ${MAX_PROFILE_ALIASES} names, ${MAX_PROFILE_ALIAS_LENGTH} characters each, separated by commas${aliasCount > 1 ? ` (${aliasCount} names)` : ''}.`}>
        <input type="text" id="profile-aliases-input" class="max-w-md" placeholder="e.g. office, work laptop" autocomplete="off" spellcheck={false}
          maxLength={MAX_PROFILE_ALIASES * (MAX_PROFILE_ALIAS_LENGTH + 2)} value={aliasesDraft}
          onInput={(e) => onAliasesChange((e.target as HTMLInputElement).value)} />
      </Field>
      <Field label="Chat history" htmlFor="history-days" hint="Your conversation with the agent is kept on this computer, compressed, one file per tab. Never uploaded, and never a form value.">
        <select id="history-days" class="max-w-md" value={String(historyDays)} onChange={(e) => {
          onHistoryChange(normalizeHistoryDays((e.target as HTMLSelectElement).value));
        }}>
          <option value="7">Keep 7 days</option>
          <option value="30">Keep 30 days</option>
          <option value="0">Don't keep</option>
        </select>
      </Field>
    </>
  );
}

function Plan({ plan, device, onChanged }: { plan: PlanInfo | null; device: DeviceInfo | null; onChanged: () => void }) {
  const licence = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const isPro = plan?.plan === 'pro';
  return (
    <>
      <p class="m-0 flex items-center gap-2 text-[13px]">
        <span class="pill pill-ok">{isPro ? 'Pro' : 'Early access'}</span>
        <span>{isPro ? `Licence active${plan?.expiresAt ? ` until ${new Date(plan.expiresAt).toLocaleDateString()}` : ''}.` : 'Every feature is free.'}</span>
      </p>
      {!isPro && <p class="hint">Safety controls stay free forever. A paid plan may add advanced workflow features later, announced first on browserzap.com.</p>}
      <a class="text-[13px] font-medium text-accent" href={`${SITE}/ideas`} target="_blank" rel="noopener noreferrer">Vote on what comes next →</a>
      <details>
        <summary class="cursor-pointer text-[12px] text-fg-2">Have a licence key?</summary>
        <div class="mt-2 flex max-w-md flex-col gap-1.5">
          <p id="licence-status" class="hint">{[isPro ? (plan?.licenseId ?? '') : '', plan?.notice, plan?.reason, error].filter(Boolean).join(' ') || 'Paste a licence to activate it on this computer.'}</p>
          <div class="flex gap-1.5">
            <input ref={licence} type="password" id="licence-input" placeholder="browserzap-lic-1…" autocomplete="off" spellcheck={false} />
            <button id="licence-save-btn" class="btn" type="button" onClick={async () => {
              const value = licence.current?.value.trim() ?? '';
              if (!value) return;
              const reply = await panelRequest('licence_activate', { token: value });
              // Never mirror the token back into the DOM once it has been handed over.
              if (licence.current) licence.current.value = '';
              setError(reply.ok ? '' : reply.error?.message ?? 'That licence was not accepted.');
              onChanged();
            }}>Activate</button>
          </div>
          {isPro && <button id="licence-remove-btn" class="btn btn-ghost w-full" type="button" onClick={async () => { await panelRequest('licence_remove'); onChanged(); }}>Remove licence</button>}
          <p class="hint">Device <code id="device-id">{device?.short ?? '…'}</code></p>
        </div>
      </details>
    </>
  );
}

function Advanced({ port, onPort, token, onToken, onReconnect }: {
  port: number; onPort: (port: number) => void;
  token: string; onToken: (token: string) => void;
  onReconnect: () => void;
}) {
  const [paired, setPaired] = useState(false);
  const [portText, setPortText] = useState(String(port));
  useEffect(() => { setPortText(String(port)); }, [port]);
  useEffect(() => {
    // Say a token is configured without ever rendering its value.
    chrome.storage.local.get('bridgeToken').then((s) => setPaired(typeof s.bridgeToken === 'string' && s.bridgeToken !== '')).catch(() => {});
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && changes.bridgeToken) setPaired(typeof changes.bridgeToken.newValue === 'string' && changes.bridgeToken.newValue !== '');
    };
    chrome.storage.onChanged.addListener(onChange);
    return () => chrome.storage.onChanged.removeListener(onChange);
  }, []);
  const portValid = /^\d+$/.test(portText) && Number(portText) >= 1024 && Number(portText) <= 65535;
  return (
    <div class="flex max-w-md flex-col gap-4">
      <Field label="Pairing token" htmlFor="token-input" hint="Only needed when setup cannot run. Applied when you save; stored in this browser profile and never logged.">
        <input type="password" id="token-input" value={token} onInput={(e) => onToken((e.target as HTMLInputElement).value)}
          placeholder={paired ? 'paired — paste a new token to replace' : 'paste token'} autocomplete="off" spellcheck={false} />
      </Field>
      <Field label="Bridge port" htmlFor="port-input" hint={portValid ? 'Applied when you save; BrowserZap reconnects on the new port.' : 'A port from 1024 to 65535.'}>
        <input type="number" id="port-input" min={1024} max={65535} value={portText} aria-invalid={portValid ? 'false' : 'true'}
          onInput={(e) => {
            const text = (e.target as HTMLInputElement).value;
            setPortText(text);
            if (/^\d+$/.test(text) && Number(text) >= 1024 && Number(text) <= 65535) onPort(Number(text));
          }} />
      </Field>
      <button id="reconnect-btn" class="btn self-start" type="button" onClick={onReconnect}>Reconnect</button>
      <p class="hint">Not connecting? Run <code>browserzap doctor</code> in a terminal.</p>
    </div>
  );
}

function usePlan(): { plan: PlanInfo | null; device: DeviceInfo | null; refresh: () => void } {
  const [plan, setPlan] = useState<PlanInfo | null>(null);
  const [device, setDevice] = useState<DeviceInfo | null>(null);
  const refresh = () => {
    panelRequest('list').then((reply) => {
      setPlan((reply.data?.plan as PlanInfo | undefined) ?? null);
      setDevice((reply.data?.device as DeviceInfo | undefined) ?? null);
    }).catch(() => {});
  };
  useEffect(refresh, []);
  return { plan, device, refresh };
}

export function SettingsApp() {
  const state = useExtensionState();
  const { plan, device, refresh } = usePlan();
  const agents = (state?.sessions ?? []).filter((s) => s.id !== PANEL_SESSION).length;
  const connection = connectionOf(state, state?.bridgePort ?? 9334, agents);
  const [active, setActive] = useState<string>(SECTIONS[0].id);
  const [model, setModel] = useState<{ saved: SettingsValues; draft: SettingsValues }>({ saved: DEFAULT_SETTINGS, draft: DEFAULT_SETTINGS });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [savedNote, setSavedNote] = useState(false);
  /** A pasted pairing token: applied on Save, never stored in the draft or shown again. */
  const [pendingToken, setPendingToken] = useState('');

  // Load the saved values, then follow changes made elsewhere (an approval
  // card's "Always allow on this site", another settings tab). The subscription
  // starts after the first read, so a change that lands during the read cannot
  // be overwritten by the stale snapshot. A local draft is rebased, never wiped.
  useEffect(() => {
    let live = true;
    let stop = () => {};
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local' || !STORAGE_KEYS.some((key) => Object.hasOwn(changes, key))) return;
      setModel((current) => {
        const nextSaved: SettingsValues = {
          permissions: changes[PERMISSIONS_KEY] ? normalizePermissions(changes[PERMISSIONS_KEY].newValue) : current.saved.permissions,
          historyDays: changes[HISTORY_DAYS_KEY] ? normalizeHistoryDays(changes[HISTORY_DAYS_KEY].newValue) : current.saved.historyDays,
          profileLabel: changes[PROFILE_LABEL_KEY] ? normalizeProfileLabel(changes[PROFILE_LABEL_KEY].newValue) : current.saved.profileLabel,
          profileAliases: changes[PROFILE_ALIASES_KEY] ? aliasText(changes[PROFILE_ALIASES_KEY].newValue) : current.saved.profileAliases,
          styles: changes[STYLES_KEY] ? normalizeStyles(changes[STYLES_KEY].newValue) : current.saved.styles,
          bridgePort: changes[BRIDGE_PORT_KEY] ? normalizeBridgePort(changes[BRIDGE_PORT_KEY].newValue) : current.saved.bridgePort,
        };
        return { saved: nextSaved, draft: rebaseDraft(current.draft, current.saved, nextSaved) };
      });
    };
    chrome.storage.local.get([...STORAGE_KEYS]).then((stored) => {
      if (!live) return;
      const values = valuesFromStorage(stored);
      setModel((current) => (isDirty(current.draft, current.saved)
        // The person changed something before the read finished: keep it.
        ? { saved: values, draft: rebaseDraft(current.draft, current.saved, values) }
        : { saved: values, draft: values }));
      chrome.storage.onChanged.addListener(onChange);
      stop = () => chrome.storage.onChanged.removeListener(onChange);
    }).catch(() => {});
    return () => {
      live = false;
      stop();
    };
  }, []);

  const dirty = isDirty(model.draft, model.saved) || pendingToken.trim() !== '';
  const changed = new Set<string>(dirtySections(model.draft, model.saved));
  if (pendingToken.trim()) changed.add('advanced');

  // The draft is a dependency too: a change made while Save was writing leaves `dirty` true across the save, and the
  // "Saved" note must not stay up for it.
  useEffect(() => { if (dirty) setSavedNote(false); }, [dirty, model.draft]);

  // Closing, reloading or following a link with unsaved changes asks first.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError('');
    const target: SettingsValues = {
      permissions: normalizePermissions(model.draft.permissions),
      historyDays: normalizeHistoryDays(model.draft.historyDays),
      profileLabel: normalizeProfileLabel(model.draft.profileLabel),
      profileAliases: aliasText(model.draft.profileAliases),
      styles: normalizeStyles(model.draft.styles),
      bridgePort: normalizeBridgePort(model.draft.bridgePort),
    };
    try {
      const portChanged = target.bridgePort !== model.saved.bridgePort;
      await chrome.storage.local.set({ [PERMISSIONS_KEY]: target.permissions, [STYLES_KEY]: target.styles, [BRIDGE_PORT_KEY]: target.bridgePort });
      await sendToBackground('set_history_days', { days: target.historyDays });
      // The name and its other names travel together: the bridge stores both per
      // install and matches an alias as well as the label (B1).
      await sendToBackground('set_profile_label', { label: target.profileLabel, aliases: normalizeAliases(target.profileAliases) });
      const token = pendingToken.trim();
      if (token) await sendToBackground('set_token', { token });
      if (portChanged || token) {
        await sendToBackground('disconnect');
        await sendToBackground('connect', { port: target.bridgePort });
      }
      // Whatever the person changed while the save was writing (a Reset, an edit, a pasted token) is theirs: keep it as an
      // unsaved change on top of what was just saved, never overwrite it with the values that were submitted.
      const submitted = model.draft;
      setPendingToken((current) => (current.trim() === token ? '' : current));
      setModel((current) => ({ saved: target, draft: rebaseDraft(current.draft, submitted, target) }));
      setSavedNote(true);
    } catch {
      setSaveError('Could not save. Try again.');
    } finally {
      setSaving(false);
    }
  };

  const discard = () => {
    setSaveError('');
    setPendingToken('');
    setModel((current) => ({ saved: current.saved, draft: current.saved }));
  };

  const updatePermissions = (permissions: Permissions) => {
    setModel((current) => ({ ...current, draft: { ...current.draft, permissions } }));
  };
  const updateProfile = (profileLabel: string) => {
    setModel((current) => ({ ...current, draft: { ...current.draft, profileLabel } }));
  };
  const updateAliases = (profileAliases: string) => {
    setModel((current) => ({ ...current, draft: { ...current.draft, profileAliases } }));
  };
  const updateStyles = (styles: StyleStore) => {
    setModel((current) => ({ ...current, draft: { ...current.draft, styles } }));
  };
  const updatePort = (bridgePort: number) => {
    setModel((current) => ({ ...current, draft: { ...current.draft, bridgePort } }));
  };
  const reconnectNow = async () => {
    await sendToBackground('disconnect');
    await sendToBackground('connect', { port: model.saved.bridgePort });
  };
  const updateHistory = (historyDays: number) => {
    setModel((current) => ({ ...current, draft: { ...current.draft, historyDays } }));
  };

  // Highlight the section being read: the last one whose heading has passed the
  // top of the window (under the sticky header), and the last section once the
  // page is scrolled to the end, where short sections can never reach the top.
  // A section picked in the menu stays highlighted until the person scrolls.
  const picked = useRef<string | null>(null);
  useEffect(() => {
    const update = () => {
      if (picked.current) return;
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      if (atEnd) {
        setActive(SECTIONS[SECTIONS.length - 1].id);
        return;
      }
      const line = (document.querySelector('header')?.getBoundingClientRect().bottom ?? 0) + 24;
      let current: string = SECTIONS[0].id;
      for (const section of SECTIONS) {
        const el = document.getElementById(`section-${section.id}`);
        if (el && el.getBoundingClientRect().top <= line) current = section.id;
      }
      setActive(current);
    };
    const release = () => { picked.current = null; };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    for (const kind of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) window.addEventListener(kind, release, { passive: true });
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      for (const kind of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) window.removeEventListener(kind, release);
    };
  }, []);
  const pick = (id: string) => {
    // Set after the click's own pointerdown has released any earlier pick.
    setTimeout(() => { picked.current = id; setActive(id); }, 0);
  };

  return (
    <div id="settings-page" class="min-h-screen bg-bg-0 pb-24">
      <header class="sticky top-0 z-10 border-b border-line bg-bg-1/95 backdrop-blur">
        <div class="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3">
          <div class="flex min-w-0 items-center gap-2">
            <img src="logo.svg" width={24} height={24} alt="" class="size-6 shrink-0" />
            <h1 class="m-0 text-[16px] font-semibold">BrowserZap settings</h1>
          </div>
          <span id="status-badge" class={`flex items-center gap-1.5 truncate text-[12px] ${connection.ok ? 'text-ok' : 'text-fg-2'}`}>
            <span class={`inline-block size-2 shrink-0 rounded-full ${connection.ok ? 'bg-ok' : 'bg-fg-2'}`} aria-hidden="true" />
            {connection.label}
          </span>
        </div>
        <nav aria-label="Settings sections" class="mx-auto flex max-w-5xl gap-1 overflow-x-auto px-4 pb-2 md:hidden">
          {SECTIONS.map((s) => (
            <a key={s.id} href={`#section-${s.id}`} onClick={() => pick(s.id)} aria-current={active === s.id ? 'true' : 'false'}
              class={`shrink-0 rounded-full px-3 py-1 text-[12px] font-medium transition-colors ${active === s.id ? 'bg-accent/15 text-accent' : 'text-fg-2 hover:bg-bg-2 hover:text-fg-1'}`}>
              {s.label}
              <ChangedMark changed={changed.has(s.id)} />
            </a>
          ))}
        </nav>
      </header>

      <div class="mx-auto grid max-w-5xl gap-6 px-4 py-6 md:grid-cols-[180px_minmax(0,1fr)]">
        <nav aria-label="Settings sections" class="hidden md:block">
          <ul class="sticky top-24 m-0 flex list-none flex-col gap-0.5 p-0">
            {SECTIONS.map((s) => (
              <li key={s.id}>
                <a href={`#section-${s.id}`} onClick={() => pick(s.id)} aria-current={active === s.id ? 'true' : 'false'}
                  class={`block rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors ${active === s.id ? 'bg-accent/15 text-accent' : 'text-fg-1 hover:bg-bg-2'}`}>
                  {s.label}
                  <ChangedMark changed={changed.has(s.id)} />
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <main class="flex min-w-0 flex-col gap-5">
          <Card id="general" title="General">
            <General connected={connection.ok} label={connection.label} profileLabel={state?.profile?.label ?? model.saved.profileLabel}
              historyDays={model.draft.historyDays} profileDraft={model.draft.profileLabel} aliasesDraft={model.draft.profileAliases}
              onProfileChange={updateProfile} onAliasesChange={updateAliases} onHistoryChange={updateHistory} />
          </Card>
          <Card id="permissions" title="Permissions">
            <PermissionsSection permissions={model.draft.permissions} onChange={updatePermissions} />
            <ProfileSearchSection />
          </Card>
          <Card id="styles" title="Style fixes">
            <StyleFixesSection store={model.draft.styles} saved={model.saved.styles} onChange={updateStyles} />
          </Card>
          <Card id="plan" title="Plan">
            <Plan plan={plan} device={device} onChanged={refresh} />
          </Card>
          <Card id="help" title="Help">
            <ul class="m-0 flex list-none flex-col gap-1.5 p-0 text-[13px]">
              <li><a class="text-accent" href={`${SITE}/docs`} target="_blank" rel="noopener noreferrer">Setup guide</a></li>
              <li><a class="text-accent" href={`${SITE}/docs/troubleshooting`} target="_blank" rel="noopener noreferrer">Troubleshooting</a></li>
              <li><a class="text-accent" href="mailto:hello@browserzap.com?subject=BrowserZap%20feedback">Send feedback</a></li>
            </ul>
          </Card>
          <Card id="advanced" title="Advanced">
            <Advanced port={model.draft.bridgePort} onPort={updatePort} token={pendingToken} onToken={setPendingToken} onReconnect={() => void reconnectNow()} />
          </Card>
        </main>
      </div>

      <div id="settings-save-bar" class={`save-bar fixed inset-x-0 bottom-0 z-20 border-t px-4 py-3 backdrop-blur ${dirty ? 'border-accent/40 bg-bg-1/95' : 'border-line bg-bg-1/90'}`}
        role="region" aria-label="Save settings" data-dirty={dirty ? 'true' : 'false'}>
        <div class="mx-auto flex max-w-5xl flex-wrap items-center justify-end gap-x-3 gap-y-2">
          <p id="settings-save-status" class={`m-0 mr-auto text-[13px] ${dirty ? 'font-medium text-fg-0' : 'text-fg-2'}`} aria-live="polite">
            {dirty ? 'You have unsaved changes' : savedNote ? 'Saved' : 'All changes saved'}
          </p>
          {saveError && <span class="text-[12px] text-danger" role="alert">{saveError}</span>}
          <button id="settings-discard-btn" class="btn btn-ghost" type="button" onClick={discard} disabled={!dirty || saving}>Discard</button>
          <button id="settings-save-btn" class="btn btn-primary" type="button" onClick={save} disabled={!dirty || saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
  );
}
