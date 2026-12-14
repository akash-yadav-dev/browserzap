import type { Metadata } from 'next';
import { DocsPage, NextBadge } from '@/components/docs-nav';

export const metadata: Metadata = {
  title: 'Windows, macOS, Linux, Edge and WSL',
  description:
    'BrowserZap runs with Chrome on Windows, macOS and Linux, in Microsoft Edge, and for agents inside WSL. What differs between them, and how to report a problem.',
  alternates: { canonical: 'https://browserzap.com/docs/platforms' },
};

export default function Platforms() {
  return (
    <DocsPage current="/docs/platforms">
      <p className="eyebrow">Docs</p>
      <h1>Windows, macOS, Linux, Edge and WSL</h1>

      <table>
        <thead>
          <tr><th>Where</th><th>Status</th></tr>
        </thead>
        <tbody>
          <tr><td>Windows 10 / 11 + Google Chrome</td><td>Supported and tested</td></tr>
          <tr><td>Microsoft Edge on Windows</td><td>Works since 0.5.5, outside the supported claim <NextBadge /></td></tr>
          <tr><td>Agent inside WSL, Chrome on Windows</td><td>Works since 0.5.5, outside the supported claim <NextBadge /></td></tr>
          <tr><td>macOS + Google Chrome</td><td>Supported and tested on real Macs (companion 0.8.6 or newer; current 0.9.2)</td></tr>
          <tr><td>Linux + Google Chrome</td><td>Supported and tested on real Linux machines (companion 0.8.6 or newer; current 0.9.2)</td></tr>
          <tr><td>ChromeOS</td><td>Not possible: it has no native messaging</td></tr>
        </tbody>
      </table>
      <p>
        The extension is the same on every system. What differs is only how the small local helper registers with
        the browser.
      </p>

      <h2>Microsoft Edge <NextBadge /></h2>
      <p>
        Edge installs the same Chrome Web Store item as Chrome (same listing, same extension id).
        <code>browserzap setup</code> registers the helper for Edge as well as Chrome, and
        <code>browserzap doctor</code> checks both. Auto-launch still opens Chrome.
      </p>

      <h2>From WSL <NextBadge /></h2>
      <p>
        Many people run Claude Code inside WSL while Chrome runs on Windows. BrowserZap stays on Windows (its bridge
        listens on Windows&apos; own loopback address and is never opened to the WSL network); your agent in WSL
        starts it through Windows interop:
      </p>
      <ol>
        <li>On Windows: <code>npm install -g browserzap@latest</code>, then <code>browserzap setup</code>.</li>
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
        The steps are the same as on Windows: add the extension from the Chrome Web Store, then run{' '}
        <code>npm install -g browserzap@latest</code> and <code>browserzap setup</code> in Terminal. Setup needs no sudo.
        It writes Chrome&apos;s helper file for your user account (on macOS under{' '}
        <code>~/Library/Application Support/Google/Chrome/NativeMessagingHosts</code>, on Linux under{' '}
        <code>~/.config/google-chrome/NativeMessagingHosts</code>). Your data lives in{' '}
        <code>~/.config/BrowserZap</code>.
      </p>
      <p>
        BrowserZap has been tested on real Mac and Linux machines; CI runs the test suite on Windows and Linux on every
        pull request that changes code, and macOS is run by hand before releases. If anything goes wrong, please send the exact error to{' '}
        <a href="mailto:hello@browserzap.com?subject=BrowserZap%20on%20macOS%2FLinux">hello@browserzap.com</a>.
      </p>
    </DocsPage>
  );
}
