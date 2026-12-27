#!/usr/bin/env node

/**
 * MCP Server for BrowserZap
 *
 * Connects to the bridge server as an agent client with its own session.
 * If no bridge is running, starts one.
 *
 * Derived from Open Browser Control (MIT, Copyright (c) 2026 smankoo) at commit
 * 4e6c262. BrowserZap changes:
 *   - the bridge connection authenticates with the per-install pairing secret
 *   - no arbitrary code execution tool exists
 *   - the tool surface is the task-level contract in docs/TOOL_CONTRACT.md:
 *     validated inputs, one result envelope, a fixed error taxonomy
 *   - structured logs on stderr that never contain tool arguments
 *   - MCP cancellation and per-call deadlines
 *
 * This file is the composition root: it builds the pieces below, wires them together and runs a tool call (callTool,
 * executeTool). The pieces, one file each, built by a factory that is given what it needs:
 *   mcp-bridge-link.js      the WebSocket to the bridge, session, bridge requests, goodbye
 *   mcp-auto-launch.js      start Chrome when no extension is connected
 *   mcp-profile-tools.js    browser_list/select_profile, _profile_info, _profile_probe; the remembered profile
 *   mcp-status.js           browser_status
 *   mcp-file-tools.js       downloads, saved HARs, file_upload checks
 *   mcp-feedback.js         feedback_list, feedback_get, feedback_wait
 *   mcp-workflow-tools.js   workflow_* tools, the recording, background runs
 *   mcp-composite-calls.js  form_fill, task_resume
 *   mcp-transport.js        JSON-RPC over stdio
 *
 * MCP config (stdio):
 *   {"command": "node", "args": ["<path>/bridge-server/index.js"]}
 */

'use strict';

const crypto = require('crypto');

const { DEFAULT_PORT, sanitizeSessionName } = require('./constants');
const { CALL_DEADLINE_MS, MAX_STREAM_MESSAGES, MAX_STORAGE_ITEMS } = require('./limits');
const { TOOL_BY_NAME, LOCAL_TOOLS, validateArguments, configuredProfile, toolsForProfile, publishedTools } = require('./tools');
const { planViewport } = require('./viewport');
const { errorEnvelope, executeStep, createActionClient } = require('./executor');
const { createSessionLog, describeArgs, describeResult } = require('./session-log');
const screenshots = require('./screenshots');
const downloads = require('./downloads');
// The first click or Enter needs the Downloads folder: look it up now, in the background (perf wave 2, B1).
downloads.prewarmDownloadDir();
const { createBridgeLink } = require('./mcp-bridge-link');
const { createAutoLaunch } = require('./mcp-auto-launch');
const { createProfileTools } = require('./mcp-profile-tools');
const { createStatusTool } = require('./mcp-status');
const { createDownloadTools, harJsonOf, saveHarFileAsync, MAX_INLINE_HAR_BYTES, checkUpload } = require('./mcp-file-tools');
const { createFeedbackTools, unreadFeedbackNote } = require('./mcp-feedback');
const { createWorkflowTools } = require('./mcp-workflow-tools');
const { createCompositeCalls } = require('./mcp-composite-calls');
const { createPersonWait } = require('./person-wait');
const { createStdioServer, createProgress, toolResult } = require('./mcp-transport');

const BRIDGE_PORT = parseInt(process.env.BROWSERZAP_BRIDGE_PORT || process.env.BRIDGE_PORT || String(DEFAULT_PORT), 10);
const SERVER_NAME = 'browserzap';
const { version: SERVER_VERSION } = require('../package.json');
const SESSION_ID = crypto.randomUUID().slice(0, 8);
let sessionName = `MCP-${SESSION_ID}`;
/** Transparent, value-free record of every call this session makes (docs/SESSION_LOG.md). */
const sessionLog = createSessionLog({ session: SESSION_ID, client: () => sessionName });

// Optional: always act in this Chrome profile (its name or id; docs/MULTI_PROFILE.md).
const PREFERRED_PROFILE = (process.env.BROWSERZAP_PROFILE || '').trim() || null;

