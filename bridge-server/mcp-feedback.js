'use strict';

/**
 * BrowserZap — Comment mode batches and the side-panel chat (docs/COMMENT_MODE.md).
 *
 * feedback_list, feedback_get and feedback_wait, and the count of unread side-panel messages that every other result
 * mentions. It was the "Comment mode batches" part of mcp-server.js and moved here unchanged.
 *
 * State, one set per `createFeedbackTools` call: the running feedback_wait calls (woken by the bridge's
 * `feedback_new` event) and the unread count with the flags that say when the folder must be read again.
 */

const fs = require('fs');
const path = require('path');
const feedback = require('./feedback');
const { errorEnvelope, okEnvelope } = require('./executor');
const { FEEDBACK_WAIT_DEFAULT_MS, FEEDBACK_WAIT_MAX_MS, FEEDBACK_POLL_MS } = require('./limits');

/** The sentence that tells the agent the person is waiting for it to read something. */
function unreadFeedbackNote(waiting) {
  return `The person sent ${waiting} comment batch(es) or message(s) from the BrowserZap side panel: call feedback_get now and act on them.`;
}

/**
 * @param {object} options
 * @param {string} options.session this MCP server's session id
 * @param {(tabId: number) => void} options.updateChatTab
 * @param {(listening: boolean) => void} options.updateListening
 * @param {Map<unknown, { cancel: () => void }>} options.inflightByRequest JSON-RPC request id -> in-flight call
 * @param {*} options.log (event, fields) -> void
 */
