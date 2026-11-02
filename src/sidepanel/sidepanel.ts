/**
 * Side panel UI — shows connection status, active sessions, and activity log.
 */

import type { ExtensionState, AgentSession, ControlMode, ActionLogEntry, CommentItem } from '../types/protocol';

// ─── DOM Elements ────────────────────────────────────────────────────────────

const statusBadge = document.getElementById('status-badge')!;
const statusDot = document.querySelector('.status-dot')!;
const statusMessage = document.getElementById('status-message')!;
const statusHint = document.getElementById('status-hint')!;
const portDisplay = document.getElementById('port-display')!;
const portInput = document.getElementById('port-input') as HTMLInputElement;
const savePortBtn = document.getElementById('save-port-btn')!;
const tokenInput = document.getElementById('token-input') as HTMLInputElement;
const saveTokenBtn = document.getElementById('save-token-btn')!;
const profileInput = document.getElementById('profile-input') as HTMLInputElement;
const saveProfileBtn = document.getElementById('save-profile-btn')!;
const pairingNotice = document.getElementById('pairing-notice')!;
const pairingSetup = document.getElementById('pairing-setup')!;
const pairingFallback = document.getElementById('pairing-fallback')!;
const conflictBanner = document.getElementById('conflict-banner')!;
const reconnectBtn = document.getElementById('reconnect-btn')!;
const sessionsContainer = document.getElementById('sessions-container')!;
const actionLog = document.getElementById('action-log')!;
const clearLogBtn = document.getElementById('clear-log-btn')!;
const planBadge = document.getElementById('plan-badge')!;
const licenceInput = document.getElementById('licence-input') as HTMLInputElement;
const licenceSaveBtn = document.getElementById('licence-save-btn')!;
const licenceRemoveBtn = document.getElementById('licence-remove-btn')!;
const licenceStatus = document.getElementById('licence-status')!;
const deviceIdEl = document.getElementById('device-id')!;
const workspaceTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-workspace-tab]'));
const settingsBtn = document.getElementById('settings-btn')!;
const settingsSheet = document.getElementById('settings-sheet')!;
const connectionPanel = document.getElementById('connection-panel')!;
const statusCommand = document.getElementById('status-command')!;
const statusCommandText = document.getElementById('status-command-text')!;
const statusCopyBtn = document.getElementById('status-copy-btn')!;
const activityEmpty = document.getElementById('activity-empty')!;
const starterCopied = document.getElementById('starter-copied')!;
const workspaceEl = document.getElementById('workspace')!;
const composerCommentBtn = document.getElementById('composer-comment-btn')!;
const composerCommentLabel = document.getElementById('composer-comment-label')!;
const composerRecordBtn = document.getElementById('composer-record-btn')!;

type Workspace = 'workflows' | 'comments' | 'activity';

function activateWorkspace(workspace: Workspace, moveFocus = false): void {
  for (const tab of workspaceTabs) {
    const active = tab.dataset.workspaceTab === workspace;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    const panel = document.getElementById(tab.getAttribute('aria-controls') ?? '');
    if (panel) panel.hidden = !active;
    if (active && moveFocus) tab.focus();
  }
}

const workspaceTablist = document.querySelector('[role="tablist"]');
workspaceTablist?.addEventListener('click', (event) => {
  const tab = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-workspace-tab]');
  if (tab?.dataset.workspaceTab) activateWorkspace(tab.dataset.workspaceTab as Workspace);
});
workspaceTablist?.addEventListener('keydown', (event) => {
  const keyEvent = event as KeyboardEvent;
  const current = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-workspace-tab]');
  if (!current) return;
  const currentIndex = workspaceTabs.indexOf(current);
  let nextIndex: number | null = null;
  if (keyEvent.key === 'ArrowRight') nextIndex = (currentIndex + 1) % workspaceTabs.length;
  if (keyEvent.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + workspaceTabs.length) % workspaceTabs.length;
  if (keyEvent.key === 'Home') nextIndex = 0;
  if (keyEvent.key === 'End') nextIndex = workspaceTabs.length - 1;
  if (nextIndex === null) return;
  event.preventDefault();
  const next = workspaceTabs[nextIndex];
  if (next?.dataset.workspaceTab) activateWorkspace(next.dataset.workspaceTab as Workspace, true);
});

// ─── Styles (Tailwind utilities; see sidepanel.css) ──────────────────────────

const BADGE = { on: 'truncate text-ok', off: 'truncate' };
const DOT_BASE = 'inline-block size-1.5 shrink-0 rounded-full';
/** .status-dot and connected/disconnected are test hooks; the colour comes from the utility. */
const DOT = { on: `status-dot connected ${DOT_BASE} bg-ok`, off: `status-dot disconnected ${DOT_BASE} bg-fg-2` };
const LOG_DOT: Record<string, string> = { success: 'bg-ok', error: 'bg-danger', pending: 'bg-warn animate-pulse motion-reduce:animate-none' };
const modeClass = (active: boolean) => (active ? 'active' : '');

// ─── State ───────────────────────────────────────────────────────────────────

let currentState: ExtensionState | null = null;

// ─── Background Communication ────────────────────────────────────────────────

function sendToBackground(type: string, data?: Record<string, unknown>): Promise<unknown> {
  return chrome.runtime.sendMessage({ source: 'sidepanel', type, ...data });
}

// Keep the background alive while the panel is open by cycling a port every
// 20s, so Chrome's inactivity timers on the port never tear it down.
const KEEPALIVE_REBUILD_MS = 20_000;

function openKeepalivePort(): void {
  const port = chrome.runtime.connect({ name: 'sidepanel-keepalive' });
  port.onDisconnect.addListener(() => {
    setTimeout(openKeepalivePort, 1000);
  });
  setTimeout(() => {
    try { port.disconnect(); } catch {}
  }, KEEPALIVE_REBUILD_MS);
}
openKeepalivePort();

chrome.runtime.onMessage.addListener((message) => {
  if (message.source === 'background' && message.type === 'state_update') {
    currentState = message.data as ExtensionState;
    render();
  }
});

// ─── Event Handlers ──────────────────────────────────────────────────────────