// ─── Lean tool profile (BROWSERZAP_TOOLS, docs/reports/browserzap-tool-token-optimization.html §5) ────────────
// The whole tool list is re-sent on EVERY request, so a smaller list is a per-turn saving for the person.
// Resolved once at start: a list that changed mid-session would break prompt caching, and most clients read it once.
const TOOL_PROFILE = configuredProfile();
if (TOOL_PROFILE.error) process.stderr.write(`[browserzap] ${TOOL_PROFILE.error}\n`);
/** What `tools/list` answers with — never MCP_TOOLS itself: contract tests and workflow replay resolve through that. */
const VISIBLE_TOOLS = publishedTools(toolsForProfile({ name: TOOL_PROFILE.name }));

// Optional self-restriction: only act on these origins (comma-separated).
// Enforced by the extension for every page action and after every navigation.
const ALLOWED_ORIGINS = parseAllowedOrigins(process.env.BROWSERZAP_ALLOWED_ORIGINS);

function parseAllowedOrigins(raw) {
  if (!raw) return null;
  const origins = [];
  for (const part of raw.split(',')) {
    const value = part.trim();
    if (!value) continue;
    try {
      const url = new URL(value);
      if (url.protocol === 'http:' || url.protocol === 'https:') origins.push(url.origin);
    } catch {
      process.stderr.write(`[browserzap] ignoring invalid BROWSERZAP_ALLOWED_ORIGINS entry: ${value}\n`);
    }
  }
  return origins.length ? origins : null;
}

// Screenshots stay on this device, in the config folder, with retention
// (bridge-server/screenshots.js, docs/AUDIT.md AU-18). Old ones are pruned at start.
setImmediate(() => screenshots.prune());
// Written without blocking the event loop; the prune is throttled and runs after the result (F17, screenshots.js).
const saveScreenshot = (base64Data, format) => screenshots.saveAsync(base64Data, format);

// ─── Logging ─────────────────────────────────────────────────────────────────

/**
 * Structured stderr log. Tool arguments, page content, typed values and the
 * pairing secret never reach it — only names, codes, states and timings.
 */
function log(event, fields = {}) {
  const line = { ts: new Date().toISOString(), server: SERVER_NAME, session: SESSION_ID, event, ...fields };
  process.stderr.write(`${JSON.stringify(line)}\n`);
}

let traceSeq = 0;

/** JSON-RPC request id → in-flight action, for notifications/cancelled. */
const inflightByRequest = new Map();

/** Actions this session sends to the extension; results are matched by id (bridge-server/executor.js). */
const actions = createActionClient({
  session: SESSION_ID,
  ready: () => link.ensureSession(),
  send: (msg) => link.send(msg),
  deadlineMs: CALL_DEADLINE_MS,
  cancelMessage: 'Cancelled by the client.',
});
const startAction = (action, params, deadlineMs) => actions.start(action, params, deadlineMs);

// ─── The pieces ──────────────────────────────────────────────────────────────

// The hooks below name tool modules declared further down: they only run on bridge events, which start after
// ensureBridge() at the end of this file. Keep it so, or a hook would read a const before it exists.
const link = createBridgeLink({
  port: BRIDGE_PORT,
  session: SESSION_ID,
  serverVersion: SERVER_VERSION,
  preferredProfile: PREFERRED_PROFILE,
  getSessionName: () => sessionName,
  log,
  actions,
  hooks: {
    sessionStarted: (pushes, profiles) => {
      autoLaunchTools.sessionStarted(pushes, profiles);
      feedbackTools.sessionStarted(pushes);
      profileTools.resetBinding();
    },
    profilesChanged: (count) => autoLaunchTools.profilesChanged(count),
    feedbackNew: () => feedbackTools.feedbackNew(),
    userHandoff: () => workflowTools.userHandoff(),
    disconnected: () => {
      autoLaunchTools.disconnected();
      feedbackTools.disconnected();
    },
  },
});
const { ensureBridge, bridgeRequest, updateSessionName, updateListening, updateChatTab } = link;

