import type { Metadata } from 'next';
import { DocsPage, NextBadge } from '@/components/docs-nav';

export const metadata: Metadata = {
  title: 'Troubleshooting',
  description:
    'Fix a grey side panel, a missing tool list, the debugging bar, approvals and slow sites. Start with browserzap doctor.',
  alternates: { canonical: 'https://browserzap.com/docs/troubleshooting' },
};

export default function Troubleshooting() {
  return (
    <DocsPage current="/docs/troubleshooting">
      <p className="eyebrow">Docs</p>
      <h1>Troubleshooting</h1>
      <p className="text-muted">Start here every time:</p>
      <pre>
        <code>{`browserzap doctor`}</code>
      </pre>
      <p>
        It checks the helper registration, the extension id, the launcher and the bridge, and every failed line says
        what to do. Its output contains no passwords or page content, so it is safe to email to{' '}
        <a href="mailto:hello@browserzap.com">hello@browserzap.com</a>.
      </p>

      <h2>Common problems</h2>
      <table>
        <thead>
          <tr><th>You see</th><th>Do this</th></tr>
        </thead>
        <tbody>
          <tr>
            <td>The side panel stays grey or says <em>Not paired yet</em></td>
            <td>Run <code>browserzap setup</code>, then press the reload icon on the BrowserZap card in <code>chrome://extensions</code>.</td>
          </tr>
          <tr>
            <td>Doctor: <em>a bridge with a different pairing secret holds 127.0.0.1:9334</em> <NextBadge /></td>
            <td>Another install or an old bridge is in the way: <code>browserzap restart-bridge</code>, then press <strong>Reconnect</strong> in the side panel.</td>
          </tr>
          <tr>
            <td>Doctor: <em>Launcher finds Node and the helper</em> fails <NextBadge /></td>
            <td>Node moved (a version switch with fnm, Volta or nvm, or a reinstall): run <code>browserzap setup</code> again.</td>
          </tr>
          <tr>
            <td>Doctor: <em>Not blocked by Chrome policy</em> fails <NextBadge /></td>
            <td>Your computer is managed. Ask IT to allow the native helper <code>com.browserzap.bridge</code> and the BrowserZap extension.</td>
          </tr>
          <tr>
            <td>Your agent does not list BrowserZap&apos;s tools</td>
            <td>Restart the agent app after setup. To add it by hand, <code>browserzap --help</code> prints the exact configuration.</td>
          </tr>
          <tr>
            <td>&quot;Update needed&quot; or a version mismatch in the side panel</td>
            <td>The extension and the helper are from different versions: run <code>npm install -g browserzap@latest</code> and <code>browserzap setup</code>; Chrome updates the store extension automatically (or press <strong>Update</strong> in <code>chrome://extensions</code>).</td>
          </tr>
          <tr>
            <td>Chrome says <em>Disable developer mode extensions</em></td>
            <td>Only a developer build loaded unpacked shows this: choose <strong>Keep</strong>. The Chrome Web Store version does not. To use a developer build, run <code>browserzap setup --dev</code>.</td>
          </tr>
          <tr>
            <td>A bar says <em>&quot;BrowserZap&quot; started debugging this browser</em></td>
            <td>Expected while an agent can act; it goes away when the agent ends, when you take over or close the panel, or after 5 minutes idle. Press Stop to end control.</td>
          </tr>
          <tr>
            <td>A step stops with &quot;needs you&quot;</td>
            <td>The page asked for a password, a code or an approval. Do it on the page or in the side panel; the agent continues.</td>
          </tr>
          <tr>
            <td>A step fails as <code>TARGET_NOT_FOUND</code> on a slow site</td>
            <td>Read <code>likelyCause</code>: <code>server_slow</code> or <code>still_rendering</code> means allow more time (<code>timeoutMs</code>, up to 120000).</td>
          </tr>
          <tr>
            <td>A download stops at a &quot;Save as&quot; dialog</td>
            <td>Chrome asks where to save each file. Turn off <em>Ask where to save each file before downloading</em> in <code>chrome://settings/downloads</code>; <code>browserzap doctor</code> shows a NOTE when it is on.</td>
          </tr>
          <tr>
            <td>A click falls back to <code>clickVia: &quot;dom&quot;</code> and does nothing on one site</td>
            <td>Background tabs use trusted clicks since 0.8.5; DOM fallback happens only if Chrome refused debugger attachment or another debugger such as DevTools holds the tab (for example after pressing <em>Cancel</em> on the debugging bar). Hand control back in the side panel and retry.</td>
          </tr>
        </tbody>
      </table>

      <h2>What a failed step tells you</h2>
      <table>
        <thead>
          <tr><th>likelyCause</th><th>Meaning</th></tr>
        </thead>
        <tbody>
          <tr><td><code>server_slow</code></td><td>The site&apos;s server has not answered (the request is named)</td></tr>
          <tr><td><code>downloading</code></td><td>The page is still loading</td></tr>
          <tr><td><code>still_rendering</code></td><td>The page shows a spinner or &quot;Loading…&quot;</td></tr>
          <tr><td><code>page_busy</code></td><td>The page did not respond (heavy script)</td></tr>
          <tr><td><code>server_error</code></td><td>The site answered with an HTTP error</td></tr>
          <tr><td><code>site_error</code></td><td>The site showed its own error page</td></tr>
          <tr><td><code>not_on_page</code></td><td>Nothing is loading and the element is not there</td></tr>
        </tbody>
      </table>

      <h2>Logs</h2>
      <p>
        Every tool call is recorded in a session log in BrowserZap&apos;s folder for 14 days: what it acted on (by
        name), the outcome and timing. It never contains what you typed or page text.
      </p>

      <h2>Start over</h2>
      <pre>
        <code>{`browserzap uninstall --purge   # removes the helper and all BrowserZap data
npm install -g browserzap@latest
browserzap setup`}</code>
      </pre>
    </DocsPage>
  );
}
