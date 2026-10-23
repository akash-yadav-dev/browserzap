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

        <h2>You are in control, and responsible</h2>
        <p>
          BrowserZap acts in your browser on instructions from an AI agent that you choose and
          configure. You are responsible for what you ask it to do, for the sites you use it on, and
          for following those sites' terms. BrowserZap asks for your approval before actions it
          recognises as consequential (submitting, sending, deleting, paying), but it cannot
          recognise every risky action. Review what your agent does.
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