const autoLaunchTools = createAutoLaunch({
  bridgeRequest,
  bindRememberedProfile: () => profileTools.bindRememberedProfile(),
  preferredProfile: PREFERRED_PROFILE,
  log,
});
const { ensureBrowserForCall } = autoLaunchTools;

const downloadTools = createDownloadTools();
const { downloadFolder, downloadWatch, noteDownloads, downloadsTool } = downloadTools;

const feedbackTools = createFeedbackTools({ session: SESSION_ID, updateChatTab, updateListening, inflightByRequest, log });
const { feedbackTool, feedbackWait, pendingFeedbackCount } = feedbackTools;

/** A call that needs the person waits for them (D-0.10-6). */
const waitForPerson = createPersonWait({ executeTool });

const workflowTools = createWorkflowTools({
  session: SESSION_ID,
  log,
  sessionLog,
  allowedOrigins: ALLOWED_ORIGINS,
  executeTool,
  waitForPerson,
  startAction,
  inflightByRequest,
  stdinClosed: () => stdinClosed,
  shutdown,
});
const { workflowTool, backgroundRuns, observe: observeRecording } = workflowTools;

const profileTools = createProfileTools({
  bridgeRequest,
  backgroundRuns,
  preferredProfile: PREFERRED_PROFILE,
  allowedOrigins: ALLOWED_ORIGINS,
  log,
});
const { profileTool } = profileTools;

const { statusTool, connectedExtensionVersion } = createStatusTool({
  link,
  autoLaunch: autoLaunchTools.autoLaunch,
  recording: workflowTools.recording,
  sessionLog,
  bindRememberedProfile: () => profileTools.bindRememberedProfile(),
  getProfileNotice: () => profileTools.notice(),
  startAction,
  allowedOrigins: ALLOWED_ORIGINS,
  toolProfile: TOOL_PROFILE,
  session: SESSION_ID,
  serverVersion: SERVER_VERSION,
});

const { formFillTool, resumeTool } = createCompositeCalls({
  executeTool,
  waitForPerson,
  nextTraceId: () => `${SESSION_ID}-t${++traceSeq}`,
  sessionLog,
  observeRecording,
  downloadFolder,
  downloadWatch,
  noteDownloads,
});

// ─── Tool calls ──────────────────────────────────────────────────────────────

/**
 * The bridge side of the bounds the extension enforces. `validateArguments`
 * already refuses a limit outside its schema, so this only fires for a caller
 * that skipped that check (a hand-written client, a future schema), and then it
 * clamps rather than forwarding a number the extension would silently shrink.
 * Each number comes from limits.js, the same place the tool schema and the
 * extension's own constant name.
 *
 * A `limit` is clamped because a smaller answer is still the answer that was
 * asked for. `page_request`'s `index` is deliberately not here: clamping it
 * would silently address a different request than the one named, so the schema
 * bound (and the extension's own TARGET_NOT_FOUND) is the only rule for it.
 */
const PAGE_LIMITS = {
  page_stream: { field: 'limit', min: 1, max: MAX_STREAM_MESSAGES },
  page_storage: { field: 'limit', min: 1, max: MAX_STORAGE_ITEMS },
};

/** The arguments with a page limit inside its bound. Returns the same object when nothing changes. */
function clampPageArguments(toolName, args) {
  const bound = Object.hasOwn(PAGE_LIMITS, toolName) ? PAGE_LIMITS[toolName] : null;
  if (!bound) return args;
  const value = args?.[bound.field];
  if (!Number.isInteger(value)) return args;
  const clamped = Math.min(Math.max(value, bound.min), bound.max);
  return clamped === value ? args : { ...args, [bound.field]: clamped };
}

async function callTool(requestId, toolName, args, progressToken) {
  const progress = createProgress(progressToken);
  try {
    return await callToolWith(progress, requestId, toolName, args);
  } finally {
    progress.stop();
  }
}

