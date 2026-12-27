import type { Metadata } from 'next';
import { DocsPage, NextBadge } from '@/components/docs-nav';
import { SITE } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Tools',
  description:
    'Every MCP tool BrowserZap gives your agent: reading the page, exact clicks, waits, tabs, profiles, hand-offs, workflows, Comment mode and debugging.',
  alternates: { canonical: 'https://browserzap.com/docs/tools' },
};

/** The third field marks a tool added in a recent release: true for 0.5.5, or the version itself. */
const GROUPS: Array<{ title: string; tools: Array<[string, string, (boolean | string)?]> }> = [
  {
    title: 'Read the page',
    tools: [
      ['browser_status', 'Is the bridge up, is Chrome connected, which tab is the session on. Never starts Chrome.'],
      ['page_inspect', 'A compact snapshot: controls with role, name, state and context (row, card, form, dialog), headings and visible text. Never field values. Page text is labelled untrusted.'],
      ['screenshot_capture', 'A JPEG or PNG of the viewport, one element, or the whole page (fullPage), on request only; saved on your computer.'],
      ['page_console', 'Console messages, uncaught exceptions and the browser’s own messages, filtered by level or text.', true],
      ['page_network', 'The page’s requests with status, timing, size and failures. This tool reads no headers, cookies or bodies; page_request opens one request in detail.', true],
      ['page_viewport', 'See the page at phone or tablet size, or at 125 % or 150 % zoom, and put it back.', '0.9'],
      ['page_measure', 'One element’s size, position, spacing and font, as the browser laid it out.', '0.9'],
      ['page_check', 'Built-in checks: overflow, contrast, tap targets, images without alt text and console errors.', '0.9'],
    ],
  },
  {
    title: 'Debug your app',
    tools: [
      ['page_request', 'One request in detail: headers and the response body. Credentials are replaced with [redacted].', '0.9.1'],
      ['page_stream', 'Messages on the page’s live connections (WebSocket, server-sent events), tokens redacted.', '0.9.1'],
      ['page_har', 'The tab’s network log as a HAR file, to read or save; credentials redacted.', '0.9.1'],
      ['page_styles', 'The CSS rules that style one element, strongest first, with the ones that lose marked.', '0.9.1'],
      ['page_storage', 'Cookies and stored keys by name and size. Never their values.', '0.9.1'],
      ['page_emulate', 'Dark mode, offline, a slow network or CPU, reduced motion, a location; one reset puts it back.', '0.9.1'],
      ['page_dialog', 'Answer a page’s alert, confirm or prompt, which otherwise freezes the page.', '0.9.1'],
    ],
  },
  {
    title: 'Act exactly',
    tools: [
      ['browser_navigate', 'Go to an http(s) URL (returns when usable, or waitUntil: "load" for the load event), or move back, forward or reload (ignoreCache); reports redirects and HTTP errors.'],
      ['element_click', 'Click exactly one element and report what changed: a left, right, middle or double click, with Ctrl, Shift or Alt if asked. Ambiguous, hidden, disabled or covered targets are refused; risky clicks wait for your approval.'],
      ['field_fill', 'Replace a text field’s content or set a checkbox or radio. Sensitive fields are handed to you; in bypass mode only card and bank fields are.'],
      ['form_fill', 'Fill text fields, checkboxes and native <select> menus in one call (up to 25, with optional submit: true), each checked like a single fill. Stops at the first problem and says which fields are left. Sensitive fields follow the same rule as field_fill.', '0.9.2'],
      ['select_option', 'Pick a dropdown option by its exact label or value.'],
      ['element_hover', 'Move the mouse over an element to open a menu or reveal a row’s buttons, and say what appeared.', '0.8.5'],
      ['browser_press_key', 'One key or shortcut (Enter, Escape, F2, ctrl+b…), or a whole text typed at the cursor (Google Docs and other canvas editors). Enter that submits a form needs the same approval as its button.'],
      ['element_drag', 'Drag like a person: drop a card on a column, reorder a list, pull a slider, or draw on a whiteboard along points. A drop that deletes waits for your approval.', '0.9'],
      ['text_select', 'Select a phrase in an editor the way you would, so its toolbar shows; then bold, italic or link it. Says what formatting it has.', '0.9'],
      ['browser_scroll', 'Scroll the page or one element, bounded.'],
      ['file_upload', 'Attach one local file to a file input (or styled upload button). Secret-looking files are always refused; require per-file approval anytime in Settings → Permissions.', true],
      ['browser_downloads', 'What the browser downloaded during the session: name, size, path, still downloading or complete; can wait for one to finish.', true],
    ],
  },
  {
    title: 'Wait and hand over',
    tools: [
      ['wait_for_state', 'Wait for a URL, text or element to appear or disappear (up to 2 minutes, no fixed sleeps).'],
      ['task_pause', 'Hand the tab to you with a message; the page shows “Your turn”.'],
      ['task_resume', 'Wait for you to press Done, then look at the page again.'],
    ],
  },
  {
    title: 'Tabs and profiles',
    tools: [
      ['browser_new_tab', 'Open a helper tab in the session’s group.'],
      ['browser_list_tabs', 'The session’s tabs, with which is the main tab.'],
      ['browser_switch_tab', 'Move to another tab of this session; with no tab, bring the agent’s tab to the front when you want to watch (it works in the background otherwise).'],
      ['browser_close_tab', 'Close a helper tab and return to the main tab; since 0.9.2, closing the main tab or passing all: true ends the task and closes its tab group.'],
      ['browser_set_session_name', 'Label the session’s tab group.'],
      ['browser_set_mode', 'Start this task in default mode or bypass mode, when you ask for one. You confirm bypass mode in Chrome; after the first page the agent cannot change it.', '0.9.3'],
      ['browser_list_profiles', 'The Chrome profiles that are connected.'],
      ['browser_select_profile', 'Choose which profile (account) the session acts in.'],
      ['browser_profile_info', 'What one profile has open: tab count and the most common sites. Hosts only, never titles or pages.', '0.9.1'],
      ['browser_profile_probe', 'Which profile has a site or project (find), read-only in every profile at once, and switches to it.', '0.9.1'],
    ],
  },
  {
    title: 'Talk in the side panel',
    tools: [
      ['chat_reply', 'Answer you in the side panel of the tab you typed in.', '0.8.0'],
      ['feedback_wait', 'Listen for your next message or notes, so you can talk to the agent from the browser.', '0.8.0'],
    ],
  },
  {
    title: 'Style fixes',
    tools: [
      ['style_apply', 'Try CSS on the page, for this tab or the whole site, and see which rules took effect. CSS only, never JavaScript.', '0.9'],
      ['style_list', 'The style fixes on this tab and this site.', '0.9'],
      ['style_remove', 'Remove one style fix.', '0.9'],
    ],
  },
  {
    title: 'Comment mode',
    tools: [
      ['feedback_list', 'Comment batches you sent from the side panel.', true],
      ['feedback_get', 'One batch: your notes, the elements, components and source files, and screenshots.', true],
    ],
  },
  {
    title: 'Workflows',
    tools: [
      ['workflow_record', 'Start, check, stop or discard recording this session’s steps.'],
      ['workflow_save', 'Save a workflow from explicit steps.'],
      ['workflow_list', 'Saved workflows with their parameters.'],
      ['workflow_get', 'One workflow’s steps.'],
      ['workflow_run', 'Replay a workflow with new values; every step gets the normal checks. many rows, background runs.'],
      ['workflow_status', 'progress and the compact result of a background run.'],
      ['workflow_delete', 'Delete a workflow.'],
      ['workflow_history', 'versions and restore.'],
      ['workflow_reports', 'local run reports.'],
    ],
  },
];

