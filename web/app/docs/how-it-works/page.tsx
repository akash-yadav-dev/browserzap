import type { Metadata } from 'next';
import { DocsPage } from '@/components/docs-nav';

export const metadata: Metadata = {
  title: 'How it works',
  description:
    'The pieces of BrowserZap (extension, local bridge, MCP server), how sessions and tabs work, approvals, hand-offs, Stop, auto-launch and the Chrome debugging bar.',
  alternates: { canonical: 'https://browserzap.com/docs/how-it-works' },
};

export default function HowItWorks() {
  return (
    <DocsPage current="/docs/how-it-works">
      <p className="eyebrow">Docs</p>
      <h1>How it works</h1>

      <h2>Three pieces, all on your computer</h2>
      <table>
        <thead>
          <tr><th>Piece</th><th>What it does</th></tr>
        </thead>
        <tbody>
          <tr>
            <td><strong>Your agent</strong></td>
            <td>Claude Code, Codex, Cursor or any MCP client. It starts BrowserZap&apos;s MCP server and talks to it over stdio.</td>
          </tr>
          <tr>
            <td><strong>The bridge</strong> (npm package)</td>
            <td>
              The MCP server plus a WebSocket bridge that listens on <code>127.0.0.1</code> only and accepts only
              authenticated connections. A small native helper registered by <code>browserzap setup</code> lets
              the extension start it and pair with it, so there is nothing to copy or paste.
            </td>
          </tr>
          <tr>
            <td><strong>The extension</strong></td>
            <td>
              Finds the exact element, acts on it, checks what changed, asks you for approvals, and shows the
              side panel. It makes no network requests of its own and has no content script on pages it is not
              acting on.
            </td>
          </tr>
        </tbody>
      </table>
      <p>There is no BrowserZap server. What your agent reads on a page goes to the agent you chose, under its terms.</p>

      <h2>Sessions and tabs</h2>
      <ul>
        <li>Each agent conversation is a <strong>session</strong> with its own labelled tab group.</li>
        <li>
          The first tab is the session&apos;s <strong>main tab</strong>. Tabs it opens for side trips, and tabs a site
          opens from it, are <strong>helpers</strong>; the agent closes them with <code>browser_close_tab</code> and
          returns to the main tab. Closing the main tab (or passing <code>all: true</code>) ends the task and closes
          its tab group.
        </li>
        <li>
          At most 5 tabs while it works, at most 3 once it has been idle for two minutes, and <strong>none</strong>{' '}
          after the agent ends (or after 30 seconds if its connection dropped and did not come back).
        </li>
        <li>
          A tab you shared (<strong>Let the agent use this tab</strong>), dragged out of the BrowserZap group, or typed
          in during a hand-off stays yours and is never closed; every other tab left in the BrowserZap group closes
          when the session ends.
        </li>
        <li>A session can never see, switch to or close another session&apos;s tabs.</li>
      </ul>

      <h2>Exact targets, or nothing</h2>
      <p>
        The agent names what it wants by role and name (&quot;button Add to cart&quot;), optionally scoped:{' '}
        <code>within: &quot;Trail Runner 2&quot;</code>. Look-alike controls are told apart by their row, card,
        form, section or dialog. When more than one element matches, nothing happens and the agent gets the
        candidates (<code>TARGET_AMBIGUOUS</code>). BrowserZap never clicks &quot;the first one&quot;.
      </p>
      <p>
        After every action it checks what actually changed and says so: the page navigated, a dialog opened, the
        field holds the value, or nothing happened.
      </p>

      <h2>You stay in control</h2>
      <h3>Approvals</h3>
      <p>
        Clicks and Enter presses that submit, send, delete, post or pay wait for your approval on a card next to the
        element and in the side panel: <strong>Approve once</strong>, <strong>Deny</strong>, or{' '}
        <strong>Always allow on this site</strong> (never offered for payments). The element is ringed on the page
        while it waits. In <strong>Settings → Permissions</strong> you can set each action category (attach files,
        submit/send, delete, payments) to <strong>Allow</strong>, <strong>Ask</strong> or <strong>Block</strong>{' '}
        (payments only Ask or Block). Block always wins, payments are never allowed without asking, and the agent can never change these settings.
      </p>
      <p>
        That is <strong>default mode</strong>. In <strong>bypass mode</strong> agents act without asking, logins
        included, except for payments and anything you set to Block. There are two ways to use it:
      </p>
      <ul>
        <li>
          <strong>For one task.</strong> Tell your agent to work in bypass mode. Before it opens a page, BrowserZap asks
          you to confirm in a small window. The mode holds for that task, and your agent cannot change it halfway.
        </li>
        <li>
          <strong>For every agent.</strong> Turn it on in <strong>Settings → Permissions</strong>. It ends when Chrome
          closes, or after 30 minutes or 2 hours if you choose a timer.
        </li>
      </ul>
      <p>
        The page, the toolbar icon and the side panel show the mode, and the side panel takes you back to default mode at
        any time.
      </p>
      <h3>Hand-offs</h3>
      <p>
        In default mode BrowserZap never types into password, one-time-code, card or government-ID fields. When the
        agent reaches one, the page shows <strong>Your turn</strong>, focuses the field and rings it; you type, press{' '}
        <strong>Done</strong>, and the agent, which waited, carries on. What you type is never seen or logged. In bypass
        mode the agent can type what you gave it for such a field, for example a password; card and bank fields are still
        handed to you. CAPTCHAs are never solved, in any mode. An agent can also hand you a step on purpose
        (<code>task_pause</code>).
      </p>
      <p>
        A payment is recognised by the words on its button or by a card field in the form, so keep an eye on checkouts in
        bypass mode.
      </p>
      <h3>Stop</h3>
      <p>
        The pill at the top of the page and <strong>Take over</strong> in the side panel take the tab back at once
        (closing the panel also hands back a tab you shared, and ends Comment mode or a recording on that tab). Neither
        can be pressed by the agent: both act only on your real clicks.
      </p>

      <h2>Waiting for slow sites</h2>
      <p>
        Before acting, BrowserZap lets the page settle (its own requests finish, at most a few seconds). An
        action waits for its target to appear and become usable, up to the time the agent allows (
        <code>timeoutMs</code>, up to two minutes). Every slow or failed step says why, as{' '}
        <code>likelyCause</code>: <code>server_slow</code> (naming the request), <code>downloading</code>,{' '}
        <code>still_rendering</code>, <code>page_busy</code>, <code>server_error</code>, <code>site_error</code>{' '}
        (the site&apos;s own error page) or <code>not_on_page</code>. There are no fixed sleeps.
      </p>

      <h2>Chrome opens itself</h2>
      <p>
        If Chrome is closed when your agent makes its first browser call, BrowserZap opens it with your usual
        profile and waits for the extension to connect. Turn this off with{' '}
        <code>BROWSERZAP_AUTO_LAUNCH=0</code>. It never starts a second Chrome when one is already running.
      </p>

      <h2>&quot;BrowserZap started debugging this browser&quot;</h2>
      <p>
        BrowserZap uses Chrome&apos;s debugger interface to click and type the way a person does, so Chrome shows
        that bar while it is attached. It is attached only to tabs an agent acts on, and lets go when the session
        ends, when you press Stop or are handed a step, and after 5 minutes without agent actions. Pressing{' '}
        <em>Cancel</em> on the bar stops BrowserZap in that tab until you hand control back.
      </p>

      <h2>Background tabs</h2>
      <p>
        Since 0.8.5, BrowserZap enables Chrome&apos;s focus emulation while attached, so clicks, keys and typing go
        through Chrome&apos;s trusted input pipeline even while the tab stays in the background. It falls back to an
        in-page click (<code>clickVia: &quot;dom&quot;</code>) only if Chrome refuses debugger attachment or another debugger such as DevTools holds the tab (for
        example after you press <em>Cancel</em> on the debugging bar).
      </p>
    </DocsPage>
  );
}