async function callToolWith(progress, requestId, toolName, args) {
  const started = Date.now();
  const traceId = `${SESSION_ID}-t${++traceSeq}`;
  const finish = (env, extraContent) => {
    // The person can message the agent from the side panel at any time; the
    // agent learns of it on its next call. browser_status says it itself.
    if (toolName !== 'browser_status' && !toolName.startsWith('feedback_') && typeof env.summary === 'string') {
      const waiting = pendingFeedbackCount();
      if (waiting) env.summary = `${env.summary} ${unreadFeedbackNote(waiting)}`;
    }
    // A remembered profile was bound for this call (B7): said once, in the result the agent reads next.
    if (profileTools.notice() && typeof env.summary === 'string') {
      env.summary = `${env.summary} ${profileTools.notice()}`;
      profileTools.clearNotice();
    }
    log('tool_call', {
      tool: toolName,
      traceId: env.traceId,
      ok: env.ok,
      state: env.state,
      code: env.error?.code,
      ms: Date.now() - started,
    });
    sessionLog.write({ kind: 'tool', tool: toolName, traceId: env.traceId, args: describeArgs(args), ...describeResult(env), ms: Date.now() - started });
    return toolResult(env, extraContent);
  };

  const tool = TOOL_BY_NAME.get(toolName);
  if (!tool) return null;

  const problem = validateArguments(tool, args);
  if (problem) return finish(errorEnvelope(traceId, 'INVALID_ARGUMENT', problem));
  // The cross-field rules (url XOR history, ignoreCache only with a reload, reset alone) live in
  // tools.js `CROSS_FIELD_RULES`, so a saved workflow step is checked by the same rule
  // (workflow-service.js checkStep) and nothing can reach the extension with a shape it refuses.

  // The device list and the "one mode per call" rule live in viewport.js. Checked
  // before anything reaches the browser, so a bad call never opens Chrome.
  let viewportPlan = null;
  if (toolName === 'page_viewport') {
    const planned = planViewport(args);
    if (!planned.ok) return finish(errorEnvelope(traceId, 'INVALID_ARGUMENT', planned.error));
    viewportPlan = planned.plan;
  }
  if (toolName === 'page_check' && Array.isArray(args.checks) && args.checks.length === 0) {
    return finish(errorEnvelope(traceId, 'INVALID_ARGUMENT', 'checks needs at least one check.'));
  }

  if (toolName === 'browser_set_session_name') {
    sessionName = sanitizeSessionName(args.name) ?? sessionName;
    updateSessionName(sessionName);
    return finish({
      ok: true, traceId, state: 'completed', summary: `Session name set to "${sessionName}".`, evidence: {}, nextAction: null, error: null,
    });
  }

  if (toolName === 'browser_status') return finish(await statusTool(traceId, args));

  if (toolName === 'browser_list_profiles' || toolName === 'browser_select_profile'
    || toolName === 'browser_profile_info' || toolName === 'browser_profile_probe') {
    return finish(await profileTool(traceId, toolName, args));
  }

  if (toolName === 'browser_downloads') return finish(await downloadsTool(traceId, args));

  if (toolName === 'feedback_list' || toolName === 'feedback_get') {
    const { env, extra } = feedbackTool(traceId, toolName, args);
    return finish(env, extra);
  }

  if (toolName === 'feedback_wait') {
    const { env, extra } = await feedbackWait(requestId, traceId, args, progress);
    return finish(env, extra);
  }

  if (LOCAL_TOOLS.has(toolName)) return finish(await workflowTool(requestId, traceId, toolName, args, progress));
  // A background run is driving this session's tab: reading is fine, acting would interleave with its steps.
  const running = backgroundRuns.active();
  if (running && !READ_WHILE_RUNNING.has(toolName)) {
    return finish(errorEnvelope(traceId, 'TAB_BUSY',
      `A background run of "${running.workflow}" (${running.runId}) is driving this session's tab.`,
      `Call workflow_status with runId "${running.runId}" to follow it, or with cancel: true to stop it first.`));
  }
  progress.heartbeat(() => toolName);

  // A call may now wait for Chrome to start; a cancel that arrives meanwhile
  // must stop it rather than be lost.
  const call = { cancelled: false, cancel: () => { call.cancelled = true; } };
  inflightByRequest.set(requestId, call);
  try {
    const notReady = await ensureBrowserForCall(traceId, progress, () => call.cancelled);
    if (notReady) return finish(notReady);
    if (call.cancelled) return finish(errorEnvelope(traceId, 'CANCELLED', 'Cancelled by the client.'));
    // Built from ordinary calls in this server (B6, B7): each step goes through executeTool like a call of its own.
    if (toolName === 'form_fill') return finish(await formFillTool(traceId, args, call, progress));
    if (toolName === 'task_resume') return finish(await resumeTool(traceId, args, call, progress));
    let toolArgs = args;
    if (toolName === 'file_upload') {
      const checked = checkUpload(traceId, args);
      if (checked.error) return finish(checked.error);
      toolArgs = checked.args;
    }
    // The resolved plan carries explicit metrics: the extension never keeps a
    // device list of its own.
    if (viewportPlan) {
      toolArgs = {
        device: viewportPlan.device,
        zoom: viewportPlan.zoom,
        reset: viewportPlan.reset === true,
        ...(viewportPlan.devices ? { sweep: viewportPlan.devices } : {}),
      };
    }
    // A download the agent starts is saved here, with no "Save as" dialog (dialogs.ts).
    if (toolName === 'element_click' || toolName === 'browser_press_key') toolArgs = { ...toolArgs, downloadDir: downloadFolder() };
    // A screenshot's format defaults to jpeg here, so the extension's bytes and the saved file's extension always
    // agree (screenshot_capture { format, fullPage }; src/actions/capture.ts screenshotFormat has the same
    // default, and fullPage needs no default because the extension reads `=== true`).
    if (toolName === 'screenshot_capture') toolArgs = { ...toolArgs, format: toolArgs.format === 'png' ? 'png' : 'jpeg' };
    // page_stream / page_storage / page_request: never forward a limit or an index past what the extension uses.
    toolArgs = clampPageArguments(toolName, toolArgs);
    // A click or Enter may start a download (downloadWatch: a folder watcher, or one directory read before and after).
    const watchDownloads = toolName === 'element_click' || toolName === 'browser_press_key';
    const downloadsBefore = watchDownloads ? downloadWatch.before() : null;
    // A cancel reaches the step in flight, also one that starts after it: a call that waits for the person is several.
    let step = null;
    call.cancel = () => { call.cancelled = true; step?.cancel(); };
    const execOptions = { onStart: (c) => { step = c; if (call.cancelled) c.cancel(); } };
    const { env, extra, byPerson } = await waitForPerson(await executeTool(toolName, toolArgs, execOptions), {
      tool: toolName, args: toolArgs, execOptions, cancelled: () => call.cancelled, progress, startedAt: started,
    });
    // D2/D3: a snapshot that hit its bound says what to do, and a first screenshot says what it left out.
    noteReadingOrder(toolName, env);
    if (downloadsBefore && env.ok) noteDownloads(env, downloadsBefore);
    // page_har: { save } or a HAR too big for an agent's context is written next to the screenshots, and the result
    // carries its path instead of the JSON (a 4 MB string would be cut off or refused by the client).
    if (toolName === 'page_har' && env.ok) {
      const json = harJsonOf(env);
      const tooBig = json !== null && Buffer.byteLength(json, 'utf8') > MAX_INLINE_HAR_BYTES;
      if (args.save === true || tooBig) {
        await saveHarFileAsync(env);
        if (env.harPath) {
          delete env.har;
          if (env.data) delete env.data.har;
          if (env.evidence) delete env.evidence.har;
          if (tooBig && args.save !== true) env.summary = `${env.summary ?? ''} Too large to return inline, so it was saved instead.`.trim();
          env.nextAction = `Open or hand on ${env.harPath}; it is deleted with the screenshots.`;
        }
      }
    }
    // What the person did themselves is not what these arguments say: such a call is never recorded.
    if (!byPerson) observeRecording(toolName, args, env);
    return finish(env, extra);
  } finally {
    inflightByRequest.delete(requestId);
  }
}

