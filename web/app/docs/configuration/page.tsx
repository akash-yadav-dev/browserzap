import type { Metadata } from 'next';
import { DocsPage, NextBadge } from '@/components/docs-nav';

export const metadata: Metadata = {
  title: 'Configuration',
  description:
    'BrowserZap’s environment variables (allowed sites, profile, auto-launch, retention, logging, port) and the CLI commands.',
  alternates: { canonical: 'https://browserzap.com/docs/configuration' },
};

const VARS: Array<[string, string, boolean?]> = [
  ['BROWSERZAP_ALLOWED_ORIGINS', 'Comma-separated sites the agent may act on, e.g. https://app.example.com. Everything else is refused (POLICY_BLOCKED).'],
  ['BROWSERZAP_TOOLS', 'Serve a smaller tool list: full (default), core, core-lite, core+debug or core+workflow. A tool left out is named in browser_status, never silently missing.'],
  ['BROWSERZAP_PROFILE', 'Pin this agent to one Chrome profile, by the name you gave it in the side panel (e.g. Work).'],
  ['BROWSERZAP_AUTO_LAUNCH', '0 stops BrowserZap opening Chrome when it is closed.'],
  ['BROWSERZAP_ALLOW_LINUX', 'Set to 1 to let the helper start BrowserZap inside WSL.'],
  ['BROWSERZAP_UPLOAD_DIR', 'Limit file_upload to files inside this folder.', true],
  ['BROWSERZAP_DOWNLOAD_DIR', 'Where Chrome saves downloads, if you changed it (default: your Downloads folder).', true],
  ['BROWSERZAP_SCREENSHOT_DAYS', 'Days to keep screenshots (default 7; 0 deletes them when the MCP server exits).'],
  ['BROWSERZAP_FEEDBACK_DAYS', 'Days to keep Comment mode batches (default 7).', true],
  ['BROWSERZAP_LOG', 'Session log: standard (default), verbose (adds summaries) or off. Never contains what you type.'],
  ['BROWSERZAP_BRIDGE_PORT', 'Port for the local bridge (default 9334); set the same port in the side panel settings.'],
  ['BROWSERZAP_HOME', 'Use another folder for BrowserZap’s data (testing, separate setups).'],
];

const COMMANDS: Array<[string, string, boolean?]> = [
  ['browserzap setup', 'One-time setup: register the helper with Chrome (and Edge), print the Chrome Web Store link, offer MCP entries for the clients it finds, and install a short agent guide (--yes, --no-guide, --project, --dev). Safe to repeat.'],
  ['browserzap doctor', 'Check the helper registration, the extension id, the launcher, the bridge and your MCP clients; add --json for an agent.'],
  ['browserzap profiles', 'Connected and known Chrome profiles, their versions and builds, the bridge port and the same fixes (--json for an agent; --forget clears remembered site-to-profile hints and last-used profile per folder).'],
  ['browserzap restart-bridge', 'Replace a bridge that will not pair (another install’s secret, an old version).', true],
  ['browserzap run <workflow> --params rows.csv', 'Run a saved workflow with no agent, one run per row (more than one row is Pro).'],
  ['browserzap --logs | --runs', 'The value-free session log (--timings prints p50/p90 per tool and phase over 7 days), or saved workflow run reports; each takes --json and a count.'],
  ['browserzap --screenshots', 'Show screenshot folder, file count, size and retention (--prune removes old screenshots now).'],
  ['browserzap --extension', 'Developer path: sync the built extension/ into the folder Chrome loads. A store install has no bundled extension.'],
  ['browserzap uninstall', 'Remove the helper registration and the agent guide; keeps your data.'],
  ['browserzap uninstall --purge', 'Also remove BrowserZap’s data folder (cannot be undone).'],
  ['browserzap --help', 'All commands, and the exact MCP configuration for your paths.'],
];

export default function Configuration() {
  return (
    <DocsPage current="/docs/configuration">
      <p className="eyebrow">Docs</p>
      <h1>Configuration</h1>
      <p className="text-muted">
        BrowserZap works without configuration. Environment variables go in your agent&apos;s MCP entry for
        BrowserZap (<code>&quot;env&quot;: {'{ … }'}</code>), so different agents can have different limits.
      </p>

      <h2>Environment variables</h2>
      <table>
        <tbody>
          {VARS.map(([name, text, next]) => (
            <tr key={name}>
              <td className="whitespace-nowrap"><code>{name}</code>{next ? <NextBadge /> : null}</td>
              <td>{text}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <pre>
        <code>{`"browserzap": {
  "command": "node",
  "args": ["C:\\\\…\\\\bridge-server\\\\index.js"],
  "env": { "BROWSERZAP_ALLOWED_ORIGINS": "https://app.example.com" }
}`}</code>
      </pre>

      <h2>Commands</h2>
      <table>
        <tbody>
          {COMMANDS.map(([name, text, next]) => (
            <tr key={name}>
              <td className="whitespace-nowrap"><code>{name}</code>{next ? <NextBadge /> : null}</td>
              <td>{text}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Where your data lives</h2>
      <p>
        <code>%LOCALAPPDATA%\BrowserZap</code> on Windows, <code>~/.config/BrowserZap</code> on macOS and Linux: the pairing secret, workflows, run reports,
        screenshots, Comment mode batches, the session log and your licence. Readable only by your user account.
        See <a href="/privacy">privacy</a> for what each one holds and never holds.
      </p>
    </DocsPage>
  );
}