savePortBtn.addEventListener('click', async () => {
  const port = parseInt(portInput.value, 10);
  if (port >= 1024 && port <= 65535) {
    await chrome.storage.local.set({ bridgePort: port });
    portDisplay.textContent = String(port);
    await sendToBackground('disconnect');
    await sendToBackground('connect', { port });
  }
});

saveTokenBtn.addEventListener('click', async () => {
  const token = tokenInput.value.trim();
  await sendToBackground('set_token', { token });
  // Never mirror the token back into the DOM once it has been handed over.
  tokenInput.value = '';
  tokenInput.placeholder = token ? 'paired — paste a new token to replace' : 'paste token';
});

saveProfileBtn.addEventListener('click', async () => {
  await sendToBackground('set_profile_label', { label: profileInput.value });
});

licenceSaveBtn.addEventListener('click', async () => {
  const token = licenceInput.value.trim();
  if (!token) return;
  const reply = await panelRequest('licence_activate', { token });
  // Never mirror the token back into the DOM once it has been handed over.
  licenceInput.value = '';
  if (!reply.ok) {
    licenceStatus.textContent = reply.error?.message ?? 'That licence was not accepted.';
    return;
  }
  await refreshWorkflows();
});

licenceRemoveBtn.addEventListener('click', async () => {
  await panelRequest('licence_remove');
  await refreshWorkflows();
});

chrome.storage.local.get(['bz_profile_label']).then((s) => {
  if (typeof s.bz_profile_label === 'string') profileInput.value = s.bz_profile_label;
}).catch(() => {});

reconnectBtn.addEventListener('click', async () => {
  const port = parseInt(portInput.value, 10);
  await sendToBackground('disconnect');
  await sendToBackground('connect', { port });
});

/** Entries at or before this time are hidden; the log itself lives in the service worker. */
let logClearedAt = 0;

clearLogBtn.addEventListener('click', () => {
  logClearedAt = Date.now();
  logSignature = '';
  renderLog(currentState?.actionLog ?? []);
});

settingsBtn.addEventListener('click', () => {
  const open = settingsSheet.hidden;
  settingsSheet.hidden = !open;
  settingsBtn.setAttribute('aria-expanded', String(open));
});

statusCopyBtn.addEventListener('click', async () => {
  await navigator.clipboard.writeText(statusCommandText.textContent ?? '').catch(() => {});
  statusCopyBtn.textContent = 'Copied';
  setTimeout(() => { statusCopyBtn.textContent = 'Copy'; }, 1500);
});

// Starter prompts are for the person's agent, not for us: copy, never send.
activityEmpty.addEventListener('click', async (event) => {
  const starter = (event.target as HTMLElement).closest<HTMLButtonElement>('.starter');
  if (!starter) return;
  await navigator.clipboard.writeText(starter.dataset.prompt ?? '').catch(() => {});
  starterCopied.textContent = 'Copied. Paste it into your agent.';
  setTimeout(() => { starterCopied.textContent = ''; }, 2500);
});

composerCommentBtn.addEventListener('click', () => {
  activateWorkspace('comments');
  document.getElementById('cm-toggle-btn')!.click();
});

composerRecordBtn.addEventListener('click', () => {
  activateWorkspace('workflows');
  document.getElementById('wf-record-btn')!.click();
});

// Delegate clicks on session controls
sessionsContainer.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;

  // Mode buttons
  const modeBtn = target.closest('.mode-btn') as HTMLElement | null;
  if (modeBtn) {
    const sessionId = modeBtn.dataset.session!;
    const mode = modeBtn.dataset.mode as ControlMode;
    sendToBackground('set_control_mode', { sessionId, data: mode });
    return;
  }

  // Approve / deny a consequential action
  const approvalBtn = target.closest('.approval-btn') as HTMLElement | null;
  if (approvalBtn) {
    sendToBackground('decide_approval', {
      sessionId: approvalBtn.dataset.session!,
      approvalId: approvalBtn.dataset.approval!,
      approve: approvalBtn.dataset.decision === 'approve',
    });
    return;
  }

  // User done button
  const doneBtn = target.closest('.user-done-btn') as HTMLElement | null;
  if (doneBtn) {
    const sessionId = doneBtn.dataset.session!;
    const textarea = sessionsContainer.querySelector(`textarea[data-session="${CSS.escape(sessionId)}"]`) as HTMLTextAreaElement | null;
    const message = textarea?.value?.trim() || '';
    sendToBackground('set_control_mode', {
      sessionId,
      data: 'collaborative' as ControlMode,
      userMessage: message || undefined,
    });
    if (textarea) textarea.value = '';
  }
});

// ─── Render ──────────────────────────────────────────────────────────────────

