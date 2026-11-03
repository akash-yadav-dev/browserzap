/**
 * The home page demo: what a person actually sees while an agent works in their tab with BrowserZap 0.7 —
 * Chrome's debugging bar, the agent's cursor, the "agent working" pill with Stop, the on-page approval and
 * hand-off cards, the side panel (Chat, Workflows, Point at page), and what the agent receives.
 * CSS-only tabs (radio inputs + :has in globals.css), no script.
 */

const TABS = [
  { id: 'click', label: 'Click', caption: 'Three look-alike buttons. The agent names the one in "Trail Runner 2" and BrowserZap checks the cart changed.' },
  { id: 'approve', label: 'Approve', caption: 'Paying, sending, deleting and submitting wait for you, on the page and in the panel. Nothing is clicked until you approve.' },
  { id: 'handoff', label: 'Your turn', caption: 'Passwords, card numbers and one-time codes are never typed by the agent. It hands you the field, you press Done.' },
  { id: 'point', label: 'Point at page', caption: 'Click what is wrong and leave a note. Your agent gets each note with the element, its component and a screenshot.' },
  { id: 'replay', label: 'Replay', caption: 'Record a task once, replay it with new values. Each step is verified; a risky step still waits for you.' },
] as const;

function Cursor() {
  return (
    <svg className="pointer-events-none absolute -right-3 -bottom-4 size-6 drop-shadow" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 3l15 7.5-6.2 1.6L10.5 19z" fill="var(--bz-brand)" stroke="var(--bz-surface)" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

function Pin({ n }: { n: number }) {
  return <span className="absolute -top-2.5 -left-2.5 grid size-5 place-items-center rounded-full bg-brand text-[11px] font-semibold text-white dark:text-canvas" aria-hidden="true">{n}</span>;
}

function Shoe({ tint }: { tint: string }) {
  return (
    <div className={`grid aspect-[4/3] place-items-center rounded-lg ${tint}`} aria-hidden="true">
      <svg viewBox="0 0 64 32" className="w-3/5 opacity-70" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 24h52a4 4 0 0 0 4-4c0-3-3-5-7-5.5L38 12 30 4h-6l-2 6-8-2-6 3-4 9z" />
        <path d="M4 28h56" />
      </svg>
    </div>
  );
}

function Step({ state, children }: { state: 'ok' | 'wait' | 'idle'; children: React.ReactNode }) {
  const icon = state === 'ok' ? <span className="text-ok">✓</span> : state === 'wait' ? <span className="text-warn">●</span> : <span className="text-muted">○</span>;
  return <li className="flex items-start gap-2 rounded-lg bg-surface px-3 py-2 ringed"><span className="mt-px w-3 shrink-0 text-center" aria-hidden="true">{icon}</span><span>{children}</span></li>;
}

export function ProductDemo() {
  return (
    <section id="demo" className="wrap pb-24 sm:pb-32" aria-labelledby="demo-title">
      <h2 id="demo-title" className="display mx-auto max-w-2xl text-center text-[34px] leading-[1.1] sm:text-[44px]">Watch it work in your own tab</h2>
      <p className="lede mx-auto mt-4 max-w-xl text-center">What you see while your agent works, and what your agent gets back.</p>

      <div className="demo mt-10">
        {TABS.map((tab, index) => (
          <input key={tab.id} type="radio" name="demo" id={`d-${tab.id}`} className="sr-only" defaultChecked={index === 0} />
        ))}

        <div className="demo-tabs mx-auto mb-3 flex w-fit max-w-full flex-wrap justify-center gap-1 rounded-2xl bg-soft p-1.5" role="presentation">
          {TABS.map((tab) => <label key={tab.id} htmlFor={`d-${tab.id}`}>{tab.label}</label>)}
        </div>
        <div className="mx-auto mb-6 min-h-12 max-w-2xl text-center text-[14px] text-muted">
          {TABS.map((tab) => <p key={tab.id} data-panel={tab.id}>{tab.caption}</p>)}
        </div>

        <div className="ring-card overflow-hidden">
          {/* Browser chrome */}
          <div className="flex items-center gap-3 border-b border-line bg-soft px-4 py-2.5">
            <div className="flex gap-1.5" aria-hidden="true"><span className="size-2.5 rounded-full bg-line"></span><span className="size-2.5 rounded-full bg-line"></span><span className="size-2.5 rounded-full bg-line"></span></div>
            <div className="mx-auto flex min-w-0 items-center gap-2 rounded-lg bg-surface px-3 py-1 font-mono text-[12px] text-muted ringed"><span aria-hidden="true">🔒</span><span className="truncate">shop.example/running/trail-shoes</span></div>
            <span className="badge-brand hidden sm:inline-flex">BrowserZap · Claude Code</span>
          </div>
          {/* Chrome's own bar: shown the whole time an agent can act */}
          <div className="flex items-center justify-center gap-3 border-b border-warn-line bg-warn-soft px-4 py-1.5 text-[12.5px]">
            <span>&ldquo;BrowserZap&rdquo; started debugging this browser</span>
            <span className="rounded-md border border-warn-line bg-surface px-2 py-0.5 text-[12px] font-medium">Cancel</span>
          </div>

          <div className="grid lg:grid-cols-[1fr_320px]">
            {/* The page the agent works on */}
            <div className="relative p-5 pb-16 sm:p-7 sm:pb-16">
              <p className="text-[13px] text-muted">Running › Trail shoes</p>
              <p className="relative mt-1 w-fit text-[20px] font-semibold tracking-[-0.01em]">
                <span className="demo-mark-title rounded-md px-1 -mx-1">Trail shoes</span>
                <span data-panel="point"><Pin n={1} /></span>
              </p>

              <div className="mt-4 grid gap-3 sm:grid-cols-3">
                {[
                  { name: 'Trail Runner 1', price: '$79.00', tint: 'bg-brand-soft text-brand' },
                  { name: 'Trail Runner 2', price: '$89.00', tint: 'bg-ok-soft text-ok' },
                  { name: 'Trail Runner 3', price: '$99.00', tint: 'bg-warn-soft text-warn' },
                ].map((shoe, index) => (
                  <div key={shoe.name} className="rounded-xl border border-line bg-surface p-3">
                    <Shoe tint={shoe.tint} />
                    <p className="mt-3 text-[14px] font-medium">{shoe.name}</p>
                    <p className="relative w-fit text-[13px] text-muted">
                      <span className={index === 1 ? 'demo-mark-price rounded px-0.5 -mx-0.5' : ''}>{shoe.price}</span>
                      {index === 1 && <span data-panel="point"><Pin n={2} /></span>}
                    </p>
                    <span className={`relative mt-3 block rounded-lg border border-line py-1.5 text-center text-[13px] ${index === 1 ? 'demo-target-add' : ''}`}>
                      Add to cart
                      {index === 1 && <span data-panel="click"><Cursor /></span>}
                    </span>
                  </div>
                ))}
              </div>

              {/* Cart, or the sign-in step for the hand-off */}
              <div data-panel="click approve point replay" className="mt-4">
                <div className="flex items-center justify-between rounded-xl border border-line bg-surface px-4 py-3 text-[14px]">
                  <span><span className="text-muted">Cart</span> · <span data-panel="point">empty</span><span data-panel="click approve replay">Trail Runner 2 · $89.00</span></span>
                  <span className="demo-target-buy relative rounded-lg bg-primary px-3 py-1.5 text-[13px] text-primary-fg">
                    Place order
                    <span data-panel="approve replay"><Cursor /></span>
                    {/* On-page approval card, beside the element it names */}
                    <span data-panel="approve" className="absolute right-0 bottom-full mb-3 w-64 rounded-xl border border-warn-line bg-surface p-3 text-left text-fg shadow-lg">
                      <span className="badge-warn">Needs your approval</span>
                      <span className="mt-2 block text-[13px] font-medium">Click &ldquo;Place order&rdquo;</span>
                      <span className="block text-[12px] text-muted">Payment · shop.example · this button only</span>
                      <span className="mt-2.5 grid grid-cols-2 gap-2 text-[12.5px]">
                        <span className="rounded-lg bg-primary py-1.5 text-center text-primary-fg">Approve once</span>
                        <span className="rounded-lg border border-line py-1.5 text-center">Deny</span>
                      </span>
                    </span>
                  </span>
                </div>
              </div>
              <div data-panel="handoff" className="mt-4">
                <div className="rounded-xl border border-line bg-surface px-4 py-3 text-[14px]">
                  <p className="font-medium">Sign in to place your order</p>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    <span className="rounded-lg border border-line px-3 py-1.5 text-[13px]">you@example.com</span>
                    <span className="demo-target-pass relative rounded-lg border px-3 py-1.5 text-[13px] text-muted">
                      Password
                      <span className="absolute right-0 bottom-full mb-3 w-60 rounded-xl border border-brand-line bg-surface p-3 text-left text-fg shadow-lg">
                        <span className="badge-brand">Your turn</span>
                        <span className="mt-2 block text-[13px]">Type your password here. The agent never sees it.</span>
                        <span className="mt-2.5 block rounded-lg bg-primary py-1.5 text-center text-[12.5px] text-primary-fg">Done</span>
                      </span>
                    </span>
                  </div>
                </div>
              </div>

              {/* The "agent in control" pill: the one overlay the person can always press */}
              <div data-panel="click approve handoff replay" className="absolute inset-x-0 bottom-4">
                <div className="mx-auto flex w-fit items-center gap-2 rounded-full bg-primary py-1 pr-1 pl-3 text-[12px] text-primary-fg shadow-lg">
                  <span className="size-1.5 animate-pulse rounded-full bg-ok" aria-hidden="true"></span>
                  BrowserZap · agent working
                  <span className="rounded-full border border-bad-line bg-bad-soft px-2.5 py-0.5 font-medium text-bad">Stop</span>
                </div>
              </div>
              <div data-panel="point" className="absolute inset-x-0 bottom-4">
                <p className="mx-auto w-fit rounded-full border border-brand-line bg-brand-soft px-3 py-1 text-[12px] text-brand">Point at page · click an element to leave a note</p>
              </div>
            </div>

            {/* BrowserZap side panel */}
            <aside className="flex flex-col border-t border-line bg-soft lg:border-t-0 lg:border-l" aria-label="BrowserZap side panel (illustration)">
              <div className="flex items-center justify-between border-b border-line px-4 py-3">
                <p className="text-[13px] font-semibold">BrowserZap</p>
                <span className="badge-ok"><span className="size-1.5 rounded-full bg-ok" aria-hidden="true"></span>Connected</span>
              </div>
              <div className="flex gap-4 border-b border-line px-4 text-[13px]">
                <span data-panel="click approve handoff point" className="border-b-2 border-fg py-2 font-medium">Chat</span>
                <span data-panel="replay" className="py-2 text-muted">Chat</span>
                <span data-panel="click approve handoff point" className="py-2 text-muted">Workflows</span>
                <span data-panel="replay" className="border-b-2 border-fg py-2 font-medium">Workflows</span>
              </div>

              <div className="flex-1 space-y-2 p-4 text-[13px]">
                <ol data-panel="click approve handoff" className="space-y-2">
                  <Step state="ok">Read the page</Step>
                  <Step state="ok">Added Trail Runner 2 to the cart</Step>
                  <li data-panel="approve"><ol><Step state="wait">Waiting for you: Place order</Step></ol></li>
                  <li data-panel="handoff"><ol><Step state="wait">Your turn: the password field</Step></ol></li>
                </ol>
                <div data-panel="point" className="space-y-2">
                  <p className="text-[12px] text-muted">2 notes on this page</p>
                  <div className="rounded-lg bg-surface p-3 ringed"><p className="flex gap-2"><span className="badge-brand">1</span>Make the title bigger on mobile</p><p className="mt-1.5 font-mono text-[11.5px] text-muted">&lt;PageTitle&gt; · src/Title.tsx:12</p></div>
                  <div className="rounded-lg bg-surface p-3 ringed"><p className="flex gap-2"><span className="badge-brand">2</span>Show the price with tax</p><p className="mt-1.5 font-mono text-[11.5px] text-muted">&lt;Price&gt; · src/Price.tsx:8</p></div>
                </div>
                <div data-panel="replay" className="space-y-2">
                  <p className="font-medium">Reorder shoes <span className="badge-ok ml-1">Running</span></p>
                  <ol className="space-y-2">
                    <Step state="ok">Open the shop</Step>
                    <Step state="ok">Add <code className="text-brand">{'{{model}}'}</code></Step>
                    <Step state="ok">Fill <code className="text-brand">{'{{size}}'}</code></Step>
                    <Step state="wait">Place order · waits for you</Step>
                  </ol>
                </div>
              </div>

              {/* Docked at the bottom, like the real panel */}
              <div className="border-t border-line p-3">
                <div data-panel="approve" className="rounded-xl border border-warn-line bg-warn-soft p-3 text-[12.5px]">
                  <p className="font-medium">Approve &ldquo;Place order&rdquo;?</p>
                  <p className="mt-2 grid grid-cols-2 gap-2"><span className="rounded-lg bg-primary py-1.5 text-center text-primary-fg">Approve once</span><span className="rounded-lg border border-line bg-surface py-1.5 text-center">Deny</span></p>
                </div>
                <div data-panel="handoff" className="rounded-xl border border-brand-line bg-brand-soft p-3 text-[12.5px]">
                  <p className="font-medium">The agent is waiting for you</p>
                  <p className="mt-1 text-muted">Type the password on the page, then press Done.</p>
                </div>
                <div data-panel="point" className="rounded-xl bg-primary py-2 text-center text-[12.5px] text-primary-fg">Send 2 notes to the agent</div>
                <div data-panel="click replay"><div className="flex gap-2 text-[12.5px]">
                  <span className="flex-1 rounded-lg border border-line bg-surface py-1.5 text-center">Point at page</span>
                  <span className="flex-1 rounded-lg border border-line bg-surface py-1.5 text-center"><span className="text-bad" aria-hidden="true">●</span> Record</span>
                </div></div>
              </div>
            </aside>
          </div>

          {/* What the agent gets back */}
          <div className="border-t border-line bg-canvas px-5 py-4 font-mono text-[12.5px] leading-6 sm:px-7">
            <p className="eyebrow mb-2 font-sans">Your agent receives</p>
            <div data-panel="click"><span className="text-muted">{'→ element_click { name: "Add to cart", within: "Trail Runner 2" }'}</span><br /><span className="badge-ok font-sans">ok</span> Clicked button &ldquo;Add to cart&rdquo; in &ldquo;Trail Runner 2&rdquo; and the cart changed. Without <span className="text-brand">within</span> it would get TARGET_AMBIGUOUS and the three candidates, never a guess.</div>
            <div data-panel="approve"><span className="text-muted">{'→ element_click { name: "Place order" }'}</span><br /><span className="badge-warn font-sans">needs_user</span> &ldquo;Place order&rdquo; is a payment. Nothing was clicked; the person approves it on the page or in the panel.</div>
            <div data-panel="handoff"><span className="text-muted">{'→ field_fill { label: "Password", value: … }'}</span><br /><span className="badge-brand font-sans">your_turn</span> Sensitive field: refused and handed to the person. The value is never seen, logged or stored.</div>
            <div data-panel="point"><span className="text-muted">{'→ feedback_get {}'}</span><br /><span className="badge-ok font-sans">ok</span> 2 notes · each with the element, &lt;PageTitle&gt; src/Title.tsx:12, &lt;Price&gt; src/Price.tsx:8 and a screenshot.</div>
            <div data-panel="replay"><span className="text-muted">{'→ workflow_run { name: "reorder-shoes", params: { model: "Trail Runner 2", size: "42" } }'}</span><br /><span className="badge-ok font-sans">ok</span> 3 steps verified · step 4 waits for approval, as when it was recorded.</div>
          </div>
        </div>
        <p className="mt-4 text-center text-[13px] text-muted">An illustration built from real BrowserZap 0.7 results and screens.</p>
      </div>
    </section>
  );
}