/**
 * An action the connected build does not know (an extension older than the tool
 * surface, src/actions/browser-actions.ts) comes back as `Unknown action: …`
 * with INVALID_ARGUMENT. Report that as `needs_user` naming the build, so the
 * person is told to update instead of the agent retrying a call that cannot
 * work. Same code, same `ok`, the call itself is not refused here.
 */
async function nameUnsupportedAction(env, toolName) {
  if (env.ok !== false || env.error?.code !== 'INVALID_ARGUMENT') return;
  if (typeof env.error.message !== 'string') return;
  // B11: an extension older than perf wave 1 refuses to close the main tab ("This is the session's main tab; it
  // stays open") and does not know `finish_task` (browser_close_tab { all: true }). The tool now ends the task in
  // both cases, so either answer means "update the extension", never "not possible".
  const closing = toolName === 'browser_close_tab';
  const oldMainTabRefusal = closing && env.error.message.startsWith('This is the session\'s main tab');
  if (!env.error.message.startsWith('Unknown action:') && !oldMainTabRefusal) return;
  const version = await connectedExtensionVersion();
  const what = closing ? 'closing the main tab or the whole session (ending the task)' : (toolName || 'this action');
  env.state = 'needs_user';
  env.summary = version
    ? `The BrowserZap extension (${version}) does not support ${what}; update the BrowserZap extension from chrome://extensions → Update to use it.`
    : `The BrowserZap extension does not support ${what} and did not report its version, which means it is older than 0.7.0; update it from chrome://extensions → Update.`;
  env.nextAction = 'Ask the user to update the BrowserZap extension. Chrome updates store extensions by itself; to update now open chrome://extensions → Update.';
}