function render(): void {
  if (!currentState) return;

  // Pairing state takes priority: without a token nothing else can work.
  const needsPairing = !currentState.paired || Boolean(currentState.authorizationError);
  (pairingNotice as HTMLElement).hidden = !needsPairing;

  // Connection status
  if (needsPairing) {
    // The native host is the normal path: one setup command, no token. The
    // paste field stays in Settings as the fallback for installs that cannot
    // register a host.
    const hostMissing = currentState.nativeHost === false;
    (pairingSetup as HTMLElement).hidden = false;
    (pairingFallback as HTMLElement).hidden = !hostMissing && !currentState.authorizationError;
    statusBadge.textContent = currentState.paired ? 'token rejected' : 'not paired';
    statusBadge.className = BADGE.off;
    statusDot.className = DOT.off;
    statusMessage.textContent = currentState.authorizationError
      ? 'The bridge rejected the saved pairing token'
      : 'Pair this extension with the bridge to begin';
    statusHint.textContent = hostMissing
      ? 'Run: npm install -g browserzap, then browserzap setup'
      : currentState.nativeHost === null
        ? 'Starting the bridge through the native host…'
        : 'The bridge only accepts authenticated connections from this machine.';
  } else if (currentState.versionError) {
    statusBadge.textContent = 'update needed';
    statusBadge.className = BADGE.off;
    statusDot.className = DOT.off;
    statusMessage.textContent = currentState.versionError;
    // "this bridge speaks protocol 2, the client sent 3": an older bridge is
    // still running from before an update; the files on disk are already new.
    const spoken = /bridge speaks protocol (\d+), the client sent (\d+)/.exec(currentState.versionError);
    statusHint.textContent = spoken && Number(spoken[1]) < Number(spoken[2])
      ? 'An older BrowserZap bridge is still running. Run: browserzap restart-bridge'
      : 'Update both parts: npm install -g browserzap@latest, browserzap setup, reload the extension, then browserzap restart-bridge';
  } else if (currentState.connected) {
    const count = agentSessions(currentState.sessions).length;
    // With several Chrome profiles connected, say which one this is.
    const profile = currentState.profile;
    const named = profile?.label && (profile.connected > 1 || !/^Profile \d+$/.test(profile.label)) ? ` · ${profile.label}` : '';
    statusBadge.textContent = (count > 0 ? `${count} agent${count > 1 ? 's' : ''} working` : 'Connected') + named;
    statusBadge.className = BADGE.on;
    statusBadge.title = profile && profile.connected > 1
      ? `${profile.connected} Chrome profiles are connected; agents choose one with browser_select_profile.`
      : '';
    statusDot.className = DOT.on;
    statusMessage.textContent = count > 0
      ? `${count} agent session${count > 1 ? 's' : ''} active`
      : 'Bridge connected, waiting for an agent';
    statusHint.textContent = '';
  } else if (currentState.conflictReason) {
    statusBadge.textContent = 'conflict';
    statusBadge.className = BADGE.off;
    statusDot.className = DOT.off;
    statusMessage.textContent = currentState.conflictReason;
    statusHint.textContent = 'Close the other browser, or disable its BrowserZap extension, to use this one.';
  } else {
    statusBadge.textContent = 'offline';
    statusBadge.className = BADGE.off;
    statusDot.className = DOT.off;
    if (currentState.nativeError === 'bridge_foreign') {
      // D-39: a bridge from another install (or a leftover) holds the port and rejects this one.
      statusMessage.textContent = 'Another BrowserZap bridge is using the port and will not pair with this install';
      statusHint.textContent = 'Run: browserzap restart-bridge, then press Reconnect under Settings';
    } else {
      statusMessage.innerHTML = `Waiting for the bridge on port <strong>${escapeHtml(portDisplay.textContent ?? '')}</strong>`;
      statusHint.textContent = 'It starts with your agent. Open Claude Code, Codex or Cursor; this panel connects by itself.';
    }
  }

  // One notice, only when the person has something to do or wait for.
  const healthy = currentState.connected && !needsPairing && !currentState.versionError;
  connectionPanel.hidden = healthy;
  const waiting = !needsPairing && !currentState.versionError && !currentState.conflictReason && !currentState.nativeError;
  connectionPanel.classList.toggle('notice-muted', waiting);
  // "Run: browserzap restart-bridge, then …" → a command the person can copy.
  const command = /Run: ([^,]+?)(?:,| then|$)/.exec(statusHint.textContent ?? '')?.[1]?.trim() ?? '';
  statusCommand.hidden = !command;
  statusCommandText.textContent = command;

  // The banner adds detail only; never repeat what the notice already says.
  const bannerText = currentState.authorizationError ?? currentState.versionError ?? currentState.conflictReason ?? '';
  const repeated = bannerText === statusMessage.textContent;
  (conflictBanner as HTMLElement).hidden = bannerText.length === 0 || repeated;
  conflictBanner.textContent = repeated ? '' : bannerText;

  // Sessions
  // The built-in workflow runner is not an agent: show it only when it needs the person.
  renderSessions(currentState.sessions.filter((s) => s.id !== PANEL_SESSION || (s.approvals ?? []).length > 0 || s.pendingUserAction));

  // Action log
  renderLog(currentState.actionLog);

  // Workflows: recording, current run
  renderWorkflows();
  renderComments();
}

/** The bridge's side-panel workflow runner (bridge-server/panel.js). */
const PANEL_SESSION = 'panel';
const agentSessions = (sessions: AgentSession[]) => sessions.filter((s) => s.id !== PANEL_SESSION);

let sessionsSignature = '';

function renderSessions(sessions: AgentSession[]): void {
  // State updates arrive many times a second while an agent works. Rebuild only
  // when something visible changed, so a half-typed hand-off note survives.
  const signature = JSON.stringify(sessions.map((s) => [s.id, s.name, s.controlMode, s.pendingUserAction ?? '', (s.approvals ?? []).map((a) => a.id)]));
  if (signature === sessionsSignature) return;
  sessionsSignature = signature;

  sessionsContainer.innerHTML = sessions.map((session) => {
    // Session ids and names come from the agent: escape everything.
    const sid = escapeHtml(session.id);
    const userActionHtml = session.pendingUserAction ? `
      <div class="user-action-alert chat-alert border border-warn/40 bg-warn/10">
        <h3 class="m-0 text-[12px] font-semibold">Your turn</h3>
        <p class="m-0">${escapeHtml(session.pendingUserAction)}</p>
        <textarea data-session="${sid}" placeholder="Tell the agent what you did (optional)" rows="2"></textarea>
        <button class="btn btn-primary w-full user-done-btn" data-session="${sid}">
          Done, hand back to the agent
        </button>
      </div>
    ` : '';

    const approvalsHtml = (session.approvals ?? []).map((approval) => `
      <div class="user-action-alert approval-alert chat-alert border border-accent/40 bg-accent/10">
        <h3 class="m-0 text-[12px] font-semibold">Approve this step?</h3>
        <p class="m-0">${escapeHtml(approval.summary)}</p>
        <p class="meta m-0">${escapeHtml(approval.risk.replace(/_/g, ' '))} · ${escapeHtml(approval.origin)}</p>
        <div class="flex gap-1.5">
          <button class="btn btn-primary approval-btn flex-1" data-session="${sid}" data-approval="${escapeHtml(approval.id)}" data-decision="approve">Approve once</button>
          <button class="btn approval-btn flex-1" data-session="${sid}" data-approval="${escapeHtml(approval.id)}" data-decision="deny">Deny</button>
        </div>
      </div>
    `).join('');

    const working = session.controlMode !== 'user';
    return `
      <section class="session-card">
        <div class="flex items-center justify-between gap-2">
          <span class="flex min-w-0 items-center gap-1.5">
            <span class="inline-block size-1.5 shrink-0 rounded-full ${working ? 'bg-ok animate-pulse motion-reduce:animate-none' : 'bg-fg-2'}"></span>
            <span class="truncate text-[12px] font-semibold" title="${sid}">${escapeHtml(session.name)}</span>
          </span>
          <span class="segmented" role="group" aria-label="Who controls this tab">
            <button class="mode-btn ${modeClass(session.controlMode === 'collaborative')}"
                    data-session="${sid}" data-mode="collaborative" title="You and the agent both act in the tab">Shared</button>
            <button class="mode-btn ${modeClass(session.controlMode === 'ai')}"
                    data-session="${sid}" data-mode="ai" title="The agent acts; your input in the tab is not expected">Agent</button>
            <button class="mode-btn ${modeClass(session.controlMode === 'user')}"
                    data-session="${sid}" data-mode="user" title="Take over: the agent waits until you hand back">Me</button>
          </span>
        </div>
        ${approvalsHtml}
        ${userActionHtml}
      </section>
    `;
  }).join('');
}

