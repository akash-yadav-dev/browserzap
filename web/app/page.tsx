import type { Metadata } from 'next';
import { JsonLd } from '@/components/json-ld';
import { faqSchema, softwareApplicationSchema } from '@/lib/schema';
import { NotifyForm } from '@/components/notify-form';
import { CopyCommand } from '@/components/copy-command';
import { ProductDemo } from '@/components/product-demo';
import { COMPETITORS, FAQS, releaseChip, SITE, storeLink, USE_CASES, WHATS_NEW_0_9_2, vsPath } from '@/lib/site';

export const metadata: Metadata = {
  title: { absolute: `${SITE.name}: ${SITE.tagline}` },
  description: SITE.description,
  alternates: { canonical: `${SITE.url}/` },
};

export default function HomePage() {
  return (
    <main id="main">
      <JsonLd data={[softwareApplicationSchema(), faqSchema(FAQS)]} />

      {/* Hero */}
      <section className="relative overflow-hidden">
        <div className="dot-grid pointer-events-none absolute inset-x-0 top-0 h-[520px]" aria-hidden="true"></div>
        <div className="wrap relative pt-10 pb-8 text-center sm:pt-12">
          {/* One quiet line: the version and "free". The platforms only from sm up (they are in the FAQ and setup guide). */}
          <p className="chip mx-auto max-w-full whitespace-nowrap text-[12.5px] sm:text-[13px]">
            <span className="size-1.5 rounded-full bg-ok" aria-hidden="true"></span>
            {releaseChip}<span aria-hidden="true">·</span><span className="font-medium text-ok">Free in early access</span>
            <span className="hidden sm:inline"><span aria-hidden="true">· </span>Chrome on Windows, macOS &amp; Linux</span>
          </p>
          <h1 className="display mx-auto mt-5 max-w-4xl text-[40px] leading-[1.04] sm:text-[58px]">MCP browser automation in the Chrome <span className="rounded-md bg-mark px-1">you already use</span></h1>
          <p className="lede mx-auto mt-4 max-w-2xl">Your AI agent works in your own signed-in Chrome, with exact clicks and your approval before anything risky.</p>
          <div className="mx-auto mt-7 flex max-w-sm flex-col gap-3 sm:max-w-none sm:flex-row sm:justify-center">
            <a href={storeLink('hero')} className="btn-primary w-full sm:w-auto" data-ml-goal="store_click" data-ml-goal-place="hero" rel="noopener">Add to Chrome, free <span aria-hidden="true">→</span></a>
            <a href="#demo" className="btn-ghost w-full sm:w-auto">See it work</a>
          </div>
          <p className="mt-3 text-[14px] text-muted">
            New here? <a href="/docs" className="font-medium text-brand no-underline hover:underline" data-ml-goal="signup_click">Read the five-minute setup guide →</a>
          </p>
        </div>
      </section>

      <ProductDemo />

      {/* Get started: clients, the one command, what stays local */}
      <section className="wrap pb-20 text-center sm:pb-24" aria-label="Get started">
          <div className="mx-auto w-full max-w-sm text-left">
            <p className="text-[12.5px] text-muted">After adding the extension, run once in a terminal:</p>
            <div className="mt-2"><CopyCommand lines={['npm install -g browserzap@latest', 'browserzap setup']} place="hero" /></div>
          </div>
          <div className="mt-8">
            <p className="text-[12.5px] text-muted">Works with any MCP client</p>
            <ul className="mx-auto mt-3 flex max-w-3xl flex-wrap justify-center gap-2 text-[13px]">
              {['Claude Code', 'Codex CLI', 'Cursor', 'Claude Desktop', 'Windsurf', 'Gemini CLI', 'Cline'].map((client) => (
                <li key={client} className="chip">{client}</li>
              ))}
            </ul>
            <p className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-1 text-[13px] text-muted">
              <span><span className="text-ok" aria-hidden="true">✓</span> Runs on your computer</span>
              <span><span className="text-ok" aria-hidden="true">✓</span> No cloud browser</span>
              <span><span className="text-ok" aria-hidden="true">✓</span> No copied cookies</span>
              <span><span className="text-ok" aria-hidden="true">✓</span> No telemetry</span>
            </p>
          </div>
      </section>

      {/* Stats */}
      <section className="wrap pb-24 sm:pb-32" aria-label="Measured results">
        <div className="ring-card mx-auto grid max-w-4xl divide-line px-4 py-8 text-center sm:grid-cols-3 sm:divide-x">
          <div className="py-4"><p className="font-serif text-[52px] leading-none tracking-[-0.04em]">0</p><p className="mt-3 text-[14px] text-muted">wrong clicks in 20 look-alike picks</p></div>
          <div className="py-4"><p className="font-serif text-[52px] leading-none tracking-[-0.04em]">~1 KiB</p><p className="mt-3 text-[14px] text-muted">per decision, vs 55–106 KiB snapshots</p></div>
          <div className="py-4"><p className="font-serif text-[52px] leading-none tracking-[-0.04em]">{SITE.tests}</p><p className="mt-3 text-[14px] text-muted">real-browser tests before every release</p></div>
        </div>
        <p className="mt-5 text-center text-[13px] text-muted">From our published comparison with simulated agents. <a href="/benchmarks">Method and limits</a></p>
      </section>

      {/* What it is — the short answer AI assistants can quote */}
      <section className="wrap pb-24 sm:pb-32" aria-labelledby="what-is">
        <div className="ring-card mx-auto max-w-3xl p-6 sm:p-8">
          <h2 id="what-is" className="text-[20px] font-semibold tracking-[-0.01em]">What is BrowserZap?</h2>
          <p className="mt-3 text-muted">BrowserZap is an MCP server plus a Chrome extension that lets an AI agent work in the browser you already use. It targets one exact element, refuses ambiguity, asks before anything that submits, sends, deletes or pays, and hands passwords and one-time codes to you. Everything runs on your computer.</p>
          <div className="mt-6 grid gap-2 sm:grid-cols-3">
            {[
              { href: '/use-cases', label: 'What people use it for' },
              { href: '/docs/how-it-works', label: 'How it works' },
              { href: '/compare', label: 'How it compares' },
            ].map((link) => (
              <a key={link.href} href={link.href} className="flex items-center justify-between rounded-xl border border-line bg-canvas px-4 py-3 text-[14px] font-medium no-underline hover:border-brand-line hover:bg-brand-soft">
                {link.label}<span className="text-brand" aria-hidden="true">→</span>
              </a>
            ))}
          </div>
        </div>
      </section>

      {/* Features */}
      <section className="wrap pb-24 sm:pb-32">
        <h2 className="display mx-auto max-w-2xl text-center text-[38px] leading-[1.08] sm:text-[52px]">Everything an agent needs to work in your browser</h2>
        <p className="lede mx-auto mt-5 max-w-xl text-center">Built for real accounts, not demos: exact targets, your approval, honest waits and repeatable workflows.</p>
        <div className="mt-14 grid gap-4 lg:grid-cols-3">
          <div className="bento lg:col-span-2">
            <h3 className="text-[19px] font-semibold tracking-[-0.01em]">Exact targeting, or nothing</h3>
            <p className="mt-1.5 max-w-lg text-muted">Three "Add to cart" buttons? Each is named by its card, row or form. An ambiguous target is refused with the candidates, never guessed.</p>
            <div className="ring-card mt-6 max-w-md p-4 font-mono text-[12.5px] leading-6"><span className="text-warn">TARGET_AMBIGUOUS</span> · 3 matches<br />1 · button "Add to cart" in "Trail Runner 1"<br />2 · button "Add to cart" in "Trail Runner 2"<br />3 · button "Add to cart" in "Trail Runner 3"</div>
          </div>
          <div className="bento">
            <h3 className="text-[19px] font-semibold tracking-[-0.01em]">You approve what matters</h3>
            <p className="mt-1.5 text-muted">Submit, send, delete and pay wait for you on a card beside the button and in the side panel (with per-site and Settings → Permissions rules; payments always ask). Stop takes control at any moment.</p>
            <div className="ring-card mt-6 p-4 text-[13px]"><p className="font-medium">Click "Send invoice"?</p><p className="mt-3 grid grid-cols-2 gap-2"><span className="rounded-lg bg-primary py-1.5 text-center text-primary-fg">Approve once</span><span className="rounded-lg border border-line py-1.5 text-center">Deny</span></p></div>
          </div>
          <div className="bento">
            <h3 className="text-[19px] font-semibold tracking-[-0.01em]">Slow sites, handled</h3>
            <p className="mt-1.5 text-muted">A step waits for what is actually blocking it — a request, a spinner, a disabled control, a late element — then retries that step in place. Since 0.6.</p>
            <ul className="ring-card mt-6 space-y-1 p-4 font-mono text-[12px]"><li>api_pending · GET /api/orders</li><li>still_rendering · "Loading…"</li><li>target_not_ready · disabled</li><li>click_no_effect · retried once</li></ul>
          </div>
          <div className="bento">
            <h3 className="text-[19px] font-semibold tracking-[-0.01em]">Record once, replay many</h3>
            <p className="mt-1.5 text-muted">Do a task once yourself, or let your agent. Replay it with new values, verify each step, and resume at the step that failed.</p>
            <div className="ring-card mt-6 p-4 text-[13px]"><p className="eyebrow">Recording · 4 steps</p><p className="mt-2">Open · Search · Fill {'{{email}}'} · Save</p></div>
          </div>
          <div className="bento">
            <h3 className="text-[19px] font-semibold tracking-[-0.01em]">Batches that don't stop <span className="badge-brand ml-1.5">Pro · planned</span></h3>
            <p className="mt-1.5 text-muted">Fifty people or rows in one run. A failure is reported with its step and cause, and the rest carry on.</p>
            <div className="ring-card mt-6 p-4 font-mono text-[12px] leading-6">✓ #1 · ✓ #2 · ✓ #3 · ✓ #4<br /><span className="text-warn">✗ #5</span> step 3 "Email" · not_on_page</div>
          </div>
          <div className="bento lg:col-span-2">
            <h3 className="text-[19px] font-semibold tracking-[-0.01em]">Work and personal profiles</h3>
            <p className="mt-1.5 max-w-lg text-muted">Connect every Chrome profile you use. An agent picks the account it acts in, and BrowserZap refuses to guess when more than one is connected.</p>
            <div className="mt-6 flex flex-wrap gap-2"><span className="chip"><span className="size-1.5 rounded-full bg-ok"></span>Work · this session</span><span className="chip"><span className="size-1.5 rounded-full bg-line"></span>Personal</span><span className="chip font-mono text-[12px]">PROFILE_REQUIRED until chosen</span></div>
          </div>
          <div className="bento">
            <h3 className="text-[19px] font-semibold tracking-[-0.01em]">Passwords stay yours</h3>
            <p className="mt-1.5 text-muted">Never types passwords, card numbers or one-time codes. It pauses, you finish, it carries on.</p>
          </div>
          <div className="bento lg:col-span-2">
            <h3 className="text-[19px] font-semibold tracking-[-0.01em]">Comment mode</h3>
            <p className="mt-1.5 max-w-lg text-muted">Click what is wrong on any page, write a note, and send every note to your coding agent at once, with the component, source file and a screenshot of each element. Nothing to install in your app.</p>
            <div className="ring-card mt-6 max-w-md p-4 font-mono text-[12.5px] leading-6"><span className="text-brand">1</span> · Header is too tall on mobile<br /><span className="text-muted">&lt;SiteHeader&gt; · src/components/SiteHeader.tsx:14</span></div>
            <p className="mt-4 text-[14px]"><a href="/docs/comment-mode">How Comment mode works</a></p>
          </div>
          <div className="bento">
            <h3 className="text-[19px] font-semibold tracking-[-0.01em]">Console and network</h3>
            <p className="mt-1.5 text-muted">Debugging your app? Your agent reads the console, failed requests, and — when it asks — one request’s headers and response body, with credentials redacted. Cookie and storage values are never read.</p>
            <ul className="ring-card mt-6 space-y-1 p-4 font-mono text-[12px]"><li>error · TypeError … app.js:118</li><li>POST /api/save · 500 · 412 ms</li></ul>
          </div>
          <div className="bento">
            <h3 className="text-[19px] font-semibold tracking-[-0.01em]">Files, both ways</h3>
            <p className="mt-1.5 text-muted">Attach a CV or invoice from your computer — keys, credentials and browser profiles are always refused, and you can require per-file approval in Settings → Permissions. A click that downloads says so and where the file went.</p>
          </div>
          <div className="bento lg:col-span-2">
            <h3 className="text-[19px] font-semibold tracking-[-0.01em]">Tabs that clean up, on every platform</h3>
            <p className="mt-1.5 max-w-lg text-muted">One main tab per conversation, side trips closed when done, everything in the group gone when the task or agent ends. A tab you shared or dragged out of the group stays yours. Chrome on Windows, macOS and Linux, and Microsoft Edge and WSL too.</p>
          </div>
        </div>
      </section>

      {/* What's new in 0.9.2 */}
      <section className="border-y border-line bg-surface">
        <div className="wrap py-24 sm:py-28">
          <p className="text-center"><span className="badge-ok">New in 0.9.2</span></p>
          <h2 className="display mx-auto mt-3 max-w-2xl text-center text-[38px] leading-[1.08] sm:text-[52px]">Faster pages, surer clicks and one-call forms</h2>
          <p className="lede mx-auto mt-5 max-w-xl text-center">0.9.2 returns as soon as pages are usable, checks where every press lands, answers post-click dialogs without freezing, and fills a form in one call.</p>
          <div className="mx-auto mt-12 grid max-w-4xl gap-4 sm:grid-cols-2">
            {WHATS_NEW_0_9_2.map((item) => (
              <div className="bento" key={item.title}>
                <h3 className="text-[17px] font-semibold tracking-[-0.01em]">{item.title}</h3>
                <p className="mt-1.5 text-[14px] text-muted">{item.body}</p>
              </div>
            ))}
          </div>
          <p className="mt-8 text-center text-[14px]"><a href="/docs/changelog">Full changelog</a></p>
        </div>
      </section>

      {/* Use cases */}
      <section className="wrap py-24 sm:py-32">
        <h2 className="display mx-auto max-w-2xl text-center text-[38px] leading-[1.08] sm:text-[52px]">What people use it for</h2>
        <p className="lede mx-auto mt-5 max-w-xl text-center">The work that has no API and no patience for copy-paste: a form for every row, a legacy portal, a page review, a debugging session.</p>
        <div className="mx-auto mt-12 grid max-w-4xl gap-4 sm:grid-cols-2">
          {USE_CASES.slice(0, 4).map((useCase) => (
            <a key={useCase.slug} href={`/use-cases#${useCase.slug}`} className="bento block h-full no-underline">
              <p className="text-[17px] font-semibold tracking-[-0.01em]">{useCase.title}</p>
              <p className="mt-2 text-[14px] text-muted">{useCase.body}</p>
            </a>
          ))}
        </div>
        <p className="mt-8 text-center text-[14px]"><a href="/use-cases">All use cases</a></p>
      </section>

      {/* Agents */}
      <section className="border-y border-line bg-surface">
        <div className="wrap grid gap-12 py-24 sm:py-28 lg:grid-cols-2 lg:items-center">
          <div>
            <h2 className="display text-[38px] leading-[1.08] sm:text-[48px]">Works with the agent you already use</h2>
            <p className="lede mt-5 max-w-lg">BrowserZap speaks the Model Context Protocol over stdio. One setup command gives your agent {SITE.tools} task-level tools: no screenshots to parse, no selectors to guess. <a href="/docs/tools">All tools</a></p>
            <div className="mt-7 flex flex-wrap gap-2 text-[13px]"><span className="chip">Claude Code · tested</span><span className="chip">Codex CLI · tested</span><span className="chip">Cursor</span><span className="chip">Claude Desktop</span><span className="chip">Windsurf</span><span className="chip">Gemini CLI</span><span className="chip">Cline</span></div>
          </div>
          <ol className="space-y-3 text-[14px]">
            <li className="ring-card flex items-baseline gap-4 p-4"><span className="font-mono text-muted">1</span><span>Look at the page <code className="ml-1 rounded bg-soft px-1.5 py-0.5 text-[12.5px]">page_inspect</code></span></li>
            <li className="ring-card flex items-baseline gap-4 p-4"><span className="font-mono text-muted">2</span><span>Act exactly <code className="ml-1 rounded bg-soft px-1.5 py-0.5 text-[12.5px]">element_click</code> <code className="rounded bg-soft px-1.5 py-0.5 text-[12.5px]">field_fill</code></span></li>
            <li className="ring-card flex items-baseline gap-4 p-4"><span className="font-mono text-muted">3</span><span>Wait for what matters <code className="ml-1 rounded bg-soft px-1.5 py-0.5 text-[12.5px]">wait_for_state</code></span></li>
            <li className="ring-card flex items-baseline gap-4 p-4"><span className="font-mono text-muted">4</span><span>Save it for next time <code className="ml-1 rounded bg-soft px-1.5 py-0.5 text-[12.5px]">workflow_record</code></span></li>
            <li className="ring-card flex items-baseline gap-4 p-4"><span className="font-mono text-muted">5</span><span>Run it for everyone <code className="ml-1 rounded bg-soft px-1.5 py-0.5 text-[12.5px]">workflow_run</code></span></li>
          </ol>
        </div>
      </section>

      {/* Local-first */}
      <section className="wrap py-24 sm:py-32">
        <h2 className="display mx-auto max-w-2xl text-center text-[38px] leading-[1.08] sm:text-[52px]">Local-first, on purpose</h2>
        <p className="lede mx-auto mt-5 max-w-xl text-center">There is no BrowserZap server. Nothing you do passes through us, because there&apos;s nothing to pass through.</p>
        <dl className="mx-auto mt-14 grid max-w-4xl gap-x-10 gap-y-8 sm:grid-cols-2">
          <div><dt className="font-semibold">Loopback only</dt><dd className="mt-1 text-muted">The bridge listens on 127.0.0.1 and accepts only connections that present this install&apos;s secret, which the extension gets from a local helper. Nothing to copy.</dd></div>
          <div><dt className="font-semibold">No code execution tool</dt><dd className="mt-1 text-muted">Agents get task-level tools. There is no "run this JavaScript", ever.</dd></div>
          <div><dt className="font-semibold">Nothing you type is logged</dt><dd className="mt-1 text-muted">Logs and reports record what was clicked and why it failed, never values.</dd></div>
          <div><dt className="font-semibold">Screenshots stay home</dt><dd className="mt-1 text-muted">Kept on your computer for 7 days, then deleted. Never uploaded by BrowserZap.</dd></div>
        </dl>
        <p className="mt-10 text-center text-[14px]"><a href="/security">Security</a> <span className="text-muted">·</span> <a href="/privacy">Privacy</a></p>
      </section>

      {/* Pricing */}
      <section id="pricing" className="border-y border-line bg-surface">
        <div className="wrap py-24 sm:py-28">
          <h2 className="display mx-auto max-w-2xl text-center text-[38px] leading-[1.08] sm:text-[52px]">Early access: everything is free</h2>
          <p className="lede mx-auto mt-5 max-w-2xl text-center">{SITE.earlyAccess}</p>
          <div className="mx-auto mt-14 grid max-w-4xl gap-4 md:grid-cols-2">
            <div className="flex flex-col rounded-3xl border border-line p-8">
              <p className="text-[15px] font-semibold">Early access <span className="badge-ok ml-1.5">Free now</span></p>
              <p className="mt-2 font-serif text-[44px] leading-none tracking-[-0.03em]">$0</p>
              <p className="mt-2 text-[14px] text-muted">Every feature, no account, no card</p>
              <ul className="mt-6 space-y-2.5 text-[14px]"><li><span className="mr-1.5 font-semibold text-ok" aria-hidden="true">✓</span>Every live browser tool for your agent</li><li><span className="mr-1.5 font-semibold text-ok" aria-hidden="true">✓</span>Approvals, hand-offs and Stop, free forever</li><li><span className="mr-1.5 font-semibold text-ok" aria-hidden="true">✓</span>Exact targeting, slow-site waits and in-place retries</li><li><span className="mr-1.5 font-semibold text-ok" aria-hidden="true">✓</span>Unlimited recorded workflows during early access, replayed from the panel, agent or terminal</li><li><span className="mr-1.5 font-semibold text-ok" aria-hidden="true">✓</span>Comment mode, console and network</li><li><span className="mr-1.5 font-semibold text-ok" aria-hidden="true">✓</span>File uploads (secret files blocked) and download tracking</li><li><span className="mr-1.5 font-semibold text-ok" aria-hidden="true">✓</span>Several Chrome profiles</li></ul>
              <div className="mt-auto space-y-3 pt-8">
                <a href={storeLink('pricing')} className="btn-primary w-full" data-ml-goal="store_click" data-ml-goal-place="pricing" rel="noopener">Add to Chrome, free</a>
                <p className="text-[12px] text-muted">Then run one command in a terminal. About five minutes, no account and no card. <a href="/docs">Setup guide</a></p>
              </div>
            </div>
            <div className="card-accent flex flex-col p-8">
              <p className="text-[15px] font-semibold">Pro <span className="badge-brand ml-1.5">Planned</span></p>
              <p className="mt-2 font-serif text-[36px] leading-none tracking-[-0.03em]">For automation at scale</p>
              <p className="mt-2 text-[14px] text-muted">Not on sale. Shaped by what early users vote for</p>
              <ul className="mt-6 space-y-2.5 text-[14px]"><li><span className="mr-1.5 text-brand" aria-hidden="true">◆</span>Many rows, unattended, with a report of what needs you</li><li><span className="mr-1.5 text-brand" aria-hidden="true">◆</span>Background and scheduled runs</li><li><span className="mr-1.5 text-brand" aria-hidden="true">◆</span>Run history and reports</li><li><span className="mr-1.5 text-brand" aria-hidden="true">◆</span>Workflow export, site lists and more</li></ul>
              <p className="mt-4 text-[14px]"><a href="/ideas" className="font-medium text-brand">Vote on the roadmap →</a></p>
              <div className="mt-auto pt-6"><NotifyForm source="pricing" compact /></div>
            </div>
          </div>
          <p className="mx-auto mt-6 max-w-xl text-center text-[13px] text-muted">Pro is not on sale and nothing you use today is taken away without notice here first. Safety controls are never paid features. BrowserZap is proprietary software, free during early access.</p>
        </div>
      </section>

      {/* Comparisons */}
      <section className="border-y border-line bg-surface">
        <div className="wrap py-24 sm:py-28">
          <h2 className="display mx-auto max-w-2xl text-center text-[38px] leading-[1.08] sm:text-[52px]">How it compares</h2>
          <p className="lede mx-auto mt-5 max-w-xl text-center">
            Balanced comparisons with the MCP browser servers, the built-in AI browsers and the automation
            frameworks, with sources and the date they were checked. See <a href="/compare">all comparisons</a>.
          </p>
          <ul className="mx-auto mt-12 grid max-w-4xl gap-4 sm:grid-cols-2">
            {COMPETITORS.map((competitor) => (
              <li key={competitor.slug}>
                <a href={vsPath(competitor.slug)} className="bento block h-full no-underline">
                  <p className="text-[17px] font-semibold tracking-[-0.01em]">BrowserZap vs {competitor.name}</p>
                  <p className="mt-2 text-[14px] text-muted">{competitor.bestFor}</p>
                </a>
              </li>
            ))}
            <li className="sm:col-span-2">
              <a href="/compare" className="btn-ghost w-full">Compare all eight tools</a>
            </li>
          </ul>
        </div>
      </section>

      {/* FAQ */}
      <section className="wrap py-24 sm:py-32">
        <div className="grid gap-10 lg:grid-cols-[1fr_2fr]">
          <h2 className="display text-[38px] leading-[1.08] sm:text-[48px]">Questions</h2>
          <div className="divide-y divide-line border-y border-line">
            {FAQS.map((item) => (
              <details key={item.q} className="group py-5">
                <summary className="flex cursor-pointer list-none items-center justify-between font-medium">
                  {item.q}
                  <span className="text-muted group-open:rotate-45 transition-transform" aria-hidden="true">+</span>
                </summary>
                <p className="mt-3 text-muted">{item.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* Closing CTA */}
      <section id="early-access" className="wrap pb-28 sm:pb-36">
        <div className="rounded-[32px] bg-soft px-6 py-16 text-center sm:py-20">
          <h2 className="display mx-auto max-w-2xl text-[40px] leading-[1.06] sm:text-[56px]">Show it once. Let it run.</h2>
          <p className="lede mx-auto mt-5 max-w-xl">Five minutes on Windows, macOS or Linux. Add the extension from the Chrome Web Store, install the companion, run setup, and ask your agent to open a page.</p>
          <div className="mx-auto mt-7 w-full max-w-sm"><CopyCommand lines={['npm install -g browserzap@latest', 'browserzap setup']} place="closing" /></div>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <a className="btn-primary" href={storeLink('closing')} data-ml-goal="store_click" data-ml-goal-place="closing" rel="noopener">Add to Chrome, free</a>
            <a className="btn-ghost" href="/docs" data-ml-goal="signup_click">Read the getting-started guide</a>
            <a className="btn-ghost" href="mailto:hello@browserzap.com?subject=BrowserZap">Email hello@browserzap.com</a>
          </div>
        </div>
      </section>

    </main>
  );
}