/**
 * browser_close_tab { all: true } on an extension that cannot finish a task (the store 0.9.1 build; the bridge answers
 * its missing `finish_task` with UNSUPPORTED at once, REALBROWSER-FINDINGS F7). Close what that build CAN close with
 * actions it has: each tab its own browser_list_tabs calls `helper`, one browser_close_tab { tabId } at a time. That
 * build checks every tab belongs to this session's group, and refuses both calls while the person has control (a
 * hand-off), exactly as finish_task would. Main, shared and workspace tabs are never touched: that build cannot close
 * the main tab, and shared and workspace tabs are the person's. The result stays UNSUPPORTED / needs_user, because the
 * task did not finish: the main tab closes when the session ends, or with one call after the extension is updated.
 */
async function closeHelperTabsOnOlderExtension(refusal, { allowedOrigins, onStart }) {
  const version = typeof refusal.evidence?.extensionVersion === 'string' ? refusal.evidence.extensionVersion : null;
  const listed = await executeStep(startAction, 'browser_list_tabs', {}, { allowedOrigins, onStart });
  if (!listed.ok) return listed;
  const tabs = Array.isArray(listed.tabs) ? listed.tabs : [];
  const helpers = tabs.filter((t) => t && t.role === 'helper' && Number.isInteger(t.id));
  const closedTabIds = [];
  for (const tab of helpers) {
    const closed = await executeStep(startAction, 'browser_close_tab', { tabId: tab.id }, { allowedOrigins, onStart });
    if (closed.ok) closedTabIds.push(tab.id);
    // A cancel, a lost bridge or the person taking control stops here; what is closed stays closed.
    else if (['CANCELLED', 'BRIDGE_DISCONNECTED', 'USER_ACTION_REQUIRED', 'TIMEOUT'].includes(closed.error?.code)) break;
  }
  const keptTabIds = tabs.filter((t) => t && Number.isInteger(t.id) && t.role !== 'shared-available' && !closedTabIds.includes(t.id)).map((t) => t.id);
  const build = version ? `The BrowserZap extension in Chrome (${version})` : 'The BrowserZap extension in Chrome';
  const closedText = closedTabIds.length ? `Closed ${closedTabIds.length} helper tab(s). ` : '';
  const summary = `${closedText}${build} is too old to close the main tab or end the task, so ${keptTabIds.length} tab(s) of this session stay open until the session ends. Updating BrowserZap (chrome://extensions → Update) makes browser_close_tab { all: true } close them all.`;
  // The counts sit at the top level, where the current extension's answer puts them (C1); the copy in `evidence` is kept
  // for agents that read it there.
  const released = { finished: false, closed: closedTabIds.length, kept: keptTabIds.length, closedTabIds, keptTabIds };
  return {
    ok: false,
    traceId: refusal.traceId,
    state: 'needs_user',
    summary,
    ...released,
    evidence: { ...released, unsupportedAction: 'finish_task', extensionVersion: version },
    nextAction: 'Do not repeat this call: this extension build cannot close the main tab. Tell the user the extension needs an update; the tabs close when this session ends.',
    error: { code: 'UNSUPPORTED', message: summary },
  };
}