let logSignature = '';
const timeOf = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function renderLog(entries: ActionLogEntry[]): void {
  const recent = entries.filter((e) => e.timestamp > logClearedAt).slice(-60);
  activityEmpty.hidden = recent.length > 0;
  clearLogBtn.hidden = recent.length === 0;

  const last = recent[recent.length - 1];
  const signature = `${recent.length}:${last?.timestamp ?? 0}:${last?.status ?? ''}`;
  if (signature === logSignature) return;
  logSignature = signature;

  // Follow new steps only when the person is already at the bottom.
  const pinned = workspaceEl.scrollHeight - workspaceEl.scrollTop - workspaceEl.clientHeight < 48;
  const names = new Map((currentState?.sessions ?? []).map((s) => [s.id, s.name]));

  let html = '';
  let group: string | null = null;
  for (const entry of recent) {
    const details = entry.details
      ? `<div class="truncate text-[11px] text-fg-2" title="${escapeHtml(entry.details)}">${escapeHtml(entry.details)}</div>`
      : '';
    const time = escapeHtml(timeOf(entry.timestamp));
    if (entry.source === 'ai') {
      const key = entry.session ?? 'agent';
      if (key !== group) {
        if (group !== null) html += '</div>';
        const who = escapeHtml(names.get(key) ?? (entry.session ? `Agent ${entry.session.slice(0, 4)}` : 'Agent'));
        html += `<div class="msg-group"><div class="msg-author"><img src="logo.svg" width="14" height="14" alt="" class="size-3.5">${who}<span class="font-normal text-fg-2">${time}</span></div>`;
        group = key;
      }
      html += `
        <div class="log-entry log-source ai msg" title="${time}">
          <span class="log-status ${entry.status} mt-1.5 size-1.5 shrink-0 rounded-full ${LOG_DOT[entry.status] ?? 'bg-fg-2'}"></span>
          <div class="min-w-0 flex-1"><div class="break-words">${escapeHtml(entry.action)}</div>${details}</div>
        </div>`;
      continue;
    }
    if (group !== null) { html += '</div>'; group = null; }
    html += entry.source === 'user'
      ? `<div class="log-entry log-source user log-status ${entry.status} msg-user mt-2" title="${time}"><div class="min-w-0"><div class="break-words">${escapeHtml(entry.action)}</div>${entry.details ? `<div class="truncate text-[11px] opacity-70">${escapeHtml(entry.details)}</div>` : ''}</div></div>`
      : `<div class="log-entry log-source system log-status ${entry.status} msg-system ${entry.status === 'error' ? 'text-danger' : ''}" title="${time}">${escapeHtml(entry.action)}${entry.details ? ` · ${escapeHtml(entry.details)}` : ''}</div>`;
  }
  if (group !== null) html += '</div>';
  actionLog.innerHTML = html;

  if (pinned) workspaceEl.scrollTop = workspaceEl.scrollHeight;
}

/** Escapes for both text and attribute contexts (quotes included). */
function escapeHtml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ─── Workflows (Phase 9) ─────────────────────────────────────────────────────

interface WorkflowSummary { name: string; description?: string; version?: number; steps?: number; params?: string[]; origins?: string[]; broken?: string }
interface WorkflowDetail { name: string; params: Record<string, { description?: string; default?: string }> }
interface LastRun { at: string; ok: boolean; code: string | null; stoppedAt: number | null; completedSteps: number; totalSteps: number; summary: string }
interface PanelReply { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } }
interface PlanInfo {
  plan: 'free' | 'pro';
  status: string;
  licenseId: string | null;
  expiresAt: string | null;
  notice: string | null;
  reason: string | null;
}
interface DeviceInfo { short: string; createdAt: string | null }

const wfPanel = document.getElementById('workflows-panel')!;
const wfRecording = document.getElementById('wf-recording')!;
const wfRun = document.getElementById('wf-run')!;
const wfMessage = document.getElementById('wf-message')!;
const wfList = document.getElementById('wf-list')!;

let wfItems: WorkflowSummary[] = [];
let wfLastRuns: Record<string, LastRun> = {};
let wfOpenForm: { name: string; detail: WorkflowDetail } | null = null;
/** Values for the current run, kept only so "Continue" can resend them. Never stored. */
let wfRunParams: Record<string, string> = {};
let wfLastStatus = '';

const isSensitiveParam = (spec?: { description?: string }) => /is sensitive/.test(spec?.description ?? '');

function panelRequest(op: string, args: Record<string, unknown> = {}): Promise<PanelReply> {
  return sendToBackground('panel', { op, args }) as Promise<PanelReply>;
}

function wfSay(text: string, isError = false): void {
  wfMessage.textContent = text;
  wfMessage.classList.toggle('text-danger', isError);
}

async function refreshWorkflows(): Promise<void> {
  const reply = await panelRequest('list');
  if (!reply?.ok) {
    wfItems = [];
    wfSay(reply?.error?.message ?? 'Could not load workflows.', true);
  } else {
    wfItems = (reply.data?.workflows as WorkflowSummary[]) ?? [];
    wfLastRuns = (reply.data?.lastRuns as Record<string, LastRun>) ?? {};
    renderPlan(reply.data?.plan as PlanInfo | undefined, reply.data?.device as DeviceInfo | undefined);
    wfSay('');
  }
  renderWorkflowList();
}

