/**
 * What the worker is told through chrome.runtime.onMessage: the page engine's reports (recording, Comment mode, and the
 * person's trusted clicks on Stop, Done and Approve once / Deny) and the side panel's requests. Every engine report is
 * re-checked here against the session that owns the tab (session.pause.id, the approval still pending for that session)
 * and the panel's requests only from this extension's own pages (SEC-M8). service-worker.ts registers the listener and
 * passes what lives there (the bridge, the panel features, the approvals, the two bridge settings written from the panel).
 * Moved out of service-worker.ts (audit phase 6f); behaviour unchanged.
 */

import { releaseDebugger } from '../actions/browser-actions';
import { resetViewport } from '../actions/emulation';
import { isValidPort, type WebSocketBridge } from '../bridge/websocket-bridge';
import { PROFILE_ALIASES_KEY, normalizeAliases } from '../settings/aliases';
import type { ControlMode, ExtensionState } from '../types/protocol';
import { readInstall } from '../utils/instance-id';
import { addLog } from './action-log';
import type { createApprovals } from './approvals';
import { setBypassMode } from './bypass';
import { answerQuestion, followSettings, readQuestion } from './session-mode';
import { broadcastState, broadcastTracker } from './broadcast';
import type { createCommentMode } from './comment-mode';
import { handBack, takeControl } from './handoff';
import { hideApproval, indicator } from './overlays';
import { saveControl, sessions } from './session-store';
import { adoptChatTab, giveTabToAgent, joinTabToSession } from './session-tabs';
import { persistShared, sharedTabs } from './tab-ownership';
import { appendTranscript, clearTranscript, readTranscript, setHistoryDays } from './transcripts';
import type { createWorkflowPanel } from './workflow-panel';

/** What lives in service-worker.ts and is read or written from here. The two panel features are read at call time. */
export interface RuntimeMessageKit {
  bridge: WebSocketBridge;
  getState: () => ExtensionState;
  approvals: ReturnType<typeof createApprovals>['approvals'];
  decideApproval: ReturnType<typeof createApprovals>['decideApproval'];
  readonly workflowPanel: ReturnType<typeof createWorkflowPanel> | null;
  readonly commentMode: ReturnType<typeof createCommentMode> | null;
  profileAliases: string[];
  authorizationError: string | null;
}

/** Whether a message came from a page of this extension (the side panel, Settings), not from a content script in a website. */
function isOwnExtensionPage(sender: chrome.runtime.MessageSender): boolean {
  return typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''));
}

