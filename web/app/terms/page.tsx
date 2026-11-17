import type { Metadata } from 'next';

export const metadata: Metadata = {
  // `absolute` keeps the source <title> verbatim: the root layout's
  // '%s · BrowserZap' template would otherwise append a second suffix.
  title: { absolute: 'Terms — BrowserZap' },
  description: 'Terms for using BrowserZap: the Free plan and BrowserZap Pro.',
  alternates: { canonical: 'https://browserzap.com/terms' },
  // The source page carries <meta name="robots" content="noindex">.
  robots: { index: false, follow: true },
};

export default function TermsPage() {
  return (
    <main id="main" className="wrap py-16 sm:py-20">
      <article className="prose-doc max-w-3xl">
        <h1>Terms of use</h1>
        <p className="text-muted">
          Draft, effective 23 October 2026. These terms will be finalised before BrowserZap Pro goes
          on sale.
        </p>

        <h2>The software</h2>
        <p>
          BrowserZap (the Chrome extension, the bridge and MCP server, and BrowserZap Pro) is
          proprietary software, licensed, not sold. You may use the Free plan at no charge within its
          published limits, and BrowserZap Pro with a valid licence for the plan and period you
          obtained. You may not copy, redistribute, resell, modify, or bypass its licence checks.
          Parts of BrowserZap are derived from open-source components (including Open Browser
          Control, MIT licence); those parts keep their own licences, listed with the software.
        </p>

        <h2>Plans and changes</h2>
        <p>
          What each plan includes, its limits and its price may change. We announce changes on this
          site before they take effect, and changes never apply retroactively to a Pro period you
          have already paid for.
        </p>

        <h2>Your responsibility</h2>
        <p>
          BrowserZap is a tool that you direct through an AI agent you choose and configure. It does
          not decide what to do on a page and does not act on its own. You are in control of the tab:
          Stop on the page and Take over in the side panel are yours to press, and the agent cannot
          press either.
        </p>
        <p>
          You are responsible for what you ask it to do, for the actions your agent takes in your
          browser, and for approving or denying the actions BrowserZap asks you about. BrowserZap asks
          for your approval before actions it recognises as consequential (submitting, sending,
          deleting, paying), but it cannot recognise every risky action. An approval is a safety aid,
          not a guarantee: read what it asks you about before you approve it, and review what the
          agent did afterwards. You are also responsible for the sites you use it on and for following
          those sites' terms.
        </p>
        <p>
          Use BrowserZap lawfully and within the terms of the sites you visit. It does not bypass
          CAPTCHAs, paywalls, sign-in checks or access controls: when a page asks for one of those,
          BrowserZap hands that step to you and waits.
        </p>
        <p>
          Content on other people's sites, the behaviour of those sites, and the output of the AI
          model behind your agent are outside BrowserZap's control, and we cannot vouch for them.
        </p>

        <h2>No warranty</h2>
        <p>
          BrowserZap is provided "as is", without warranty of any kind. To the extent the law allows,
          we are not liable for any loss arising from its use, including actions taken by an AI agent
          through it.
        </p>

        <h2>Pro licences</h2>
        <p>
          A Pro licence is for the plan and period you bought and is checked offline on your
          computer. Pricing, renewal and refunds will be shown at checkout before you pay.
        </p>

        <h2>Contact</h2>
        <p>
          <a href="mailto:hello@browserzap.com">hello@browserzap.com</a>
        </p>
      </article>
    </main>
  );
}