/** Plan badge, licence line and the install identity the buyer quotes. */
function renderPlan(plan?: PlanInfo, device?: DeviceInfo): void {
  if (device?.short) deviceIdEl.textContent = device.short;
  if (!plan) return;

  const isPro = plan.plan === 'pro';
  planBadge.textContent = isPro ? 'pro' : 'free';
  planBadge.className = `pill ${isPro ? 'pill-ok' : 'pill-muted'}`;

  const first = isPro
    ? `Pro${plan.expiresAt ? ` until ${new Date(plan.expiresAt).toLocaleDateString()}` : ' — no expiry'}${plan.licenseId ? ` · ${plan.licenseId}` : ''}.`
    : 'Free plan — every browser tool and every safety control. No licence needed. Pro (bulk runs, history, reports) is coming soon.';
  // notice covers grace/expiry; reason covers a token bound to another device.
  licenceStatus.textContent = [first, plan.notice, plan.reason].filter(Boolean).join(' ');
  licenceRemoveBtn.hidden = !isPro;
}

function renderWorkflowList(): void {
  if (wfItems.length === 0) {
    wfList.innerHTML = '<div class="hint">No workflows yet. Press <b>Record</b>, do a task once in the current tab, then save it.</div>';
    return;
  }
  wfList.innerHTML = wfItems.map((wf) => {
    const name = escapeHtml(wf.name);
    if (wf.broken) return `<div class="card"><span class="break-words font-semibold">${name}</span><span class="meta">Cannot be used: ${escapeHtml(wf.broken)}</span></div>`;
    const last = wfLastRuns[wf.name];
    const lastHtml = last
      ? `<span class="pill ${last.ok ? 'pill-ok' : last.code === 'USER_ACTION_REQUIRED' ? 'pill-warn' : 'pill-bad'}">${last.ok ? 'last run ok' : escapeHtml((last.code ?? 'failed').toLowerCase().replace(/_/g, ' '))}</span>`
      : '<span class="pill pill-muted">never run</span>';
    const form = wfOpenForm?.name === wf.name ? renderParamForm(wfOpenForm.detail) : '';
    return `
      <div class="card">
        <div class="flex items-center justify-between gap-2"><span class="break-words font-semibold">${name}</span>${lastHtml}</div>
        ${wf.description ? `<span class="meta">${escapeHtml(wf.description)}</span>` : ''}
        <span class="meta">${wf.steps ?? 0} steps · ${escapeHtml((wf.origins ?? []).join(', '))}${last ? ` · ${escapeHtml(new Date(last.at).toLocaleString())}` : ''}</span>
        ${last && !last.ok ? `<span class="meta">${escapeHtml(last.summary)}</span>` : ''}
        ${form || `<div class="flex flex-wrap gap-1.5"><button class="btn btn-primary wf-open" data-name="${name}">Run…</button></div>`}
      </div>`;
  }).join('');
}

function renderParamForm(detail: WorkflowDetail): string {
  const name = escapeHtml(detail.name);
  const fields = Object.entries(detail.params ?? {}).map(([key, spec]) => {
    const k = escapeHtml(key);
    if (isSensitiveParam(spec)) {
      return `<label class="flex flex-col gap-0.5 meta">${k}<span class="meta">Sensitive: the run pauses and you type it yourself in the page.</span></label>`;
    }
    return `<label class="flex flex-col gap-0.5 meta">${escapeHtml(spec.description || key)}
      <input type="text" data-param="${k}" value="${escapeHtml(spec.default ?? '')}" autocomplete="off" spellcheck="false"></label>`;
  }).join('');
  const names = Object.entries(detail.params ?? {}).filter(([, spec]) => !isSensitiveParam(spec)).map(([key]) => key);
  // Pro: one run per row, unattended. The bridge parses the list and refuses it on the free plan.
  const many = names.length ? `
      <details class="wf-many">
        <summary class="meta cursor-pointer">Run for many (Pro)</summary>
        <div class="mt-1.5 flex flex-col gap-1.5">
          <label class="flex flex-col gap-0.5 meta">One row per run. First row: ${escapeHtml(names.join(','))}${names.length === 1 ? ' (or just one value per line)' : ''}
            <textarea class="wf-many-text h-24 font-mono" spellcheck="false" placeholder="${escapeHtml(names.join(','))}"></textarea></label>
          <span class="meta">Runs one after the other. A row that fails is reported and the next one runs.</span>
          <div class="flex flex-wrap gap-1.5"><button class="btn btn-primary wf-start-many" data-name="${name}">Run all</button></div>
        </div>
      </details>` : '';
  return `
    <div class="wf-form flex flex-col gap-1.5" data-name="${name}">
      ${fields || '<span class="meta">No values needed.</span>'}
      <div class="flex flex-wrap gap-1.5">
        <button class="btn btn-primary wf-start" data-name="${name}">Start</button>
        <button class="btn btn-ghost wf-close">Close</button>
      </div>
      ${many}
    </div>`;
}