export function handleRuntimeMessage(
  kit: RuntimeMessageKit,
  message: any,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void,
): boolean {
  const { bridge, getState, approvals, decideApproval, workflowPanel, commentMode } = kit;
  // The page engine runs in the top frame (frameId 0).
  const fromTopFrame = sender.id === chrome.runtime.id && (sender.frameId === undefined || sender.frameId === 0);
  // The page engine reports the person's own actions while recording; only
  // from our own extension, and only the recorded tab is listened to.
  if (fromTopFrame && message?.source === 'engine-recorder') {
    workflowPanel?.onRecorderMessage(message, sender.tab?.id);
    return false;
  }
  // Comment mode: the person saved a comment card, or pressed Escape to finish.
  // The engine sends only after a trusted click or key.
  if (fromTopFrame && message?.source === 'engine-comment') {
    void commentMode?.onEngine(message, sender.tab?.id);
    return false;
  }
  // The person pressed Stop on the page's own "agent in control" indicator.
  // The page engine forwards only a trusted click (a script's click has
  // isTrusted false), and only from the tab the session is acting on.
  if (fromTopFrame && message?.source === 'engine-control') {
    const tabId = sender.tab?.id;
    const session = tabId === undefined ? undefined : Array.from(sessions.values())
      .find((candidate) => candidate.activeTabId === tabId || candidate.ownedTabIds.has(tabId));
    if (message.type === 'stop' && session) {
      takeControl(session, 'Stopped from the page');
      addLog({ source: 'user', session: session.id, action: 'Stopped from the page', status: 'success' });
    }
    return false;
  }
  // The person pressed Done on the page's hand-off prompt. Same rules as Stop:
  // a trusted click only, from the tab of the session whose hand-off is open.
  // It hands control back on exactly the side panel's path.
  if (fromTopFrame && message?.source === 'engine-handoff') {
    const tabId = sender.tab?.id;
    const session = tabId === undefined ? undefined : Array.from(sessions.values())
      .find((candidate) => candidate.activeTabId === tabId || candidate.ownedTabIds.has(tabId));
    if (message.type === 'done' && session?.pause && !session.pause.done && session.pause.id === message.pauseId) {
      session.controlMode = 'collaborative';
      handBack(session, null);
      addLog({ source: 'user', session: session.id, action: 'Done on the page — control handed back', status: 'success' });
    }
    return false;
  }
  // The person pressed Approve once or Deny on the page's approval card. Same
  // rules as Stop and Done: a trusted click only, and the decision is re-checked
  // here — the approval must still be pending for the session that owns this tab.
  if (fromTopFrame && message?.source === 'engine-approval') {
    const tabId = sender.tab?.id;
    const approvalId = String(message.approvalId ?? '');
    const record = approvals.get(approvalId);
    const session = record ? sessions.get(record.sessionId) : undefined;
    const ownsTab = Boolean(session && tabId !== undefined && (session.activeTabId === tabId || session.ownedTabIds.has(tabId)));
    if (message.type === 'decide' && session && tabId !== undefined && record && ownsTab && record.status === 'pending') {
      decideApproval(session.id, approvalId, message.approve === true, message.remember === true);
      indicator(tabId, 'ringHide');
      hideApproval(tabId);
      // An expired request is removed undecided: nothing was approved or denied, so nothing is logged.
      if (approvals.has(approvalId)) {
        addLog({
          source: 'user',
          session: session.id,
          action: message.approve === true ? 'Approved on the page' : 'Denied on the page',
          details: record.summary,
          status: message.approve === true ? 'success' : 'error',
        });
      }
    }
    return false;
  }
  // Only our own side panel (or Settings) may drive control state. `sender.id` is also ours for the page engine, which
  // runs in web pages as a content script, so the sender must be one of this extension's own pages (SEC-M8). Not
  // `!sender.tab`: the panel and Settings are opened as tabs too (the options page, the E2E harness).
  if (sender.id !== chrome.runtime.id || message?.source !== 'sidepanel' || !isOwnExtensionPage(sender)) return false;

  if (['record_stop', 'record_discard', 'record_remove_step', 'record_save'].includes(message.type)
      && !workflowPanel?.ownsDraft(message.draftId)) {
    sendResponse({ ok: false, error: { code: 'INVALID_ARGUMENT', message: 'This recording has changed. Review the current draft.' } });
    return false;
  }

  switch (message.type) {
    case 'get_state':
      sendResponse(getState());
      // A panel that just read the whole state must not miss a later change back to an older value: the next
      // broadcast sends every key again (A16).
      broadcastTracker.reset();
      break;

    case 'connect':
      if (isValidPort(message.port)) bridge.setPort(message.port);
      bridge.connect();
      sendResponse({ ok: true });
      break;

    case 'set_profile_label': {
      // The person names this Chrome profile so an agent can tell "Work" from
      // "Personal" when both are connected (docs/MULTI_PROFILE.md) — and gives it
      // the other names an agent may match (B1). The name and the aliases are
      // sent together, so a rename keeps the aliases and an alias change keeps
      // the name. A message without `aliases` (an older page) keeps what is stored.
      const label = typeof message.label === 'string' ? message.label.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40) : '';
      const aliasesGiven = Array.isArray(message.aliases);
      readInstall(['bridgeToken', PROFILE_ALIASES_KEY])
        .then(async ({ instanceId, stored }) => {
          const aliases = aliasesGiven ? normalizeAliases(message.aliases) : normalizeAliases(stored[PROFILE_ALIASES_KEY]);
          kit.profileAliases = aliases;
          await chrome.storage.local.set({ bz_profile_label: label, [PROFILE_ALIASES_KEY]: aliases });
          bridge.setIdentity({
            browser: 'chrome', instanceId, token: typeof stored.bridgeToken === 'string' ? stored.bridgeToken : '',
            label: label || undefined, aliases,
          });
          bridge.send({ type: 'profile_update', label, aliases });
          if (bridge.profileInfo && label) bridge.profileInfo.label = label;
          addLog({ source: 'user', action: label ? `Profile named "${label}"` : 'Profile name cleared', status: 'success' });
          broadcastState();
          sendResponse({ ok: true });
        });
      return true;
    }

    case 'set_token': {
      // The user pastes the pairing token produced by
      //   npm run bridge -- --print-token
      // We store it and reconnect. The value is never logged and never echoed
      // back to the side panel.
      const token = typeof message.token === 'string' ? message.token.trim() : '';
      readInstall([]).then(async ({ instanceId }) => {
        await chrome.storage.local.set({ bridgeToken: token });
        const stored = await chrome.storage.local.get(['bz_profile_label', PROFILE_ALIASES_KEY]);
        kit.profileAliases = normalizeAliases(stored[PROFILE_ALIASES_KEY]);
        bridge.setIdentity({
          browser: 'chrome', instanceId, token,
          label: typeof stored.bz_profile_label === 'string' ? stored.bz_profile_label : undefined,
          aliases: kit.profileAliases,
        });
        kit.authorizationError = null;
        addLog({
          source: 'user',
          action: token ? 'Pairing token saved' : 'Pairing token cleared',
          status: 'success',
        });
        bridge.reconnect();
        broadcastState();
        sendResponse({ ok: true });
      });
      return true;
    }

    case 'disconnect':
      bridge.disconnect();
      sendResponse({ ok: true });
      break;

    case 'panel':
      workflowPanel?.request(String(message.op), (message.args ?? {}) as Record<string, unknown>).then(sendResponse);
      return true;

    case 'comment_start':
      commentMode?.start(Number(message.tabId)).then(sendResponse);
      return true;

    case 'comment_stop':
      commentMode?.stop().then(() => sendResponse({ ok: true }));
      return true;

    case 'comment_update':
      commentMode?.update(String(message.cid), String(message.text ?? '')).then(sendResponse);
      return true;

    case 'comment_delete':
      commentMode?.remove(String(message.cid)).then(sendResponse);
      return true;

    case 'comment_attach':
      commentMode?.attach(String(message.cid), String(message.dataUrl ?? '')).then(sendResponse);
      return true;

    case 'comment_detach':
      commentMode?.removeAttachment(String(message.cid), Number(message.index)).then(sendResponse);
      return true;

    case 'comment_clear':
      commentMode?.clear().then(() => sendResponse({ ok: true }));
      return true;

    case 'comment_send': {
      // Notes (and a question typed with them) go to the agent that owns the panel's tab.
      const tabId = Number(message.tabId);
      const typed = typeof message.text === 'string' ? message.text.trim().slice(0, 2000) : '';
      const question = typed
        ? { text: message.text, page: message.page && typeof message.page.url === 'string' ? { url: String(message.page.url), title: String(message.page.title ?? '') } : null }
        : null;
      void (async () => {
        const owner = await adoptChatTab(tabId);
        const reply = await commentMode?.send(owner?.id ?? null, question, Number.isInteger(tabId) ? tabId : null);
        if (reply?.ok && typed && Number.isInteger(tabId)) void appendTranscript(tabId, { t: Date.now(), kind: 'person', text: typed, session: owner?.id });
        sendResponse(reply);
      })();
      return true;
    }

    case 'join_tab': {
      // The panel asked which agent this tab is for (several are connected). Only the person can do this.
      const tabId = Number(message.tabId);
      const session = sessions.get(String(message.sessionId ?? ''));
      if (!Number.isInteger(tabId) || !session || session.id === 'panel') { sendResponse({ ok: false }); break; }
      void joinTabToSession(tabId, session).then((title) => sendResponse({ ok: title !== null, title }));
      return true;
    }

    case 'share_tab': {
      // "Let the agent use this tab" in that tab's side panel. Only the person can do this.
      const tabId = Number(message.tabId);
      if (!Number.isInteger(tabId)) { sendResponse({ ok: false }); break; }
      if (message.share === false) {
        sharedTabs.delete(tabId);
        persistShared();
        broadcastState();
        sendResponse({ ok: true });
        break;
      }
      sharedTabs.add(tabId);
      persistShared();
      void giveTabToAgent(tabId).then((moved) => {
        broadcastState();
        sendResponse({ ok: true, moved });
      });
      return true;
    }

    case 'send_message': {
      // The side panel's message box: the page the person is looking at gives the agent context, and the
      // message is addressed to the agent that owns the panel's tab (any agent when none does).
      const page = message.page && typeof message.page.url === 'string' ? { url: String(message.page.url), title: String(message.page.title ?? '') } : null;
      const tabId = Number(message.tabId);
      const typed = String(message.text ?? '').trim().slice(0, 2000);
      void (async () => {
        // Writing here is asking the agent to work here: the tab joins its session before the message is addressed.
        const owner = await adoptChatTab(tabId);
        const reply = await commentMode?.sendMessage(String(message.text ?? ''), page, owner?.id ?? null, Number.isInteger(tabId) ? tabId : null);
        // The person's own words belong in the tab's conversation too, not only in the panel that typed them.
        if (reply?.ok && typed && Number.isInteger(tabId)) void appendTranscript(tabId, { t: Date.now(), kind: 'person', text: typed, session: owner?.id });
        sendResponse(reply);
      })();
      return true;
    }

    case 'get_transcript':
      readTranscript(Number(message.tabId)).then((entries) => sendResponse(entries));
      return true;

    case 'clear_transcript':
      clearTranscript(Number(message.tabId)).then(() => sendResponse({ ok: true }));
      return true;

    case 'set_history_days':
      setHistoryDays(Number(message.days)).then(() => sendResponse({ ok: true }));
      return true;

    case 'record_start':
      workflowPanel?.startRecording(Number(message.tabId)).then(sendResponse);
      return true;

    case 'record_stop':
      workflowPanel?.stopRecording().then(() => sendResponse({ ok: true }));
      return true;

    case 'record_discard':
      workflowPanel?.discardRecording();
      sendResponse({ ok: true });
      break;

    case 'record_remove_step':
      workflowPanel?.removeStep(Number(message.index));
      sendResponse({ ok: true });
      break;

    case 'record_save':
      workflowPanel?.saveRecording(String(message.name ?? ''), String(message.description ?? ''), message.keepValues === true, message.overwrite === true)
        .then(sendResponse);
      return true;

    case 'decide_approval': {
      decideApproval(String(message.sessionId), String(message.approvalId), message.approve === true, message.remember === true);
      // The decision ends the question; the ring and the page card go too.
      const waiting = sessions.get(String(message.sessionId));
      if (waiting?.activeTabId != null) {
        indicator(waiting.activeTabId, 'ringHide');
        hideApproval(waiting.activeTabId);
      }
      sendResponse({ ok: true });
      break;
    }

    case 'set_bypass_mode': {
      // Human-only toggle (Settings / Side Panel). Never reachable from the bridge, MCP tools or page scripts.
      setBypassMode({
        enabled: message.enabled === true,
        durationMs: typeof message.durationMs === 'number' ? message.durationMs : null,
      }).then((bypass) => {
        followSettings();
        addLog({
          source: 'user',
          action: bypass.enabled ? 'Bypass mode turned on' : 'Back to default mode',
          status: 'success',
        });
        broadcastState(true);
        sendResponse({ ok: true, bypass });
      }).catch(() => sendResponse({ ok: false }));
      return true;
    }

    // The small window that asks "Start in bypass mode?" (session-mode.ts): what it shows, and the person's answer.
    case 'mode_question':
      sendResponse(readQuestion(message.id));
      break;

    case 'mode_answer':
      sendResponse({ ok: answerQuestion(message.id, message.bypass === true) });
      break;

    // The side panel's "Viewing as … · Reset": back to the real window, without
    // waiting for the agent's next call or the end of the session.
    case 'viewport_reset': {
      const tabId = Number(message.tabId);
      if (!Number.isInteger(tabId)) { sendResponse({ ok: false }); break; }
      resetViewport(tabId, true)
        .then(({ held, complete }) => {
          if (held) releaseDebugger(tabId);
          return complete;
        })
        .catch(() => false)
        .then((ok) => {
          addLog({ source: 'user', action: ok ? 'Viewport reset' : 'Viewport reset incomplete', status: ok ? 'success' : 'error' });
          broadcastState();
          sendResponse({ ok });
        });
      return true;
    }

    case 'set_control_mode': {
      const sessionId = message.sessionId as string;
      const newMode = message.data as ControlMode;
      const session = typeof sessionId === 'string' ? sessions.get(sessionId) : undefined;
      if (!session || !['ai', 'user', 'collaborative'].includes(newMode)) { sendResponse({ ok: false }); break; }

      const oldMode = session.controlMode;
      session.controlMode = newMode;
      saveControl(session);

      // User handing back control: the same path the page's Done button takes.
      if (oldMode === 'user' && newMode !== 'user') {
        handBack(session, typeof message.userMessage === 'string' ? message.userMessage.slice(0, 500) : null);
      }

      // User taking control: stop anything this session is doing right now.
      if (newMode === 'user' && oldMode !== 'user') {
        takeControl(session, 'User took control');
      }

      addLog({ source: 'user', session: sessionId, action: `Control: ${newMode}`, status: 'success' });
      broadcastState();
      sendResponse({ ok: true });
      break;
    }
  }

  return false;
}
