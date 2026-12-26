import { DemoAutoplay } from '@/components/demo-autoplay';

/**
 * The home page demo: what a person actually sees while an agent works in their tab with BrowserZap —
 * Chrome's debugging bar, the agent's cursor, the "agent working" pill with Stop, the on-page approval and
 * hand-off cards, the side panel (Chat, Workflows, Point at page), and what the agent receives.
 * CSS-only tabs (radio inputs + :has in globals.css), no script.
 */

const TABS = [
  { id: 'click', label: 'Click', caption: 'Three look-alike buttons. The agent names the one in "Trail Runner 2" and BrowserZap checks the cart changed.' },
  { id: 'approve', label: 'Approve', caption: 'Paying, sending, deleting and submitting wait for you, on the page and in the panel. Nothing is clicked until you approve.' },
  { id: 'handoff', label: 'Your turn', caption: 'In default mode passwords, codes and card numbers are yours to type. The agent hands you the field and waits until you press Done.' },
  { id: 'point', label: 'Point at page', caption: 'Click what is wrong and leave a note. Your agent gets each note with the element, its component and a screenshot.' },
  { id: 'replay', label: 'Replay', caption: 'Record a task once, replay it with new values. Each step is verified; a risky step still waits for you.' },
] as const;

function Cursor() {
  return (
    <svg className="demo-cursor pointer-events-none absolute -right-3 -bottom-4 size-6 drop-shadow" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 3l15 7.5-6.2 1.6L10.5 19z" fill="var(--bz-brand)" stroke="var(--bz-surface)" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

function Pin({ n }: { n: number }) {
  return <span className="absolute -top-2.5 -left-2.5 grid size-5 place-items-center rounded-full bg-brand text-[11px] font-semibold text-white dark:text-canvas" aria-hidden="true">{n}</span>;
}

// On a phone the shoe is a thumbnail at the start of a row; from sm up it is the top of a card.
function Shoe({ src, alt }: { src: string; alt: string }) {
  return <img src={src} alt={alt} width={480} height={360} loading="eager" decoding="async" className="aspect-square w-11 shrink-0 rounded-lg bg-soft object-cover sm:aspect-[4/3] sm:w-full" />;
}

function Step({ state, children }: { state: 'ok' | 'wait' | 'idle'; children: React.ReactNode }) {
  const icon = state === 'ok' ? <span className="text-ok">✓</span> : state === 'wait' ? <span className="text-warn">●</span> : <span className="text-muted">○</span>;
  return <li className="flex items-start gap-2 rounded-lg bg-surface px-3 py-1.5 ringed sm:py-2"><span className="mt-px w-3 shrink-0 text-center" aria-hidden="true">{icon}</span><span>{children}</span></li>;
}

export function ProductDemo() {
  return (
    <section id="demo" className="wrap scroll-mt-20 pb-16 sm:pb-20" aria-labelledby="demo-title">
      <h2 id="demo-title" className="sr-only">BrowserZap in action</h2>
      <div className="demo">
        {TABS.map((tab, index) => (
          <input key={tab.id} type="radio" name="demo" id={`d-${tab.id}`} className="sr-only" defaultChecked={index === 0} />
        ))}

        <div className="demo-tabs mx-auto mb-2 flex w-fit max-w-full flex-nowrap justify-start gap-1 overflow-x-auto rounded-2xl bg-soft p-1.5 [scrollbar-width:none] sm:justify-center" role="presentation">
          {TABS.map((tab) => <label key={tab.id} htmlFor={`d-${tab.id}`}>{tab.label}</label>)}
        </div>
        <DemoAutoplay />
        <div className="mx-auto mt-2 mb-3 min-h-10 max-w-2xl text-center text-[13px] text-muted sm:mt-3 sm:mb-5 sm:min-h-12 sm:text-[14px]">
          {TABS.map((tab) => <p key={tab.id} data-panel={tab.id}>{tab.caption}</p>)}
        </div>

        <div className="demo-window ring-card overflow-hidden">
          {/* Browser chrome */}
          <div className="flex items-center gap-3 border-b border-line bg-soft px-4 py-2.5">
            <div className="flex gap-1.5" aria-hidden="true"><span className="size-2.5 rounded-full bg-line"></span><span className="size-2.5 rounded-full bg-line"></span><span className="size-2.5 rounded-full bg-line"></span></div>
            <div className="mx-auto flex min-w-0 items-center gap-2 rounded-lg bg-surface px-3 py-1 font-mono text-[12px] text-muted ringed"><span aria-hidden="true">🔒</span><span className="truncate">shop.example/running/trail-shoes</span></div>
            <span className="badge-brand hidden sm:inline-flex">BrowserZap · Claude Code</span>
          </div>
          {/* Chrome's own bar: shown the whole time an agent can act */}
          <div className="flex items-center justify-center gap-3 border-b border-warn-line bg-warn-soft px-4 py-1.5 text-[12px] sm:text-[12.5px]">
            <span>&ldquo;BrowserZap&rdquo; started debugging<span className="max-sm:hidden"> this browser</span></span>
            <span className="rounded-md border border-warn-line bg-surface px-2 py-0.5 text-[12px] font-medium">Cancel</span>
          </div>

          <div className="grid lg:grid-cols-[1fr_320px]">
            {/* The page the agent works on */}
            <div className="demo-page relative p-4 pb-14 sm:p-7 sm:pb-16">
              <p className="text-[13px] text-muted max-sm:hidden">Running › Trail shoes</p>
              <p className="relative mt-1 w-fit text-[17px] font-semibold tracking-[-0.01em] sm:text-[20px]">
                <span className="demo-mark-title rounded-md px-1 -mx-1">Trail shoes</span>
                <span data-panel="point"><Pin n={1} /></span>
              </p>

              {/* Phone: three compact rows (the look-alike buttons still read as three), so the whole scene fits one
                  screen. From sm up: three cards side by side. */}
              <div className="mt-3 grid gap-2 sm:mt-4 sm:grid-cols-3 sm:gap-3">
                {[
                  { name: 'Trail Runner 1', price: '$79.00', src: '/demo/shoe-1.webp', alt: 'Grey knit running shoe' },
                  { name: 'Trail Runner 2', price: '$89.00', src: '/demo/shoe-2.webp', alt: 'Colourful trail running shoes' },
                  { name: 'Trail Runner 3', price: '$99.00', src: '/demo/shoe-3.webp', alt: 'Black running shoe' },
                ].map((shoe, index) => (
                  <div key={shoe.name} className={`${index === 1 ? '' : 'demo-row-other '}flex items-center gap-3 rounded-xl border border-line bg-surface p-1.5 sm:block sm:p-3`}>
                    <Shoe src={shoe.src} alt={shoe.alt} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[14px] font-medium sm:mt-3">{shoe.name}</p>
                      <p className="relative w-fit text-[13px] text-muted">
                        <span className={index === 1 ? 'demo-mark-price rounded px-0.5 -mx-0.5' : ''}>{shoe.price}</span>
                        {index === 1 && <span data-panel="point"><Pin n={2} /></span>}
                      </p>
                    </div>
                    <span className={`relative shrink-0 whitespace-nowrap rounded-lg border border-line px-2.5 py-1.5 text-center text-[13px] sm:mt-3 sm:block sm:px-0 ${index === 1 ? 'demo-target-add' : ''}`}>
                      Add to cart
                      {index === 1 && <span data-panel="click"><Cursor /></span>}
                    </span>
                  </div>
                ))}
              </div>

              {/* Cart, or the sign-in step for the hand-off */}
              <div data-panel="click approve point replay" className="demo-cart mt-4">
                {/* One line at every width: the button never wraps, and on a narrow phone the cart reads "Cart · $89.00". */}
                <div className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 text-[14px] sm:px-4 sm:py-3">
                  <span className="min-w-0 truncate"><span className="text-muted">Cart</span> · <span data-panel="point">empty</span><span data-panel="click approve replay"><span className="max-[400px]:hidden">Trail Runner 2 · </span>$89.00</span></span>
                  <span className="demo-target-buy relative shrink-0 whitespace-nowrap rounded-lg bg-primary px-3 py-1.5 text-[13px] text-primary-fg">
                    Place order
                    <span data-panel="approve replay"><Cursor /></span>
                    {/* On-page approval card, beside the element it names */}
                    <span data-panel="approve" className="demo-pop absolute right-0 bottom-full mb-3 w-64 rounded-xl border border-warn-line bg-surface p-3 text-left text-fg shadow-lg">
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
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <span className="truncate rounded-lg border border-line px-3 py-1.5 text-[13px]">you@example.com</span>
                    <span className="demo-target-pass relative rounded-lg border px-3 py-1.5 text-[13px] text-muted">
                      Password
                      <span className="demo-pop absolute right-0 bottom-full mb-3 w-60 rounded-xl border border-brand-line bg-surface p-3 text-left text-fg shadow-lg">
                        <span className="badge-brand">Your turn</span>
                        <span className="mt-2 block text-[13px]">Type your password here. The agent never sees it.</span>
                        <span className="mt-2.5 block rounded-lg bg-primary py-1.5 text-center text-[12.5px] text-primary-fg">Done</span>
                      </span>
                    </span>
                  </div>
                </div>
              </div>

              {/* The "agent in control" pill: the one overlay the person can always press */}
              <div data-panel="click approve handoff replay" className="demo-pill absolute inset-x-0 bottom-4">
                <div className="mx-auto flex w-fit items-center gap-2 rounded-full bg-primary py-1 pr-1 pl-3 text-[12px] text-primary-fg shadow-lg">
                  <span className="size-1.5 animate-pulse rounded-full bg-ok" aria-hidden="true"></span>
                  BrowserZap · agent working
                  <span className="rounded-full border border-bad-line bg-bad-soft px-2.5 py-0.5 font-medium text-bad">Stop</span>
                </div>
              </div>
              <div data-panel="point" className="demo-pill absolute inset-x-0 bottom-4">
                <p className="mx-auto w-fit rounded-full border border-brand-line bg-brand-soft px-3 py-1 text-[12px] text-brand">Point at page · click an element to leave a note</p>
              </div>
            </div>

            {/* BrowserZap side panel */}
            <aside className="demo-panel flex flex-col border-t border-line bg-soft lg:border-t-0 lg:border-l" aria-label="BrowserZap side panel (illustration)">
              {/* On a phone the panel shows only in Point at page and Replay, where it is the point of the scene, and
                  then only its live content (notes, the workflow); elsewhere the page and "Your agent receives" tell
                  the story, so the whole scene fits one screen (globals.css .demo-panel). */}
              <div className="flex items-center justify-between border-b border-line px-4 py-3 max-sm:hidden">
                <p className="text-[13px] font-semibold">BrowserZap</p>
                <span className="badge-ok"><span className="size-1.5 rounded-full bg-ok" aria-hidden="true"></span>Connected</span>
              </div>
              <div className="flex gap-4 border-b border-line px-4 text-[13px] max-sm:hidden">
                <span data-panel="click approve handoff point" className="border-b-2 border-fg py-2 font-medium">Chat</span>
                <span data-panel="replay" className="py-2 text-muted">Chat</span>
                <span data-panel="click approve handoff point" className="py-2 text-muted">Workflows</span>
                <span data-panel="replay" className="border-b-2 border-fg py-2 font-medium">Workflows</span>
              </div>

                            <div className="flex-1 space-y-2 p-3 text-[13px] sm:p-4">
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
              <div className="border-t border-line p-3 max-sm:hidden">
                <div data-panel="approve" className="demo-pop rounded-xl border border-warn-line bg-warn-soft p-3 text-[12.5px]">
                  <p className="font-medium">Approve &ldquo;Place order&rdquo;?</p>
                  <p className="mt-2 grid grid-cols-2 gap-2"><span className="rounded-lg bg-primary py-1.5 text-center text-primary-fg">Approve once</span><span className="rounded-lg border border-line bg-surface py-1.5 text-center">Deny</span></p>
                </div>
                <div data-panel="handoff" className="demo-pop rounded-xl border border-brand-line bg-brand-soft p-3 text-[12.5px]">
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
          <div className="border-t border-line bg-canvas px-4 py-3 font-mono text-[11.5px] leading-5 sm:px-7 sm:py-4 sm:text-[12.5px] sm:leading-6">
            <p className="eyebrow mb-2 font-sans">Your agent receives</p>
            <div data-panel="click" className="demo-result"><span className="text-muted">{'→ element_click { name: "Add to cart", within: "Trail Runner 2" }'}</span><br /><span className="badge-ok font-sans">ok</span> Clicked button &ldquo;Add to cart&rdquo; in &ldquo;Trail Runner 2&rdquo; and the cart changed.<span className="max-sm:hidden"> Without <span className="text-brand">within</span> it would get TARGET_AMBIGUOUS and the three candidates, never a guess.</span></div>
            <div data-panel="approve" className="demo-result"><span className="text-muted">{'→ element_click { name: "Place order" }'}</span><br /><span className="badge-warn font-sans">needs_user</span> &ldquo;Place order&rdquo; is a payment. Nothing was clicked<span className="max-sm:hidden">; the person approves it on the page or in the panel</span>.</div>
            <div data-panel="handoff" className="demo-result"><span className="text-muted">{'→ field_fill { label: "Password", value: … }'}</span><br /><span className="badge-brand font-sans">your_turn</span> Sensitive field: refused and handed to the person. The value is never seen, logged or stored.</div>
            <div data-panel="point" className="demo-result"><span className="text-muted">{'→ feedback_get {}'}</span><br /><span className="badge-ok font-sans">ok</span> 2 notes · each with the element, &lt;PageTitle&gt; src/Title.tsx:12, &lt;Price&gt; src/Price.tsx:8 and a screenshot.</div>
            <div data-panel="replay" className="demo-result"><span className="text-muted">{'→ workflow_run { name: "reorder-shoes", params: { model: "Trail Runner 2", size: "42" } }'}</span><br /><span className="badge-ok font-sans">ok</span> 3 steps verified · step 4 waits for approval, as when it was recorded.</div>
          </div>
        </div>
        <p className="mt-4 text-center text-[13px] text-muted">An illustration built from real BrowserZap results and screens.</p>
      </div>
    </section>
  );
}
