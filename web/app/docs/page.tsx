import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: { absolute: 'Getting started: connect your AI agent to Chrome — BrowserZap' },
  description:
    'BrowserZap is coming soon. The setup steps the first release will use: install the Chrome extension, pair the local bridge, connect your MCP agent, use several Chrome profiles, and run workflows.',
  alternates: { canonical: 'https://browserzap.com/docs' },
};

export default function DocsPage() {
  return (
    <main id="main" className="wrap py-16 sm:py-20">
      <article className="prose-doc max-w-3xl">
        <p className="eyebrow">Docs · preview</p>
        <h1>Getting started</h1>
        <p className="text-muted">
          About ten minutes. You need Chrome, Node.js 20 or newer, and an MCP client such as Claude
          Code or the Codex CLI. BrowserZap is coming soon; these are the setup steps the first
          release will use. <a href="/#early-access">Get notified when a build is ready</a>.
        </p>

        <h2>1. Install and build</h2>
        <pre>
          <code>{`npm ci
npm run build                     # produces the extension/ folder
npm run bridge -- --print-token   # your pairing token (shown once, never logged)`}</code>
        </pre>

        <h2>2. Load the extension</h2>
        <ol>
          <li>
            Open <code>chrome://extensions</code> and turn on <strong>Developer mode</strong>.
          </li>
          <li>
            Click <strong>Load unpacked</strong> and choose the <code>extension</code> folder.
          </li>
          <li>Click the BrowserZap toolbar icon to open the side panel.</li>
          <li>
            Under <strong>Settings → Pairing token</strong>, paste the token from step 1.
          </li>
        </ol>

        <h2>3. Connect your agent</h2>
        <p>
          <code>npm run config</code> prints the exact snippet for your paths and clients; it never
          edits your configuration itself. For Claude Code:
        </p>
        <pre>
          <code>{`claude mcp add browserzap --scope user -- node "<folder>\\bridge-server\\index.js"`}</code>
        </pre>
        <p>
          The MCP server starts the bridge when needed and authenticates on its own, so your client
          configuration never contains the token.
        </p>

        <h2>4. Check it</h2>
        <pre>
          <code>{`npm run health          # every line should say PASS
npm run check:chrome    # a guided check in your own Chrome`}</code>
        </pre>

        <h2>Several Chrome profiles</h2>
        <p>
          Using a work and a personal profile? Load the extension in each profile, paste the same
          token, and name each one under <strong>Settings → Profile name</strong>. When more than one
          profile is connected, your agent chooses with <code>browser_select_profile</code>; until it
          does, BrowserZap refuses with <code>PROFILE_REQUIRED</code> rather than guess. To pin an
          agent to one profile, set <code>BROWSERZAP_PROFILE</code> in its MCP configuration.
        </p>

        <h2>Workflows</h2>
        <ul>
          <li>
            <strong>Teach by demonstration</strong>: in the side panel, press Record, do the task
            once yourself, review the steps and save.
          </li>
          <li>
            <strong>From your agent</strong>: <code>workflow_record</code> with{' '}
            <code>action: "start"</code>, do the task, then <code>action: "stop"</code>.
          </li>
          <li>
            <strong>Replay</strong> from the side panel with new values (no agent needed), or with{' '}
            <code>workflow_run</code>.
          </li>
          <li>
            <strong>Batches (Pro)</strong>: <code>workflow_run</code> with <code>paramSets</code>{' '}
            runs once per person or row; one failure does not stop the rest. Read the reports with{' '}
            <code>npm run runs</code>.
          </li>
        </ul>

        <h2>When something is slow or fails</h2>
        <p>
          Every slow or failed step carries <code>likelyCause</code>:
        </p>
        <table>
          <thead>
            <tr>
              <th>likelyCause</th>
              <th>Meaning</th>
              <th>What to do</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>server_slow</code>
              </td>
              <td>The site&apos;s server has not answered (the request is named)</td>
              <td>
                Allow more time (<code>timeoutMs</code>, up to 120000)
              </td>
            </tr>
            <tr>
              <td>
                <code>downloading</code>
              </td>
              <td>The page is still loading</td>
              <td>Allow more time</td>
            </tr>
            <tr>
              <td>
                <code>still_rendering</code>
              </td>
              <td>The page shows a spinner or "Loading…"</td>
              <td>Allow more time</td>
            </tr>
            <tr>
              <td>
                <code>page_busy</code>
              </td>
              <td>The page did not respond (heavy script)</td>
              <td>Retry; check the tab</td>
            </tr>
            <tr>
              <td>
                <code>server_error</code>
              </td>
              <td>The site answered with an HTTP error</td>
              <td>
                Retry later if <code>retryable</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>not_on_page</code>
              </td>
              <td>Nothing is loading and the element is not there</td>
              <td>Inspect the page; the site may have changed</td>
            </tr>
          </tbody>
        </table>
        <p>
          Your session log is one command away: <code>npm run logs</code>. It never contains what you
          typed.
        </p>
      </article>
    </main>
  );
}
