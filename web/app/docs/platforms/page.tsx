import type { Metadata } from 'next';
import { DocsPage, NextBadge } from '@/components/docs-nav';
import { SITE } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Edge, WSL, macOS and Linux',
  description:
    'Where BrowserZap runs today (Windows + Chrome), Microsoft Edge and agents inside WSL, and the plan for macOS and Linux.',
  alternates: { canonical: 'https://browserzap.com/docs/platforms' },
};

export default function Platforms() {
  return (
    <DocsPage current="/docs/platforms">
      <p className="eyebrow">Docs</p>
      <h1>Edge, WSL, macOS and Linux</h1>

      <table>
        <thead>
          <tr><th>Where</th><th>Status</th></tr>
        </thead>
        <tbody>
          <tr><td>Windows 10 / 11 + Google Chrome</td><td>Supported</td></tr>
          <tr><td>Microsoft Edge on Windows</td><td>Supported ({SITE.version}) <NextBadge /></td></tr>
          <tr><td>Agent inside WSL, Chrome on Windows</td><td>Supported ({SITE.version}) <NextBadge /></td></tr>
          <tr><td>macOS</td><td>Planned; the code exists and is tested in CI, not yet on a real Mac</td></tr>
          <tr><td>Linux</td><td>Planned; tested in CI</td></tr>
          <tr><td>ChromeOS</td><td>Not possible: it has no native messaging</td></tr>
        </tbody>
      </table>
      <p>
        The extension is the same on every system. What differs is only how the small local helper registers with
        the browser.
      </p>

      <h2>Microsoft Edge <NextBadge /></h2>
      <p>
        Edge installs extensions from the Chrome Web Store and loads the same unpacked folder, with the same
        extension id. <code>browserzap setup</code> registers the helper for Edge as well as
        Chrome, and <code>browserzap doctor</code> checks both. Auto-launch still opens Chrome.
      </p>

      <h2>From WSL <NextBadge /></h2>
      <p>
        Many people run Claude Code inside WSL while Chrome runs on Windows. BrowserZap stays on Windows (its bridge
        listens on Windows&apos; own loopback address and is never opened to the WSL network); your agent in WSL
        starts it through Windows interop:
      </p>
      <ol>
        <li>On Windows: <code>npm install -g browserzap</code>, then <code>browserzap setup</code>.</li>
        <li>In WSL:</li>
      </ol>
      <pre>
        <code>{`claude mcp add browserzap -- cmd.exe /c browserzap`}</code>
      </pre>
      <p>
        Other clients: command <code>cmd.exe</code>, arguments <code>{`["/c", "browserzap"]`}</code>. Setup prints
        this line when your machine has WSL, and starting BrowserZap inside WSL explains what to do instead.
      </p>

      <h2>macOS and Linux</h2>
      <p>
        Setup, the helper and auto-launch already have code for both, and the test suite runs on macOS and Linux on
        every change. They become supported once they have been tested on real machines; until then the npm package
        installs on Windows only.
      </p>
    </DocsPage>
  );
}
