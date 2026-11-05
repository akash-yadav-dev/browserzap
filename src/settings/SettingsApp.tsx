/**
 * BrowserZap settings, a page of its own (settings.html, the extension's options
 * page). The side panel's gear opens it. Everything is stored in this browser
 * profile (chrome.storage.local) and saved as soon as it changes.
 *
 * Field ids (#port-input, #token-input, #profile-input, #history-days, …) are
 * kept from the old side-panel sheet; the fields stay uncontrolled and are read
 * when their button is pressed.
 */

import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { panelRequest, sendToBackground, useExtensionState } from '../sidepanel/api';
import { type DeviceInfo, type PlanInfo, PANEL_SESSION, connectionOf } from '../sidepanel/Header';
import { PermissionsSection } from './Permissions';
import { StyleFixesSection } from './StyleFixes';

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
    <section id={`section-${id}`} aria-labelledby={`heading-${id}`} class="settings-card scroll-mt-20 flex flex-col gap-3 rounded-2xl border border-line bg-bg-1 p-4 sm:p-5">
      <h2 id={`heading-${id}`} class="m-0 text-[15px] font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: ComponentChildren; children: ComponentChildren }) {
  return (
    <div class="flex flex-col gap-1">
      <label for={htmlFor} class="meta font-medium">{label}</label>
      {children}
      {hint && <p class="hint">{hint}</p>}
    </div>
  );
}