/**
 * Run one browser tool through the extension and build its envelope. Live
 * calls and workflow steps both come through here, so a replayed step gets
 * exactly the checks a live call gets. `allowedOrigins` narrows (never widens)
 * the server's allowlist.
 */
async function executeTool(toolName, args, { allowedOrigins = ALLOWED_ORIGINS, onStart } = {}) {
  let env = await executeStep(startAction, toolName, args, { allowedOrigins, onStart });
  if (toolName === 'browser_close_tab' && args?.all === true && env.error?.code === 'UNSUPPORTED'
    && env.evidence?.unsupportedAction === 'finish_task') {
    env = await closeHelperTabsOnOlderExtension(env, { allowedOrigins, onStart });
  }
  await nameUnsupportedAction(env, toolName);
  const extra = [];
  if (typeof env.screenshot === 'string') {
    const format = env.format || 'jpeg';
    env.screenshotPath = await saveScreenshot(env.screenshot, format);
    extra.push({ type: 'image', data: env.screenshot, mimeType: format === 'jpeg' ? 'image/jpeg' : 'image/png' });
    delete env.screenshot;
  }
  // page_viewport { sweep }: one screenshot per device in a single result. Each
  // is saved locally like screenshot_capture, and only its path stays in the
  // text envelope so the base64 is never duplicated.
  if (Array.isArray(env.screenshots)) {
    const valid = env.screenshots.filter((shot) => shot && typeof shot.data === 'string');
    const files = await Promise.all(valid.map((shot) => saveScreenshot(shot.data, shot.format === 'png' ? 'png' : 'jpeg')));
    const saved = [];
    for (let i = 0; i < valid.length; i += 1) {
      const shot = valid[i];
      const format = shot.format === 'png' ? 'png' : 'jpeg';
      const file = files[i];
      const device = typeof shot.device === 'string' ? shot.device : null;
      saved.push({ device, format, path: file });
      extra.push({ type: 'text', text: `${device ?? 'Screenshot'}: ${file}` });
      extra.push({ type: 'image', data: shot.data, mimeType: format === 'jpeg' ? 'image/jpeg' : 'image/png' });
    }
    env.screenshots = saved;
  }
  return { env, extra };
}

// ─── Reading the page instead of screenshotting it (0.9.1, D2/D3) ────────────

/**
 * The one sentence a first screenshot carries when no page_inspect has run yet (D3). Said once per session,
 * never after an inspect, and it never blocks the screenshot.
 */
const SCREENSHOT_NUDGE = 'page_inspect lists the controls by name and section; a screenshot shows only what is visible.';

/** Whether page_inspect has been called in this MCP session, and whether the screenshot nudge has been used. */
let pageInspected = false;
let screenshotNudged = false;

/** The page snapshot of a page_inspect result: its own key (payload.snapshot) or, on some builds, in evidence. */
function snapshotOf(env) {
  const direct = env?.snapshot;
  if (direct && typeof direct === 'object') return direct;
  const inEvidence = env?.evidence?.snapshot;
  return inEvidence && typeof inEvidence === 'object' ? inEvidence : null;
}

/** "snapshot truncated (150 of 900 elements)" — how many of how many the bound left out (D2). */
function truncationNote(snapshot) {
  const counts = snapshot?.counts ?? {};
  const returned = Number.isFinite(counts.returned) ? counts.returned : null;
  const total = [counts.inScope, counts.visible, counts.interactive].find((n) => Number.isFinite(n)) ?? null;
  const howMany = returned !== null && total !== null ? `${returned} of ${total} elements` : 'fewer elements than the page has';
  return `snapshot truncated (${howMany}): call page_inspect { within } for one section, or raise maxElements.`;
}

