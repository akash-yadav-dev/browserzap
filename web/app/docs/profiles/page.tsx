import type { Metadata } from 'next';
import { DocsPage } from '@/components/docs-nav';

export const metadata: Metadata = {
  title: 'Chrome profiles',
  description:
    'Use BrowserZap in your work and personal Chrome profiles at once. Your agent chooses the account it acts in; BrowserZap refuses to guess.',
  alternates: { canonical: 'https://browserzap.com/docs/profiles' },
};

export default function Profiles() {
  return (
    <DocsPage current="/docs/profiles">
      <p className="eyebrow">Docs</p>
      <h1>Chrome profiles</h1>
      <p className="text-muted">
        Work and personal accounts usually live in different Chrome profiles. BrowserZap can be connected in all of
        them at once; each agent session acts in exactly one.
      </p>

      <h2>Set up</h2>
      <ol>
        <li>Install BrowserZap from the Chrome Web Store in each profile you want to use.</li>
        <li>
          Name each one in the side panel under <strong>Settings → Profile name</strong> (&quot;Work&quot;,
          &quot;Personal&quot;) — and optional aliases — so you and your agent can tell them apart.
        </li>
      </ol>
      <p>Each profile pairs by itself through the same helper; there is nothing else to configure.</p>

      <h2>How an agent chooses</h2>
      <ul>
        <li>With one profile connected, sessions use it.</li>
        <li>
          With more than one, the agent calls <code>browser_list_profiles</code> and{' '}
          <code>browser_select_profile</code> (matching by id, label, alias or a unique part of a name), or uses{' '}
          <code>browser_profile_probe</code> to find which profile has the site or project (read-only across up to 6
          profiles at once; you can opt a profile out in Settings). <code>browser_profile_info</code> lists tab count
          and top hosts only (never titles or page URLs).
        </li>
        <li>
          When it is still unclear, browser tools answer <code>PROFILE_REQUIRED</code> rather than guess which account
          you meant. Starting in 0.9.2, the profile a client last chose in a folder is reused automatically on its next
          session when it is connected; run <code>browserzap profiles --forget</code> to clear remembered profiles and
          site hints.
        </li>
        <li>
          Switching profiles mid-task closes the tabs open in the old profile and requires explicit{' '}
          <code>rebind: true</code>; a session never moves silently.
        </li>
        <li>
          To pin an agent to one profile, set <code>BROWSERZAP_PROFILE</code> in its MCP configuration to the name
          you gave that profile, such as <code>Work</code>. Run <code>browserzap profiles</code> from a terminal to see
          connected and previously known profiles.
        </li>
      </ul>
    </DocsPage>
  );
}