function General({ connected, label, profileLabel }: { connected: boolean; label: string; profileLabel: string | null }) {
  const profile = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState('');
  const [historyDays, setHistoryDays] = useState(7);
  useEffect(() => {
    chrome.storage.local.get(['bz_profile_label', 'bz_history_days']).then((s) => {
      if (typeof s.bz_profile_label === 'string' && profile.current) profile.current.value = s.bz_profile_label;
      const days = Number(s.bz_history_days);
      if (Number.isFinite(days) && days >= 0) setHistoryDays(days);
    }).catch(() => {});
  }, []);
  const saveName = async () => {
    const value = profile.current?.value.trim() ?? '';
    await sendToBackground('set_profile_label', { label: value });
    setNote(value ? `Saved. Agents now see “${value}”.` : 'Name cleared. Agents see this profile by its number again.');
  };
  return (
    <>
      <p class="m-0 flex flex-wrap items-center gap-1.5 text-[13px]">
        <span class={`inline-block size-2 rounded-full ${connected ? 'bg-ok' : 'bg-fg-2'}`} aria-hidden="true" />
        <span>{connected ? 'Connected to your agent bridge' : label}</span>
        <span class="text-fg-2">· BrowserZap {chrome.runtime.getManifest().version}</span>
      </p>
      <Field label="Profile name" htmlFor="profile-input" hint={note || (profileLabel
        ? `Agents see this profile as “${profileLabel}”. A name tells them which account is which when BrowserZap runs in several Chrome profiles.`
        : 'A name tells your agent which account is which when BrowserZap runs in several Chrome profiles.')}>
        <div class="flex max-w-md gap-1.5">
          <input ref={profile} type="text" id="profile-input" placeholder={profileLabel ?? 'e.g. Work'} maxLength={40} autocomplete="off"
            onKeyDown={(e) => { if (e.key === 'Enter') void saveName(); }} />
          <button id="save-profile-btn" class="btn" type="button" onClick={saveName}>Save</button>
        </div>
      </Field>
      <Field label="Chat history" htmlFor="history-days" hint="Your conversation with the agent is kept on this computer, compressed, one file per tab. Never uploaded, and never a form value.">
        <select id="history-days" class="max-w-md" value={String(historyDays)} onChange={(e) => {
          const days = Number((e.target as HTMLSelectElement).value);
          setHistoryDays(days);
          void sendToBackground('set_history_days', { days });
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

function Advanced() {
  const token = useRef<HTMLInputElement>(null);
  const port = useRef<HTMLInputElement>(null);
  const [paired, setPaired] = useState(false);
  useEffect(() => {
    chrome.storage.local.get(['bridgePort', 'bridgeToken']).then((s) => {
      if (typeof s.bridgePort === 'number' && port.current) port.current.value = String(s.bridgePort);
      // Say a token is configured without ever rendering its value.
      if (typeof s.bridgeToken === 'string' && s.bridgeToken) setPaired(true);
    }).catch(() => {});
  }, []);
  const reconnect = async (p: number) => {
    await sendToBackground('disconnect');
    await sendToBackground('connect', { port: p });
  };
  return (
    <div class="flex max-w-md flex-col gap-3">
      <Field label="Pairing token" htmlFor="token-input" hint="Only needed when setup cannot run. Stored in this browser profile; never logged.">
        <div class="flex gap-1.5">
          <input ref={token} type="password" id="token-input" placeholder={paired ? 'paired — paste a new token to replace' : 'paste token'} autocomplete="off" spellcheck={false} />
          <button id="save-token-btn" class="btn" type="button" onClick={async () => {
            const value = token.current?.value.trim() ?? '';
            await sendToBackground('set_token', { token: value });
            if (token.current) token.current.value = '';
            setPaired(Boolean(value));
          }}>Save</button>
        </div>
      </Field>
      <Field label="Bridge port" htmlFor="port-input">
        <div class="flex gap-1.5">
          <input ref={port} type="number" id="port-input" min={1024} max={65535} defaultValue="9334" />
          <button id="save-port-btn" class="btn" type="button" onClick={async () => {
            const p = parseInt(port.current?.value ?? '', 10);
            if (p >= 1024 && p <= 65535) {
              await chrome.storage.local.set({ bridgePort: p });
              await reconnect(p);
            }
          }}>Save</button>
        </div>
      </Field>
      <button id="reconnect-btn" class="btn self-start" type="button" onClick={() => reconnect(parseInt(port.current?.value ?? '9334', 10))}>Reconnect</button>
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
  const connection = connectionOf(state, 9334, agents);
  const [active, setActive] = useState<string>(SECTIONS[0].id);

  // Highlight the section in view; a link jumps to it.
  useEffect(() => {
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (visible) setActive(visible.target.id.replace('section-', ''));
    }, { rootMargin: '-20% 0px -70% 0px' });
    for (const s of SECTIONS) {
      const el = document.getElementById(`section-${s.id}`);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, []);

  return (
    <div id="settings-page" class="min-h-screen bg-bg-0">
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
            <a key={s.id} href={`#section-${s.id}`} aria-current={active === s.id ? 'true' : 'false'}
              class={`shrink-0 rounded-full px-3 py-1 text-[12px] font-medium ${active === s.id ? 'bg-accent/15 text-accent' : 'text-fg-2'}`}>{s.label}</a>
          ))}
        </nav>
      </header>

      <div class="mx-auto grid max-w-5xl gap-6 px-4 py-6 md:grid-cols-[180px_minmax(0,1fr)]">
        <nav aria-label="Settings sections" class="hidden md:block">
          <ul class="sticky top-20 m-0 flex list-none flex-col gap-0.5 p-0">
            {SECTIONS.map((s) => (
              <li key={s.id}>
                <a href={`#section-${s.id}`} aria-current={active === s.id ? 'true' : 'false'}
                  class={`block rounded-lg px-3 py-1.5 text-[13px] font-medium ${active === s.id ? 'bg-accent/15 text-accent' : 'text-fg-1 hover:bg-bg-2'}`}>{s.label}</a>
              </li>
            ))}
          </ul>
        </nav>

        <main class="flex min-w-0 flex-col gap-5">
          <Card id="general" title="General">
            <General connected={connection.ok} label={connection.label} profileLabel={state?.profile?.label ?? null} />
          </Card>
          <Card id="permissions" title="Permissions">
            <PermissionsSection />
          </Card>
          <Card id="styles" title="Style fixes">
            <StyleFixesSection />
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
            <Advanced />
          </Card>
        </main>
      </div>
    </div>
  );
}