function renderRecording(rec: ExtensionState['recording']): void {
  if (!rec) {
    wfRecording.innerHTML = '';
    return;
  }
  const steps = rec.steps.map((s, i) => `
    <li>${escapeHtml(s.label)}${s.sensitive ? '<span class="ml-1 text-[10px] font-bold text-accent" title="You type this yourself on every run">sensitive</span>' : ''}${s.ambiguous ? '<span class="ml-1 text-[10px] font-bold text-warn" title="This target is not unique; the run may stop here">check</span>' : ''}
      ${i > 0 ? `<button class="btn btn-ghost wf-remove ml-1 px-1 py-0 text-[10px]" data-index="${i}" title="Remove this step">✕</button>` : ''}</li>`).join('');
  if (!rec.stopped) {
    wfRecording.innerHTML = `
      <div class="card border-danger/40 bg-danger/10">
        <div class="flex items-center justify-between gap-2"><span class="break-words font-semibold"><span class="mr-1.5 inline-block size-2 animate-pulse rounded-full bg-danger motion-reduce:animate-none"></span>Recording</span><span class="meta">${rec.steps.length} steps</span></div>
        <span class="meta">Do the task in the tab as you normally would. Only your own clicks and typing are recorded.</span>
        <ol class="m-0 flex list-decimal flex-col gap-0.5 pl-4 text-[12px]">${steps}</ol>
        <div class="flex flex-wrap gap-1.5">
          <button class="btn btn-primary wf-rec-stop">Stop</button>
          <button class="btn btn-ghost wf-rec-discard">Discard</button>
        </div>
      </div>`;
    return;
  }
  wfRecording.innerHTML = `
    <div class="card border-accent/40 bg-accent/10">
      <div class="flex items-center justify-between gap-2"><span class="break-words font-semibold">Review and save</span><span class="meta">${rec.steps.length} steps</span></div>
      <ol class="m-0 flex list-decimal flex-col gap-0.5 pl-4 text-[12px]">${steps}</ol>
      <div class="wf-form flex flex-col gap-1.5">
        <label class="flex flex-col gap-0.5 meta">Name (lowercase letters, digits, - and _)<input type="text" id="wf-save-name" placeholder="e.g. enable-comments" autocomplete="off" spellcheck="false"></label>
        <label class="flex flex-col gap-0.5 meta">Description<input type="text" id="wf-save-desc" autocomplete="off"></label>
        <label class="flex flex-row items-center gap-1.5 meta"><input type="checkbox" id="wf-save-keep"> Keep what I typed as default values</label>
        <label class="flex flex-row items-center gap-1.5 meta"><input type="checkbox" id="wf-save-overwrite"> Replace a workflow with the same name</label>
        <div class="flex flex-wrap gap-1.5">
          <button class="btn btn-primary wf-rec-save">Save workflow</button>
          <button class="btn btn-ghost wf-rec-discard">Discard</button>
        </div>
      </div>
    </div>`;
}

function renderRun(run: ExtensionState['workflowRun']): void {
  if (!run) {
    wfRun.innerHTML = '';
    return;
  }
  const active = run.status === 'running' || run.status === 'awaiting_approval';
  const pill = run.status === 'completed' ? 'ok' : active || run.status === 'needs_user' ? 'wait' : 'bad';
  const steps = run.batch && !active ? '' : run.steps.map((s) => `<li>${s.ok ? '✓' : '✗'} ${escapeHtml(s.tool)}${s.ok ? '' : ` — ${escapeHtml(s.summary)}`}</li>`).join('');
  const batch = run.batch;
  const batchHtml = batch ? `
      <span class="meta">${active ? `Set ${batch.index + 1} of ${batch.total} · ` : ''}${batch.done} done${batch.failed ? ` · ${batch.failed} need attention` : ''}</span>
      ${batch.attention.length ? `<ul class="m-0 flex list-none flex-col gap-1 p-0 text-[12px]">${batch.attention.map((a) => `
        <li class="rounded-md border border-danger/30 bg-danger/5 px-2 py-1">
          <span class="font-semibold">${escapeHtml(a.label)}</span>: ${a.step ? `step ${a.step} (${escapeHtml(a.tool ?? '')}${a.target ? ` ${escapeHtml(a.target)}` : ''})` : 'did not start'} — ${escapeHtml((a.code ?? 'failed').toLowerCase().replace(/_/g, ' '))}${a.cause ? `, ${escapeHtml(a.cause.replace(/_/g, ' '))}` : ''}
          ${a.screenshot ? `<span class="block break-all meta" title="Saved on this computer">Screenshot: ${escapeHtml(a.screenshot)}</span>` : ''}
        </li>`).join('')}</ul>` : ''}
      ${batch.report ? `<span class="meta break-all">Report: ${escapeHtml(batch.report)}</span>` : ''}` : '';
  wfRun.innerHTML = `
    <div class="card border-accent/40 bg-accent/10">
      <div class="flex items-center justify-between gap-2"><span class="break-words font-semibold">${escapeHtml(run.workflow)}</span><span class="pill pill-${pill}">${escapeHtml(run.status.replace(/_/g, ' '))}</span></div>
      ${batch && !active ? '' : `<span class="meta">Step ${Math.min(run.stepIndex + 1, run.totalSteps)} of ${run.totalSteps}</span>`}
      ${batchHtml}
      <span class="meta">${escapeHtml(run.summary)}</span>
      ${run.status === 'awaiting_approval' ? '<span class="text-[12px] font-semibold">Approve or deny the step below, under "BrowserZap workflows".</span>' : ''}
      ${run.nextAction ? `<span class="text-[12px] font-semibold">${escapeHtml(run.nextAction)}</span>` : ''}
      ${steps ? `<ol class="m-0 flex list-decimal flex-col gap-0.5 pl-4 text-[12px]">${steps}</ol>` : ''}
      <div class="flex flex-wrap gap-1.5">
        ${active ? '<button class="btn btn-danger wf-cancel">Cancel run</button>' : ''}
        ${batch?.canRerun && !active ? '<button class="btn btn-primary wf-rerun-failed">Re-run failed</button>' : ''}
        ${run.canContinueFrom !== null && !active ? `<button class="btn btn-primary wf-continue" data-name="${escapeHtml(run.workflow)}" data-start="${run.canContinueFrom}">Continue</button>` : ''}
        ${!active ? '<button class="btn btn-ghost wf-dismiss">Dismiss</button>' : ''}
      </div>
    </div>`;
}

let wfRunDismissed = '';
let wfWasConnected = false;

function renderWorkflows(): void {
  // The list comes from the bridge: load it again whenever the bridge (re)connects.
  if (currentState?.connected && !wfWasConnected) refreshWorkflows();
  wfWasConnected = Boolean(currentState?.connected);
  const run = currentState?.workflowRun ?? null;
  renderRecording(currentState?.recording ?? null);
  renderRun(run && run.runId !== wfRunDismissed ? run : null);
  const status = run ? `${run.runId}:${run.status}` : '';
  if (status !== wfLastStatus) {
    const finished = run && !['running', 'awaiting_approval'].includes(run.status);
    wfLastStatus = status;
    if (finished) refreshWorkflows();
  }
}