function createFeedbackTools({ session: SESSION_ID, updateChatTab, updateListening, inflightByRequest, log }) {
  /** Running feedback_wait calls, woken by the bridge's feedback_new event; the folder poll stays as the fallback. */
  const feedbackWaiters = new Set();

  /**
   * Unread side-panel messages for this session, for the note every result carries (F17). The folder read (up to 50
   * batch files, synchronous) runs only when something may have changed: a feedback_new nudge, a new bridge session,
   * a count above zero (which a delivery elsewhere can lower), or a bridge that does not push (`trusted` false).
   * With nothing pending and a pushing bridge, a call costs no disk access.
   */
  const pendingFeedback = { count: 0, dirty: true, trusted: false };
  function pendingFeedbackCount() {
    if (!pendingFeedback.trusted || pendingFeedback.dirty || pendingFeedback.count > 0) {
      pendingFeedback.count = feedback.pendingCount({ session: SESSION_ID });
      pendingFeedback.dirty = false;
    }
    return pendingFeedback.count;
  }

  /** Inline images per feedback_get: enough to see every comment, small enough for any client. */
  const FEEDBACK_INLINE_IMAGES = 12;
  const FEEDBACK_INLINE_BYTES = 6 * 1024 * 1024;
  const MIME_BY_EXT = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

  function feedbackTool(traceId, toolName, args, options = {}) {
    if (toolName === 'feedback_list') {
      const batches = feedback.list({ includeDelivered: args.includeDelivered === true, session: SESSION_ID });
      const pending = batches.filter((b) => !b.delivered).length;
      return {
        env: okEnvelope(traceId, batches.length
          ? `${batches.length} comment batch(es)${pending ? `, ${pending} not yet read` : ''}.`
          : 'No comments from the person. They add them with Comment mode in the BrowserZap side panel.', { batches }),
        extra: [],
      };
    }
    const batch = feedback.get(args.id, { session: SESSION_ID, oldest: options.oldest === true });
    if (!batch) {
      return {
        env: args.id
          ? errorEnvelope(traceId, 'INVALID_ARGUMENT', `No comment batch "${args.id}".`, 'Call feedback_list to see the batches.')
          : okEnvelope(traceId, 'No unread comments from the person. They add them with Comment mode in the BrowserZap side panel, then press Send.', { batch: null }),
        extra: [],
      };
    }
    if (args.markDelivered !== false) feedback.markDelivered(batch.id);
    // Whoever read it answers in the tab it was written from (a reply with no tab would show in no panel at all).
    if (Number.isInteger(batch.tabId)) updateChatTab(batch.tabId);
    const extra = [];
    let images = 0;
    let bytes = 0;
    if (args.images !== false) {
      for (const c of batch.comments) {
        for (const file of [c.screenshot, ...c.attachments].filter(Boolean)) {
          if (images >= FEEDBACK_INLINE_IMAGES) break;
          try {
            const data = fs.readFileSync(file);
            if (bytes + data.length > FEEDBACK_INLINE_BYTES) continue;
            bytes += data.length;
            images += 1;
            extra.push({ type: 'text', text: `Comment ${c.n}: ${file === c.screenshot ? 'the element' : 'image the person attached'}` });
            extra.push({ type: 'image', data: data.toString('base64'), mimeType: MIME_BY_EXT[path.extname(file).slice(1)] ?? 'image/png' });
          } catch { /* pruned meanwhile: the path is still listed */ }
        }
      }
    }
    const pages = [...new Set(batch.comments.map((c) => c.page?.url).filter(Boolean))];
    const messages = batch.comments.filter((c) => c.kind === 'message').length;
    const pinned = batch.comments.length - messages;
    const what = [messages ? `${messages} message(s)` : '', pinned ? `${pinned} comment(s)` : ''].filter(Boolean).join(' and ');
    const where = pages.length === 0 ? '' : ` on ${pages.length === 1 ? pages[0] : `${pages.length} pages`}`;
    const env = okEnvelope(traceId, `${what} from the person${where}.`, { batch }, {});
    // The person reads the side panel, not the agent's terminal: an answer written anywhere else never reaches them.
    if (messages) {
      env.nextAction = 'The person is waiting in the BrowserZap side panel: put your answer there with chat_reply (Markdown is '
        + 'shown). Text you write in your own chat is not shown to them.';
    }
    return { env, extra };
  }

  /**
   * feedback_wait, the chat listener: returns the person's next message or note batch for this session (oldest
   * first, like feedback_get), or says nothing came within waitMs. A bounded poll of the local folder; the panel
   * shows "listening" meanwhile; a cancelled request stops at once.
   */
  async function feedbackWait(requestId, traceId, args, progress) {
    const waitMs = Math.min(Math.max(Number.isInteger(args.waitMs) ? args.waitMs : FEEDBACK_WAIT_DEFAULT_MS, 1000), FEEDBACK_WAIT_MAX_MS);
    const deadline = Date.now() + waitMs;
    let cancelled = false;
    let wake = null;
    inflightByRequest.set(requestId, { cancel() { cancelled = true; wake?.(); } });
    const nudge = () => wake?.();
    feedbackWaiters.add(nudge);
    updateListening(true);
    progress.heartbeat(() => 'Listening for the person in the BrowserZap side panel');
    try {
      while (!cancelled) {
        if (feedback.pendingCount({ session: SESSION_ID }) > 0) {
          return feedbackTool(traceId, 'feedback_get', { images: args.images }, { oldest: true });
        }
        const left = deadline - Date.now();
        if (left <= 0) break;
        // When the bridge pushes `feedback_new` events, widen the fallback disk poll so we don't re-read up to 50 JSON files twice a second.
        const pollMs = pendingFeedback.trusted ? Math.max(FEEDBACK_POLL_MS, 3000) : FEEDBACK_POLL_MS;
        const pause = feedback.wakeableDelay(Math.min(pollMs, left));
        wake = pause.wake;
        await pause.promise;
        wake = null;
      }
      const seconds = Math.round(waitMs / 1000);
      const env = okEnvelope(traceId,
        cancelled ? 'Stopped listening.' : `No message from the person in ${seconds} s.`,
        { batch: null, timedOut: !cancelled });
      if (!cancelled) env.nextAction = 'Call feedback_wait again to keep listening, or stop when the person is done.';
      return { env, extra: [] };
    } finally {
      inflightByRequest.delete(requestId);
      feedbackWaiters.delete(nudge);
      updateListening(false);
    }
  }

  /** session_started: the unread count may be trusted without reading the folder only when the bridge pushes. */
  function sessionStarted(pushes) {
    pendingFeedback.trusted = pushes;
    pendingFeedback.dirty = true;
  }

  /** The bridge's `feedback_new` push: read the folder on the next call and wake every waiting feedback_wait. */
  function feedbackNew() {
    pendingFeedback.dirty = true;
    if (feedbackWaiters.size) log('feedback_nudged', { waiting: feedbackWaiters.size });
    feedbackWaiters.forEach((wake) => wake());
  }

  /** The socket closed: nothing is pushed while disconnected, so the folder is read on every call again. */
  function disconnected() {
    pendingFeedback.trusted = false;
  }

  return { feedbackTool, feedbackWait, pendingFeedbackCount, sessionStarted, feedbackNew, disconnected };
}

module.exports = { createFeedbackTools, unreadFeedbackNote };