/**
 * D2 and D3 for one result. A truncated page_inspect lands here (its own nextAction, if any, stays first, so
 * an approval or a verification page is never overridden), and the first screenshot of a session taken before
 * any inspect gets one sentence saying what a snapshot would have given it.
 */
function noteReadingOrder(toolName, env) {
  if (toolName === 'page_inspect') {
    pageInspected = true;
    const snapshot = snapshotOf(env);
    if (snapshot?.limits?.truncated !== true) return;
    const note = truncationNote(snapshot);
    env.nextAction = typeof env.nextAction === 'string' && env.nextAction ? `${env.nextAction} ${note}` : note;
    return;
  }
  if (toolName === 'screenshot_capture' && !pageInspected && !screenshotNudged && typeof env.summary === 'string') {
    screenshotNudged = true;
    env.summary = `${env.summary} ${SCREENSHOT_NUDGE}`;
  }
}

/** Tools that only read, allowed while a background run drives the tab. */
const READ_WHILE_RUNNING = new Set(['browser_status', 'page_inspect', 'screenshot_capture', 'page_console', 'page_network', 'page_measure', 'page_check', 'browser_list_tabs', 'browser_list_profiles', 'chat_reply',
  // 0.9.1: reading a request, a stream, a HAR, matched styles or storage keys changes nothing, so it is safe beside a run.
  'page_request', 'page_stream', 'page_har', 'page_styles', 'page_storage']);

// ─── MCP JSON-RPC over stdio, exit ───────────────────────────────────────────

/** The client named itself in `initialize` (e.g. "claude-code", "cursor"): the session is named after it. */
function nameSession(named) {
  sessionName = named.slice(0, 80);
  profileTools.setClientName(sessionName);
  updateSessionName(sessionName);
}

createStdioServer({
  log,
  serverName: SERVER_NAME,
  serverVersion: SERVER_VERSION,
  toolProfile: TOOL_PROFILE,
  visibleTools: VISIBLE_TOOLS,
  inflightByRequest,
  callTool,
  nameSession,
  onStdinClosed,
});

let stdinClosed = false;

/**
 * Exit, saying goodbye first (mcp-bridge-link.js leave): the bridge then ends the session (and the extension closes
 * its tabs) at once, instead of waiting the grace period it gives a connection that merely dropped (D-38).
 */
function shutdown() {
  downloadWatch.watcher?.close();
  screenshots.pruneOnExit();
  const exit = () => process.exit(0);
  link.leave(exit);
}

function onStdinClosed() {
  log('stdin_closed');
  stdinClosed = true;
  // A background batch was started to run unattended: let it finish (it is
  // bounded by the batch limit), then exit.
  const running = backgroundRuns.active();
  if (running) {
    log('waiting_for_background_run', { runId: running.runId });
    return;
  }
  if (!workflowTools.hasPendingNotice()) shutdown();
}

// ─── Cleanup ─────────────────────────────────────────────────────────────────

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// ─── Start ───────────────────────────────────────────────────────────────────

// E5 (0.9.1): one value-free line saying which build, Node and file a session is really running, and on which
// bridge port — the facts a "the server is not registered / is out of date" report needs. No token, no arguments.
log('server_started', {
  version: SERVER_VERSION,
  node: process.execPath,
  server: process.argv[1] ?? __filename,
  port: BRIDGE_PORT,
});

// A bridge that cannot be started is not fatal: the stdio server keeps serving, and every browser call answers
// BRIDGE_DISCONNECTED with what to run (E5). Never leave the failure as an unhandled rejection.
ensureBridge().catch((err) => log('bridge_start_failed', { message: err.message }));
log('ready', { tools: TOOL_BY_NAME.size, allowedOrigins: ALLOWED_ORIGINS ? ALLOWED_ORIGINS.length : 0 });
