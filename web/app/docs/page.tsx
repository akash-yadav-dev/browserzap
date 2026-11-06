import type { Metadata } from 'next';
import { CopyPrompt } from '@/components/copy-prompt';
import { DocsPage } from '@/components/docs-nav';
import { SITE } from '@/lib/site';

export const metadata: Metadata = {
  title: { absolute: 'Getting started: connect your AI agent to Chrome — BrowserZap' },
  description:
    'Add BrowserZap from the Chrome Web Store, then let your AI agent finish the setup with one copied prompt, or run two commands yourself. Works with Claude Code, Codex, Cursor and any MCP app. About five minutes. Windows is supported; macOS and Linux are in early testing.',
  alternates: { canonical: 'https://browserzap.com/docs' },
};

const STORE_URL = 'https://chromewebstore.google.com/detail/bbnmhaonicbmljhbahimpgfafbjoijpe';

// Written for any MCP agent, not one product: it names the commands, says when to stop and ask, and ends with a
// check the agent can run itself. `browserzap setup` without a terminal only lists the client changes it would make;
// `--yes` applies them (bridge-server/setup.js), so the agent shows the list and asks first.
const SETUP_PROMPT = `Please set up BrowserZap on this computer, so you can use my Chrome browser through MCP.
I have already added the BrowserZap extension to Chrome from the Chrome Web Store.
Guide: https://browserzap.com/docs

Run these steps in a terminal, one at a time, and tell me the result of each:

1. Check the system and Node.js. BrowserZap supports Windows 10 and 11. On macOS or Linux it is in early testing: tell me, and add \`--force\` in step 2, because the npm package is still marked Windows-only. Then run \`node --version\`. It must be version 22 or newer. If Node.js is missing or older, stop and ask me to install it from https://nodejs.org.
2. Install the BrowserZap companion: run \`npm install -g browserzap@latest\` (on macOS or Linux: \`npm install -g browserzap@latest --force\`).
3. Register it with Chrome: run \`browserzap setup\`. It needs no administrator rights. It also lists the MCP entries it can add for Claude Code, Codex CLI or Cursor. Show me that list. If I say yes, run \`browserzap setup --yes\` to add them.
4. If the app you are running in is not in that list (for example Claude Desktop, Windsurf, Cline, Gemini CLI or VS Code), add BrowserZap to your own MCP settings as a stdio server. Run \`browserzap --help\` and use the "browserzap" entry it prints under "MCP config" (command "node" and the path it shows). Tell me which file you changed.
5. Check the setup: run \`browserzap doctor\`. Every line should say PASS. If a line says FAIL, follow the fix it prints, then run it again.
6. Tell me to restart this app and to click the BrowserZap icon in Chrome's toolbar. When the side panel says Connected, call the BrowserZap tool \`browser_status\` to confirm that you can reach my browser.

Do not change any other settings. Never ask me for a token or a password: BrowserZap pairs by itself.
If a step fails on macOS or Linux, show me the exact error so I can report it to hello@browserzap.com.`;

