import type { Metadata } from 'next';
import { DocsPage } from '@/components/docs-nav';
import { SITE } from '@/lib/site';

export const metadata: Metadata = {
  title: { absolute: 'Getting started: connect your AI agent to Chrome — BrowserZap' },
  description:
    'Install BrowserZap from the Chrome Web Store, add the companion program from npm and give Claude Code, Codex or Cursor your own Chrome. About five minutes on Windows.',
  alternates: { canonical: 'https://browserzap.com/docs' },
};

export default function GettingStarted() {
  return (
    <DocsPage current="/docs">
      <p className="eyebrow">Docs · version {SITE.version}</p>
      <h1>Getting started</h1>
      <p className="text-muted">
        About five minutes. BrowserZap lets the AI agent on your computer (Claude Code, the Codex CLI,
        Cursor or any other MCP client) work in the Chrome you already use: your tabs, your logins,
        your approval.
      </p>

      <h2>What you need</h2>
      <ul>
        <li>Windows 10 or 11 (macOS and Linux are not supported yet; see <a href="/docs/platforms">platforms</a>)</li>
        <li>Google Chrome</li>
        <li>
          Node.js 22 or newer, 24 recommended (<a href="https://nodejs.org" rel="noopener noreferrer">nodejs.org</a>)
        </li>
        <li>An MCP client: Claude Code, Codex CLI, Cursor or another</li>
      </ul>

      <h2>1. Install</h2>
      <p>
        <strong>Add the extension from the{' '}
        <a href="https://chromewebstore.google.com/detail/bbnmhaonicbmljhbahimpgfafbjoijpe" rel="noopener noreferrer">
          Chrome Web Store
        </a>
        .</strong> Chrome keeps it updated, and Microsoft Edge can install it from there too.
      </p>
      <p>
        Then install the companion program — the local bridge and the MCP server — with Node.js 22 or newer:
      </p>
      <pre>
        <code>{`npm install -g browserzap
browserzap setup`}</code>
      </pre>
      <p>
        <code>browserzap setup</code> does two things, and it is safe to run again at any time:
      </p>
      <ol>
        <li>
          Registers a small helper with Chrome for your Windows user only (no administrator rights).
          The extension uses it to start the local bridge and pair itself:{' '}
          <strong>there is no token to copy</strong>.
        </li>
        <li>
          Finds Claude Code, Codex CLI and Cursor, shows the exact entry it would add for BrowserZap,
          and adds it only after you answer <code>y</code>.
        </li>
      </ol>
      <p>
        The npm package contains the bridge, the helper and the MCP server — not the extension. If the
        extension is not installed yet, <code>setup</code> prints the store link.
      </p>

      <h2>2. Open the side panel</h2>
      <p>
        Click the BrowserZap icon in Chrome&apos;s toolbar (pin it from the extensions menu if it is
        hidden). The side panel turns <strong>green</strong> when it is connected.
      </p>
      <p className="text-muted">
        <em>Developer path only:</em> from a source checkout, <code>npm run build</code> writes{' '}
        <code>extension/</code>, which you can load with <strong>Load unpacked</strong> in{' '}
        <code>chrome://extensions</code> (Developer mode). Run <code>browserzap setup --dev</code>{' '}
        once so the helper accepts that build; a plain <code>setup</code> goes back to the store
        extension only.
      </p>

      <h2>3. Connect your agent</h2>
      <p>
        If you said yes during setup, you are done: restart your agent app. To add it by hand, for
        Claude Code:
      </p>
      <pre>
        <code>{`claude mcp add browserzap --scope user -- node "<path>\\bridge-server\\index.js"`}</code>
      </pre>
      <p>
        <code>browserzap --help</code> prints that path and the exact JSON entry for other clients
        (<code>{`"command": "node", "args": ["…\\bridge-server\\index.js"]`}</code>). Your client
        configuration never contains a secret: the MCP server authenticates to the local bridge by
        itself.
      </p>

      <h2>4. Try it</h2>
      <p>Ask your agent something that needs the browser:</p>
      <ul>
        <li>&quot;Open example.com and tell me what the main heading says.&quot;</li>
        <li>&quot;Search Wikipedia for &apos;Model Context Protocol&apos; and summarise the first paragraph.&quot;</li>
        <li>&quot;In my GitHub notifications, list the unread ones from this week.&quot; (uses your login)</li>
        <li>&quot;Fill in the contact form on this page, but let me approve before sending.&quot;</li>
      </ul>
      <p>
        If Chrome is closed, the first browser request opens it. While the agent works, a small
        cursor shows where it acts, a pill at the top of the page says an agent is in control, and
        its tabs sit in a labelled <strong>BrowserZap</strong> tab group. Press <strong>Stop</strong>{' '}
        on the pill at any time to take over.
      </p>

      <h2>5. Check everything</h2>
      <pre>
        <code>{`browserzap doctor`}</code>
      </pre>
      <p>
        Every line should say PASS. If one does not, it says what to do; see{' '}
        <a href="/docs/troubleshooting">troubleshooting</a>.
      </p>

      <h2>Update</h2>
      <pre>
        <code>{`npm install -g browserzap@latest
browserzap setup`}</code>
      </pre>
      <p>
        Chrome updates the extension from the Chrome Web Store by itself, so nothing to reload. Your
        workflows, run reports and settings are kept. If the extension is older than the companion
        program, the agent&apos;s status result says so; to update now, open{' '}
        <code>chrome://extensions</code> and press <strong>Update</strong>.
      </p>

      <h2>Next</h2>
      <ul>
        <li><a href="/docs/how-it-works">How it works</a>: sessions, tabs, approvals and hand-offs</li>
        <li><a href="/docs/tools">Tools</a>: everything your agent can call</li>
        <li><a href="/docs/workflows">Workflows</a>: record a task once, replay it with new values</li>
      </ul>
    </DocsPage>
  );
}