wfPanel.addEventListener('click', async (event) => {
  const target = event.target as HTMLElement;
  const button = target.closest('button') as HTMLButtonElement | null;
  if (!button) return;

  if (button.id === 'wf-refresh-btn') return refreshWorkflows();

  if (button.id === 'wf-record-btn') {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const reply = await sendToBackground('record_start', { tabId: tab?.id }) as { ok: boolean; error?: string };
    wfSay(reply?.ok ? '' : reply?.error ?? 'Could not start recording.', !reply?.ok);
    return;
  }
  if (button.classList.contains('wf-rec-stop')) return void sendToBackground('record_stop');
  if (button.classList.contains('wf-rec-discard')) return void sendToBackground('record_discard');
  if (button.classList.contains('wf-remove')) return void sendToBackground('record_remove_step', { index: Number(button.dataset.index) });

  if (button.classList.contains('wf-rec-save')) {
    const name = (document.getElementById('wf-save-name') as HTMLInputElement).value.trim();
    const reply = await sendToBackground('record_save', {
      name,
      description: (document.getElementById('wf-save-desc') as HTMLInputElement).value.trim(),
      keepValues: (document.getElementById('wf-save-keep') as HTMLInputElement).checked,
      overwrite: (document.getElementById('wf-save-overwrite') as HTMLInputElement).checked,
    }) as PanelReply;
    wfSay(reply?.ok ? `Saved "${name}".` : reply?.error?.message ?? 'Could not save.', !reply?.ok);
    if (reply?.ok) refreshWorkflows();
    return;
  }

  if (button.classList.contains('wf-open')) {
    const reply = await panelRequest('get', { name: button.dataset.name });
    if (!reply?.ok) return wfSay(reply?.error?.message ?? 'Could not open the workflow.', true);
    wfOpenForm = { name: button.dataset.name!, detail: reply.data!.workflow as WorkflowDetail };
    return renderWorkflowList();
  }
  if (button.classList.contains('wf-close')) {
    wfOpenForm = null;
    return renderWorkflowList();
  }
  if (button.classList.contains('wf-start')) {
    const form = button.closest('.wf-form')!;
    const params: Record<string, string> = {};
    for (const [key, spec] of Object.entries(wfOpenForm?.detail.params ?? {})) {
      if (isSensitiveParam(spec)) params[key] = '';
    }
    form.querySelectorAll<HTMLInputElement>('input[data-param]').forEach((input) => { params[input.dataset.param!] = input.value; });
    wfRunParams = params;
    const reply = await panelRequest('run', { name: button.dataset.name, params });
    if (!reply?.ok) return wfSay(reply?.error?.message ?? 'Could not start the run.', true);
    wfSay('');
    wfRunDismissed = '';
    wfOpenForm = null;
    return renderWorkflowList();
  }
  if (button.classList.contains('wf-start-many')) {
    const text = (button.closest('.wf-form')!.querySelector('.wf-many-text') as HTMLTextAreaElement).value;
    const reply = await panelRequest('run_batch', { name: button.dataset.name, text });
    if (!reply?.ok) return wfSay(reply?.error?.message ?? 'Could not start the runs.', true);
    wfSay('');
    wfRunDismissed = '';
    wfOpenForm = null;
    return renderWorkflowList();
  }
  if (button.classList.contains('wf-rerun-failed')) {
    const reply = await panelRequest('rerun_failed');
    wfSay(reply?.ok ? '' : reply?.error?.message ?? 'Could not run the failed sets again.', !reply?.ok);
    if (reply?.ok) wfRunDismissed = '';
    return;
  }
  if (button.classList.contains('wf-continue')) {
    const reply = await panelRequest('continue', { name: button.dataset.name, params: wfRunParams, startAt: Number(button.dataset.start) });
    wfSay(reply?.ok ? '' : reply?.error?.message ?? 'Could not continue.', !reply?.ok);
    return;
  }
  if (button.classList.contains('wf-cancel')) return void panelRequest('cancel');
  if (button.classList.contains('wf-dismiss')) {
    wfRunDismissed = currentState?.workflowRun?.runId ?? '';
    wfRunParams = {};
    return renderWorkflows();
  }
});

// ─── Init ────────────────────────────────────────────────────────────────────

async function init(): Promise<void> {
  const stored = await chrome.storage.local.get(['bridgePort', 'bridgeToken']);
  if (typeof stored.bridgePort === 'number') {
    portInput.value = String(stored.bridgePort);
    portDisplay.textContent = String(stored.bridgePort);
  }
  if (typeof stored.bridgeToken === 'string' && stored.bridgeToken) {
    // Indicate a token is configured without ever rendering its value.
    tokenInput.placeholder = 'paired — paste a new token to replace';
  }

  refreshWorkflows();

  try {
    const state = await sendToBackground('get_state');
    if (state) {
      currentState = state as ExtensionState;
      render();
    }
  } catch {}
}

init();

// ─── Comment mode (docs/COMMENT_MODE.md) ─────────────────────────────────────

const cmPanel = document.getElementById('comments-panel')!;
const cmToggle = document.getElementById('cm-toggle-btn') as HTMLButtonElement;
const cmMessage = document.getElementById('cm-message')!;
const cmList = document.getElementById('cm-list')!;
const cmFooter = document.getElementById('cm-footer')!;
const cmSend = document.getElementById('cm-send-btn') as HTMLButtonElement;
const cmSent = document.getElementById('cm-sent')!;
const CM_INTRO = cmMessage.textContent ?? '';
let cmSignature = '';

function cmSay(text: string, isError = false): void {
  cmMessage.textContent = text || CM_INTRO;
  cmMessage.classList.toggle('text-danger', isError);
}

function commentWhere(c: CommentItem): string {
  const comp = c.component as { component?: string; source?: { file?: string; line?: number | null } | null } | null;
  const file = comp?.source?.file ? `${comp.source.file.split(/[\\/]/).slice(-2).join('/')}${comp.source.line ? `:${comp.source.line}` : ''}` : '';
  const what = c.info.name ? `${c.info.role ?? c.info.tag} "${c.info.name}"` : (c.info.role && c.info.role !== 'generic' ? c.info.role : c.info.tag ?? 'element');
  return [what, comp?.component ? `<${comp.component}>` : '', file].filter(Boolean).join(' · ');
}