export default function GettingStarted() {
  return (
    <DocsPage current="/docs">
      <p className="eyebrow">Docs · version {SITE.version}</p>
      <h1>Getting started</h1>
      <p className="text-muted">
        When you finish this page, you can ask your AI agent to do a task in the browser, and watch it open a tab in your
        own Chrome, already signed in to your accounts. Anything risky, like sending or paying, waits for your OK. Setup
        takes about five minutes.
      </p>
      <p>
        BrowserZap works with any AI app that supports <strong>MCP</strong> (Model Context Protocol, the standard way AI
        apps connect to tools): Claude Code, the Codex CLI, Cursor, Claude Desktop, Windsurf and others.
      </p>

      <h2>What you need</h2>
      <ul>
        <li>
          Windows 10 or 11. <strong>macOS and Linux are in early testing</strong>: the code for both passes our automated
          tests, and we are now trying it on real machines. The steps are the same, with one extra word when you install
          (below). See <a href="/docs/platforms">platforms</a>.
        </li>
        <li>Google Chrome.</li>
        <li>
          Node.js 22 or newer, 24 recommended, from <a href="https://nodejs.org" rel="noopener noreferrer">nodejs.org</a>.
          BrowserZap&apos;s small companion program runs on it.
        </li>
        <li>An AI app that supports MCP.</li>
      </ul>

      <h2>1. Add the extension to Chrome</h2>
      <p>
        Open BrowserZap in the{' '}
        <a href={STORE_URL} rel="noopener noreferrer">Chrome Web Store</a> and press <strong>Add to Chrome</strong>.
        Chrome keeps it up to date. Microsoft Edge can install it from the same page.
      </p>
      <p>
        Do this step yourself, whichever path you pick next. An AI agent cannot add a Chrome extension for you, because
        Chrome asks you to confirm it.
      </p>

      <h2>2. Install the companion: pick one way</h2>
      <p>
        The extension needs a small companion program on your computer. It connects your AI app to Chrome, and it only
        listens on your own machine (127.0.0.1). You can let your AI agent install it, or do it yourself. Both end in the
        same place.
      </p>

      <h3>Option A: let your AI agent do it</h3>
      <p>
        Copy this prompt and paste it into your AI agent, in any app that can run terminal commands (Claude Code, Codex,
        Cursor and most coding agents can). The agent installs the companion, connects itself, checks the result, and
        asks you before it changes any settings.
      </p>
      <CopyPrompt text={SETUP_PROMPT} place="docs-setup" label="Setup prompt" />
      <p className="text-muted">
        Read it before you paste it: it only runs the commands in Option B, plus a check. When the agent tells you to,
        restart the app and open the side panel (step 3).
      </p>

      <h3>Option B: do it yourself</h3>
      <p>Open a terminal (PowerShell on Windows, Terminal on macOS or Linux) and run:</p>
      <pre>
        <code>{`npm install -g browserzap@latest
browserzap setup`}</code>
      </pre>
      <p>
        <strong>On macOS or Linux (early testing)</strong>, add <code>--force</code> to the first command:{' '}
        <code>npm install -g browserzap@latest --force</code>. The npm package is still marked Windows-only, and{' '}
        <code>--force</code> tells npm to install it anyway. If anything goes wrong, please send the exact error to{' '}
        <a href="mailto:hello@browserzap.com?subject=BrowserZap%20on%20macOS%2FLinux">hello@browserzap.com</a>.
      </p>
      <p>
        <code>browserzap setup</code> does two things. It is safe to run again at any time.
      </p>
      <ol>
        <li>
          It registers a small helper with Chrome, for your user account only, so it needs no administrator rights. The
          extension uses this helper to start the companion and pair with it, so <strong>there is no token to copy</strong>.
        </li>
        <li>
          It looks for Claude Code, the Codex CLI and Cursor, shows you the exact entry it would add for BrowserZap, and
          adds it only after you answer <code>y</code>.
        </li>
      </ol>
      <p>
        If your AI app is not one of those three, add BrowserZap to it by hand. <code>browserzap --help</code> prints the
        entry to use. Most apps take this JSON in their MCP settings:
      </p>
      <pre>
        <code>{`{
  "mcpServers": {
    "browserzap": {
      "command": "node",
      "args": ["<the index.js path printed by browserzap --help>"]
    }
  }
}`}</code>
      </pre>
      <p>For Claude Code, the same thing is one command:</p>
      <pre>
        <code>{`claude mcp add browserzap --scope user -- node "<the same index.js path>"`}</code>
      </pre>
      <p>The entry never contains a secret: BrowserZap authenticates with the companion by itself.</p>
      <p className="text-muted">
        The npm package holds the companion and the MCP server. It does not include the extension, which comes only from
        the Chrome Web Store. If the extension is missing, <code>setup</code> prints the store link.
      </p>

      <h2>3. Open the side panel</h2>
      <p>
        Restart your AI app so it loads BrowserZap. Then click the BrowserZap icon in Chrome&apos;s toolbar. If you do not
        see it, open the puzzle-piece menu and pin it. The side panel turns <strong>green</strong> and says{' '}
        <strong>Connected</strong> when everything works.
      </p>

      <h2>4. Try it</h2>
      <p>Ask your agent for something that needs the browser. Start small:</p>
      <ul>
        <li>&quot;Open example.com and tell me what the main heading says.&quot;</li>
        <li>&quot;Search Wikipedia for &apos;Model Context Protocol&apos; and summarise the first paragraph.&quot;</li>
        <li>&quot;In my GitHub notifications, list the unread ones from this week.&quot; (This one uses your login.)</li>
        <li>&quot;Fill in the contact form on this page, but let me approve before sending.&quot;</li>
      </ul>
      <p>
        If Chrome is closed, the first browser request opens it. While the agent works, you can see it: a small cursor
        shows where it acts, a pill at the top of the page says an agent is in control, and its tabs sit in a labelled{' '}
        <strong>BrowserZap</strong> tab group. Press <strong>Stop</strong> on the pill at any time to take over.
      </p>

      <h2>5. If something does not work</h2>
      <pre>
        <code>{`browserzap doctor`}</code>
      </pre>
      <p>
        Every line should say PASS. A line that says FAIL also says how to fix it. The{' '}
        <a href="/docs/troubleshooting">troubleshooting</a> page covers the common cases. Still stuck, or missing a
        feature? Email <a href="mailto:hello@browserzap.com?subject=BrowserZap%20setup">hello@browserzap.com</a>.
      </p>

      <h2>Update</h2>
      <pre>
        <code>{`npm install -g browserzap@latest
browserzap setup`}</code>
      </pre>
      <p>
        Chrome updates the extension by itself from the Chrome Web Store, so there is nothing to reload. Your workflows,
        run reports and settings are kept. If the extension is older than the companion, the agent&apos;s status result
        says so. To update right away, open <code>chrome://extensions</code> and press <strong>Update</strong>.
      </p>

      <h2>For developers: a build from source</h2>
      <p className="text-muted">
        From a source checkout, <code>npm run build</code> writes <code>extension/</code>. Load it with{' '}
        <strong>Load unpacked</strong> in <code>chrome://extensions</code> (turn on Developer mode). Run{' '}
        <code>browserzap setup --dev</code> once so the helper accepts that build. A plain <code>setup</code> goes back to
        the store extension only.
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