export default function Tools() {
  return (
    <DocsPage current="/docs/tools">
      <p className="eyebrow">Docs</p>
      <h1>Tools</h1>
      <p className="text-muted">
        BrowserZap gives your agent {SITE.tools} task-level tools; recent additions are marked with their release. There is no
        &quot;run this JavaScript&quot; tool and there never will be.
      </p>

      {GROUPS.map((group) => (
        <section key={group.title}>
          <h2>{group.title}</h2>
          <table>
            <tbody>
              {group.tools.map(([name, text, next]) => (
                <tr key={name}>
                  <td className="whitespace-nowrap"><code>{name}</code>{next ? <NextBadge since={typeof next === 'string' ? next : undefined} /> : null}</td>
                  <td>{text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}

      <h2>Targets</h2>
      <p>Most tools take a <code>target</code>. Use what the page shows a person:</p>
      <pre>
        <code>{`{ "role": "button", "name": "Add to cart", "within": "Trail Runner 2" }
{ "label": "Email address" }
{ "text": "Show more" }
{ "ref": "e14" }   // from page_inspect, short-lived`}</code>
      </pre>
      <p>
        Matching is exact and never guesses: zero matches is <code>TARGET_NOT_FOUND</code>, more than one is{' '}
        <code>TARGET_AMBIGUOUS</code> with the candidates and the <code>within</code> that would tell them apart.
      </p>

      <h2>What every result looks like</h2>
      <pre>
        <code>{`{
  "ok": true,
  "state": "completed",          // or "needs_user", "failed"
  "summary": "Clicked button \\"Add to cart\\" in \\"Trail Runner 2\\"; the page changed.",
  "evidence": { "verified": true, "urlChanged": false, "dialogOpened": false },
  "nextAction": null,
  "error": null
}`}</code>
      </pre>
      <p>Read <code>state</code>, <code>summary</code> and <code>nextAction</code> every time; they say what to do next.</p>

      <h2>Error codes you will see most</h2>
      <table>
        <thead>
          <tr><th>Code</th><th>Meaning</th><th>What to do</th></tr>
        </thead>
        <tbody>
          <tr><td><code>TARGET_AMBIGUOUS</code></td><td>More than one element matches</td><td>Add <code>within</code> from the candidates</td></tr>
          <tr><td><code>TARGET_NOT_FOUND</code></td><td>Nothing matches (after waiting)</td><td>Read <code>likelyCause</code>; inspect the page</td></tr>
          <tr><td><code>USER_CONFIRMATION_REQUIRED</code></td><td>Needs your approval</td><td>Approve on the page card or in the side panel (approvals within 8 s while the panel is open finish the same call; otherwise repeat with <code>approvalId</code>)</td></tr>
          <tr><td><code>USER_ACTION_REQUIRED</code></td><td>A password, code or CAPTCHA</td><td>Do it on the page, press Done</td></tr>
          <tr><td><code>DIALOG_OPEN</code></td><td>A JavaScript alert, confirm or prompt paused the page</td><td>Answer it with <code>page_dialog</code> first</td></tr>
          <tr><td><code>POSTCONDITION_NOT_MET</code></td><td>The expected change or click confirmation was not seen</td><td>Inspect the page before retrying</td></tr>
          <tr><td><code>SITE_ERROR</code></td><td>The site showed its own error page</td><td>Retry later; nothing was assumed</td></tr>
          <tr><td><code>POLICY_BLOCKED</code></td><td>Not allowed (site list, declined approval, secret file)</td><td>Choose another way</td></tr>
          <tr><td><code>PROFILE_REQUIRED</code></td><td>Several Chrome profiles are connected</td><td><code>browser_select_profile</code></td></tr>
          <tr><td><code>TIMEOUT</code></td><td>Waited as long as allowed</td><td>Allow more time (<code>timeoutMs</code>)</td></tr>
        </tbody>
      </table>
    </DocsPage>
  );
}