function pageLabel(url: string): string {
  try {
    const u = new URL(url);
    return u.host + u.pathname;
  } catch {
    return '';
  }
}

function renderComments(): void {
  const state = currentState?.comments ?? { activeTabId: null, comments: [] };
  const on = state.activeTabId !== null;
  cmToggle.textContent = on ? 'Finish commenting' : 'Comment on this page';
  cmToggle.classList.toggle('btn-primary', on);
  composerCommentBtn.setAttribute('aria-pressed', String(on));
  composerCommentLabel.textContent = on ? 'Finish commenting' : 'Comment';
  (cmFooter as HTMLElement).hidden = state.comments.length === 0;
  cmSend.textContent = `Send ${state.comments.length} comment${state.comments.length === 1 ? '' : 's'} to agent`;
  cmSend.disabled = !currentState?.connected;
  // Text is edited in place: only rebuild when comments or images come and go.
  const signature = state.comments.map((c) => `${c.cid}:${c.n}:${c.attachments.length}:${c.screenshot ? 1 : 0}`).join('|');
  if (signature === cmSignature) return;
  cmSignature = signature;
  cmList.innerHTML = state.comments.map((c) => {
    const cid = escapeHtml(c.cid);
    const shots = [
      c.screenshot ? `<img src="data:image/png;base64,${c.screenshot}" alt="Screenshot of the element" class="max-h-28 max-w-full rounded border border-line object-contain">` : '',
      ...c.attachments.map((a, i) => `<span class="relative inline-block"><img src="data:${escapeHtml(a.mimeType)};base64,${a.data}" alt="Attached image ${i + 1}" class="max-h-20 max-w-[8rem] rounded border border-line object-contain"><button class="btn btn-ghost cm-detach absolute right-0 top-0 px-1 py-0 text-[10px]" data-cid="${cid}" data-index="${i}" title="Remove image">×</button></span>`),
    ].filter(Boolean).join('');
    return `<div class="card cm-item" data-cid="${cid}">
      <div class="flex items-start justify-between gap-2">
        <span class="flex items-center gap-1.5"><span class="pill pill-warn">${c.n}</span><span class="meta break-words">${escapeHtml(commentWhere(c))}</span></span>
        <button class="btn btn-ghost cm-delete px-1.5 py-0" data-cid="${cid}" title="Delete comment">Delete</button>
      </div>
      <textarea class="cm-text h-16" data-cid="${cid}" maxlength="2000" spellcheck="true">${escapeHtml(c.text)}</textarea>
      ${shots ? `<div class="flex flex-wrap items-start gap-1.5">${shots}</div>` : ''}
      <div class="flex items-center justify-between gap-2">
        <span class="meta truncate" title="${escapeHtml(c.page.url)}">${escapeHtml(pageLabel(c.page.url))}</span>
        ${c.attachments.length < 3 ? `<label class="btn btn-ghost cursor-pointer px-1.5 py-0">Add image<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" class="cm-file hidden" data-cid="${cid}"></label>` : ''}
      </div>
    </div>`;
  }).join('');
}

function readImage(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function attachImage(cid: string, file: Blob): Promise<void> {
  const reply = await sendToBackground('comment_attach', { cid, dataUrl: await readImage(file) }) as { ok: boolean; error?: string };
  cmSay(reply?.ok ? '' : reply?.error ?? 'Could not add the image.', !reply?.ok);
}

cmPanel.addEventListener('click', async (event) => {
  const button = (event.target as HTMLElement).closest('button') as HTMLButtonElement | null;
  if (!button) return;
  if (button.id === 'cm-toggle-btn') {
    (cmSent as HTMLElement).hidden = true;
    const active = currentState?.comments?.activeTabId;
    if (active !== null && active !== undefined) {
      await sendToBackground('comment_stop');
      cmSay('');
      return;
    }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const reply = await sendToBackground('comment_start', { tabId: tab?.id }) as { ok: boolean; error?: string };
    cmSay(reply?.ok ? 'Click an element on the page, write your note, press Save. Esc finishes.' : reply?.error ?? 'Could not start Comment mode.', !reply?.ok);
    return;
  }
  if (button.id === 'cm-send-btn') {
    cmSend.disabled = true;
    const reply = await sendToBackground('comment_send') as { ok: boolean; error?: string };
    cmSend.disabled = false;
    (cmSent as HTMLElement).hidden = !reply?.ok;
    cmSay(reply?.ok ? '' : reply?.error ?? 'Could not send the comments.', !reply?.ok);
    return;
  }
  if (button.id === 'cm-copy-btn') {
    await navigator.clipboard.writeText(document.getElementById('cm-prompt')!.textContent ?? '').catch(() => {});
    button.textContent = 'Copied';
    setTimeout(() => { button.textContent = 'Copy'; }, 1500);
    return;
  }
  if (button.id === 'cm-clear-btn') return void sendToBackground('comment_clear');
  if (button.classList.contains('cm-delete')) return void sendToBackground('comment_delete', { cid: button.dataset.cid });
  if (button.classList.contains('cm-detach')) return void sendToBackground('comment_detach', { cid: button.dataset.cid, index: Number(button.dataset.index) });
});

cmPanel.addEventListener('change', (event) => {
  const input = event.target as HTMLInputElement;
  if (input.classList.contains('cm-file') && input.files?.[0]) void attachImage(String(input.dataset.cid), input.files[0]);
});

// Edited text is saved when the field loses focus.
cmPanel.addEventListener('focusout', (event) => {
  const area = event.target as HTMLTextAreaElement;
  if (area.classList?.contains('cm-text')) void sendToBackground('comment_update', { cid: area.dataset.cid, text: area.value });
});

// Paste a screenshot straight into a comment's text box.
cmPanel.addEventListener('paste', (event) => {
  const area = event.target as HTMLTextAreaElement;
  if (!area.classList?.contains('cm-text')) return;
  const image = Array.from(event.clipboardData?.items ?? []).find((item) => item.type.startsWith('image/'))?.getAsFile();
  if (!image) return;
  event.preventDefault();
  void attachImage(String(area.dataset.cid), image);
});
