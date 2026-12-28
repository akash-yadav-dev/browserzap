import type { Metadata } from 'next';
import { DocsPage } from '@/components/docs-nav';

export const metadata: Metadata = {
  title: 'Changelog: what is new in each release',
  description: 'What changed in each BrowserZap release: the two modes, approvals, new tools, fixes and the look of the side panel, newest first.',
  alternates: { canonical: 'https://browserzap.com/docs/changelog' },
};

export default function Changelog() {
  return (
    <DocsPage current="/docs/changelog">
      <p className="eyebrow">Docs</p>
      <h1>Changelog</h1>

      <h2>0.9.3 · 28 December 2026</h2>
      <ul>
        <li><strong>Two modes.</strong> In default mode your agent asks before it submits, sends, deletes or pays. In bypass mode it goes ahead, except for payments and anything you blocked. Tell your agent which one to start in: bypass mode needs your yes in Chrome, and your agent cannot change the mode once it has started. A switch in Settings → Permissions turns bypass mode on for every agent, until Chrome closes or after 30 minutes or 2 hours. Card and bank details stay with you in both modes.</li>
        <li><strong>Your agent waits for you.</strong> When it asks for approval or says “Your turn”, it stays there until you answer, then goes on by itself. Before, it asked and stopped, and your click did nothing until you told it to continue.</li>
        <li><strong>Logins without stopping.</strong> In bypass mode your agent can type a password or code you gave it, for example on a test site. In default mode those fields are still yours.</li>
        <li><strong>A new look, light and dark.</strong> The approval card is smaller, light on a light page and dark on a dark one. The side panel and Settings follow your browser, or pick a look yourself.</li>
        <li><strong>Rows into Google Sheets.</strong> Typing waits for the cell editor, so no letter or row is lost. Your agent can also press <code>F1</code> to <code>F12</code>, for example <code>F2</code> to edit a cell.</li>
        <li><strong>Your secrets, better protected.</strong> More credentials are redacted in network results, more credential files are refused for upload, and the page is checked again after you approve an upload.</li>
        <li><strong>Choosing from a list works after a CAPTCHA</strong> is solved. Stop and hand-offs now survive a restart of the extension’s background worker with any number of agents connected.</li>
        <li><strong>Style fixes</strong> refuse external addresses and <code>@keyframes</code>. A saved fix that uses them stays in your list, switched off, with the reason.</li>
        <li><strong>Everything is free</strong> and open source under AGPL-3.0. 56 tools. No new permissions.</li>
      </ul>

      <h2>0.9.2 · 14 December 2026</h2>
      <ul>
        <li><strong>Pages are ready sooner.</strong> Navigation returns once the page is usable instead of giving images and scripts up to 1.5 s more.</li>
        <li><strong>A click in a web app returns with its result</strong>, so your agent sees the panel it opened. An alert that opens a moment after a click is answered at once instead of freezing the tab.</li>
        <li><strong>Checks where every click lands.</strong> Each press is checked where it lands; a button that moves is re-aimed. A button whose name was mistyped is reported in about a second, with the near matches.</li>
        <li><strong>Fill a form in one call</strong> with <code>form_fill</code>, and right, double or Ctrl+click through <code>element_click</code>. Closing the main tab ends the task and tidies its tabs.</li>
        <li>55 tools. No new permissions. Works with the 0.9.1 companion; <code>npm install -g browserzap@latest</code> adds the new tools.</li>
      </ul>

      <h2>0.9.1 · 27 November 2026</h2>
      <ul>
        <li><strong>Debug your own app.</strong> Your agent can read one request’s headers and response, the messages on live connections (WebSocket and server-sent events), a HAR export, the CSS rules behind an element, and cookies and stored keys by name and size. Cookie and storage values are never read, and tokens, API keys and passwords are replaced with <code>[redacted]</code> first.</li>
        <li><strong>Page dialogs no longer freeze a session.</strong> A click that opens an alert, confirm or prompt returns at once and says so; <code>page_dialog</code> answers it.</li>
        <li><strong>Try other conditions</strong>: dark mode, offline, a slow network or CPU, reduced motion; one reset puts it back.</li>
        <li><strong>Find it in the right profile.</strong> <code>browser_profile_probe</code> with <code>find</code> looks in every Chrome profile at once (read-only) for the site or project you named and switches to the one that has it, instead of asking you; <code>browser_profile_info</code> says what a profile has open (sites only).</li>
        <li><strong>Your agent picks BrowserZap.</strong> <code>browserzap setup</code> now also sets up OpenCode and Command Code, and installs a short guide (a skill and a rule) so agents use your Chrome instead of starting a separate browser. <code>browserzap uninstall</code> removes it.</li>
        <li><strong>A lighter tool list</strong>: about 22 % fewer tokens on every request, and <code>BROWSERZAP_TOOLS</code> profiles to load fewer tools.</li>
        <li>54 tools. No new permissions.</li>
      </ul>

      <h2>0.9.0 · 13 November 2026</h2>
      <ul>
        <li><strong>Drag and drop.</strong> Your agent moves cards between columns, reorders lists, pulls sliders and draws on whiteboards, with its cursor following the drag. A drop that would delete something waits for you. Saved workflows can drag too.</li>
        <li><strong>Google Docs and other canvas editors.</strong> The agent types whole lines, uses formatting shortcuts, clicks a point on the page and checks the result with a screenshot, even while the tab is in the background.</li>
        <li><strong>Select, format and link text.</strong> The agent selects a phrase the way you would, so the editor shows its toolbar, and knows whether the text is bold, italic or a link.</li>
        <li><strong>Cookie banners and popups.</strong> Reject, Accept and settings are named and listed first, in seven languages; accepting tracking always asks you. A popup with a hidden “×” is found and closed.</li>
        <li><strong>Works in the background.</strong> The agent’s tab stays behind while you use Chrome; ask it to show you and it comes to the front. Ad-heavy pages no longer make each step wait.</li>
        <li><strong>Check a page’s layout</strong> at phone and tablet sizes and at higher zoom, measure an element, and run built-in checks. <strong>Style fixes</strong> let your agent try CSS on a page.</li>
        <li><strong>Settings apply on Save</strong>, with Discard to undo.</li>
        <li>45 tools.</li>
      </ul>

      <h2>0.8.6 (companion) · 6 November 2026</h2>
      <ul>
        <li><strong>macOS and Linux.</strong> <code>npm install -g browserzap@latest</code> now installs on macOS and Linux as well as Windows; before, npm refused them. Then run <code>browserzap setup</code> as usual. These systems are new, so please tell us what breaks.</li>
        <li><strong>Let your AI agent do the setup</strong>: the <a href="/docs">getting-started guide</a> has a prompt to copy into any MCP app.</li>
        <li>Only the npm companion changed. The Chrome Web Store extension stays 0.8.5 and works with it.</li>
      </ul>

      <h2>0.8.5 · 6 November 2026</h2>
      <ul>
        <li><strong>Editors keep what the agent writes.</strong> Every character is a real keystroke at the caret, as Chrome sends it for your keyboard, so blog and story editors, email, social posts, chat and comment boxes accept it. <em>Verified</em> now means the page kept the text; a list the page made from &ldquo;1. &rdquo; is reported as converted.</li>
        <li><strong>The agent types where it clicked</strong>: click a title, then type, and the text goes into the title.</li>
        <li><strong>Fewer prompts, same safety.</strong> Attaching a file you named goes ahead; submitting, sending, deleting and paying still ask, with <strong>Approve once</strong>, <strong>Deny</strong> or the new <strong>Always allow on this site</strong>.</li>
        <li><strong>Settings → Permissions</strong>: Allow, Ask or Block for each kind of action, and the sites you allowed. Block always wins; payments can only ask; the agent cannot change these settings.</li>
        <li><strong>Settings on their own page</strong>, for a wide window and a phone-width one.</li>
        <li><strong>Uploads behind a button</strong>: &ldquo;Add an image&rdquo; buttons work without a file dialog.</li>
        <li><strong>Hover, any key and shortcuts</strong>: new <code>element_hover</code>; <code>browser_press_key</code> takes chords such as <code>ctrl+b</code>; scrolling sends a real wheel so long lists load more. 37 tools.</li>
        <li><strong>Your agent keeps its tab</strong> when you click or type in it, and says what changed (never the values).</li>
        <li><strong>A clearer cursor</strong>: white with an orange outline on any page, and it follows the page when it scrolls.</li>
        <li><strong>Store updates install without restarting Chrome.</strong> No new permissions.</li>
      </ul>

      <h2>0.8.0 · 4 November 2026</h2>
      <ul>
        <li><strong>Chat with your agent in the side panel.</strong> Type to the agent working in that tab, or point at elements and ask about them in the same message. Ask it to listen to you in BrowserZap and it answers as soon as you send; replies are formatted (lists, code, links).</li>
        <li><strong>Each message goes to the agent working in that tab</strong>, never to another agent you have open, and the panel says what happened to it: sent, or saved for the next agent when none is connected.</li>
        <li><strong>You can see it working</strong>: a one-line status while a call runs, then the reply in the same tab.</li>
        <li><strong>The conversation stays with the tab</strong>: close the panel or restart Chrome and it is still there, stored on your computer and compressed (7 days by default, 30 or off in Settings). Reopen a closed tab and the chat comes back; a new tab on the same site starts fresh. Clear conversation removes it.</li>
        <li><strong>A calmer conversation</strong>: connection messages stay in the header, and a long run of agent steps folds to its last two.</li>
        <li><strong>The panel no longer sticks on Connecting</strong>, and the bridge comes back by itself after the extension reloads or updates.</li>
        <li><strong>Profile names stay put</strong> across reconnects and restarts.</li>
        <li><strong>No limit on saved workflows</strong> during early access.</li>
        <li><strong>Clearer approvals</strong>: the card says you press Approve once and the agent then presses the button; choosing a tab, radio button or option no longer asks for approval because of its label.</li>
        <li><strong>Settings, redesigned</strong>, and two new tools for the chat (<code>feedback_wait</code>, <code>chat_reply</code>): 36 in all. No new permission.</li>
      </ul>

      <h2>0.7.0 · public launch</h2>
      <ul>
        <li><strong>The extension comes from the <a href="https://chromewebstore.google.com/detail/bbnmhaonicbmljhbahimpgfafbjoijpe" rel="noopener noreferrer">Chrome Web Store</a></strong>, and Chrome keeps it updated. There is no folder to load and no Developer mode.</li>
        <li><strong>The npm package no longer includes the extension</strong>: <code>npm install -g browserzap</code> brings the bridge, the native helper and the MCP server. <code>browserzap setup</code> prints the store link when the extension is missing.</li>
        <li><strong>The helper accepts only the store extension</strong> unless you run <code>browserzap setup --dev</code>, which remembers the choice for a developer&apos;s unpacked build.</li>
        <li><strong><code>browserzap doctor</code> works on an npm install</strong> with no bundled extension: it names the store id and passes.</li>
        <li><strong>The bridge reports which extension it is talking to</strong>: a store build older than the bridge gets a notice, never a refused connection.</li>
        <li><strong>A new side panel.</strong> Chat shows what your agent does in this tab in plain words; Workflows holds saved tasks. A first visit explains it in three steps.</li>
        <li><strong>One panel per tab.</strong> It opens where you click BrowserZap and hides on other tabs. The toolbar shows <strong>ON</strong> only on tabs BrowserZap controls, or a count when a decision waits.</li>
        <li><strong>Let the agent use this tab.</strong> Share the tab you are on; the agent&apos;s next request works there, and the tab is kept when it is done. An agent never takes a tab you did not share.</li>
        <li><strong>Closing the panel hands the tab back</strong>: Comment mode and a recording end there, and an agent lets go of the tab, which stays as it is.</li>
        <li><strong>Point at page</strong> replaces the Comment tab, and every result now tells the agent your notes are waiting. <strong>Take over / Hand back</strong> replaces the Collab, AI and User switch.</li>
        <li>Chrome&apos;s debugging bar stays put during a task: BrowserZap lets go after 5 idle minutes, and at once when the agent ends.</li>
        <li>An existing file on the page&apos;s upload input is detected instead of asking for a second approval.</li>
        <li>Comment screenshots include the surrounding page instead of a tight cut-out.</li>
        <li>No new tools and no new permission; approvals, hand-off and Stop stay free.</li>
      </ul>

      <h2>0.6.1 · 30 October 2026</h2>
      <ul>
        <li><strong>No tabs left behind</strong>: when the agent&apos;s session ends, every tab still in the BrowserZap group closes, including the one on screen. A tab you drag out of the group stays yours.</li>
        <li><strong>Approve on the page</strong>: an action that needs your approval shows an Approve once / Deny card beside the element, which only a real click can press. The toolbar icon shows a badge while something waits for you.</li>
        <li><strong>Clearer hand-off</strong>: the &quot;Your turn&quot; card says to type, then press Done, and not to submit; Done still works if the page changes.</li>
        <li>A short &quot;The agent finished — this tab is yours&quot; note on a tab that is kept.</li>
      </ul>

      <h2>0.6.0 · 30 October 2026</h2>
      <ul>
        <li><strong>Resolver engine</strong>: a replay works out what a step is blocked on — a slow request, a spinner, a disabled control, a late target — waits for that condition, then retries the same step in place.</li>
        <li><strong>Safe in-place retries</strong>: a reversible click with no effect and no request started is retried at most twice; a consequential click, or one that started a request, is never repeated.</li>
        <li><strong>Learned per step</strong>: budgets come from the step&apos;s own p95, a frequent blocker is waited for before acting, and <code>patience</code> / <code>maxWaitMs</code> tune a step.</li>
        <li><strong>Step expectations and resume</strong>: the recorder stores what a step produced; <strong>Re-run failed</strong> resumes at the failed step or the nearest earlier page load.</li>
        <li>New wait conditions: <code>actionable</code>, <code>indicatorGone</code>, <code>networkQuiet</code> and <code>requestDone</code>.</li>
      </ul>

      <h2>0.5.5 · 30 October 2026</h2>
      <ul>
        <li><strong><a href="/docs/comment-mode">Comment mode</a></strong>: click elements, write what should change, send every note to your agent with components, source files and screenshots.</li>
        <li><strong><a href="/docs/debugging">page_console and page_network</a></strong>: your agent reads console errors and failed requests while it debugs your app.</li>
        <li><strong><a href="/docs/files">file_upload</a></strong>: attach a file to a &quot;Choose file&quot; input, approved per file; key and credential files are refused.</li>
        <li><strong><a href="/docs/files">Downloads</a></strong>: a click that starts a download says so; <code>browser_downloads</code> lists and waits for files.</li>
        <li><strong><a href="/docs/platforms">Microsoft Edge and WSL</a></strong>: setup registers the helper for Edge; agents inside WSL start BrowserZap through Windows.</li>
        <li><strong>Doctor</strong> explains a moved Node, a blocking Chrome policy and a bridge with another secret; new <code>browserzap restart-bridge</code>.</li>
        <li>The release zip is ready for the Chrome Web Store.</li>
      </ul>

      <h2>0.5.0 · 29 October 2026</h2>
      <ul>
        <li>Chrome&apos;s &quot;started debugging this browser&quot; bar goes away when the agent ends, when you take the tab, and after a minute without agent actions.</li>
        <li>No more piles of tabs: one main tab per conversation, helper tabs closed when done (<code>browser_close_tab</code>), at most 5 while working and 3 when idle, none after the agent ends. A tab you are looking at, or drag out of the group, is never closed.</li>
      </ul>

      <h2>0.4.0 · 28 October 2026</h2>
      <p>The first public release on npm.</p>
      <ul>
        <li>Your agent works in your own Chrome tab with your logins; every click and fill targets exactly one element.</li>
        <li>Approvals for submits, payments, deletions and posts; passwords, codes and card numbers handed to you; Stop at any time.</li>
        <li>One-command setup with no token to copy; Chrome opens itself on the first browser request.</li>
        <li>Saved workflows: record once, replay with new values, every step re-checked; slow sites, site error pages and step retries handled.</li>
        <li><code>browserzap run</code> runs a workflow from the terminal with no agent.</li>
      </ul>
    </DocsPage>
  );
}
