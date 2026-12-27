/**
 * One place for the facts every SEO surface uses: metadata, JSON-LD, the
 * sitemap, llms.txt, pricing.md and the comparison pages. Change a version or
 * a claim here and the generated files stay in step.
 */

export const SITE = {
  name: 'BrowserZap',
  url: 'https://browserzap.com',
  domain: 'browserzap.com',
  tagline: 'MCP browser automation in your own Chrome',
  description:
    'MCP browser automation for Claude Code, Codex, Cursor or any AI agent, in your own Chrome, with approval before risky actions and replayable workflows. Free.',
  longDescription:
    'BrowserZap lets an AI agent (Claude Code, Codex CLI, Cursor or any MCP client) work in the Chrome you already use, with your logins and under your approval. It targets one exact element and refuses ambiguity. In default mode it asks before anything that submits, sends, deletes or pays, and hands passwords and one-time codes to you. It records a task once so it can be replayed with new values. A Chrome extension, a loopback bridge and an MCP server run locally: there is no BrowserZap server and no telemetry. Version 0.6 added a resolver engine that waits for what a step is blocked on and retries that step in place, learned per-step timing, recorded step expectations and re-runs that resume at the failed step. Version 0.7 installs the extension from the Chrome Web Store (npm ships the companion program only), gives each tab its own side panel, lets you hand the agent the tab you are on, and hands a tab back the moment you close its panel. Version 0.8 lets you chat with your agent in the side panel of each tab (it can listen and reply there at once), keeps every conversation with its own tab, and keeps the connection up through extension updates and reconnects. Version 0.8.5 types through Chrome’s own input at the caret, so rich text editors keep what the agent writes, lets preparation go ahead while a final action still asks (with Always allow on this site and per-category Allow / Ask / Block), and moves Settings to its own page. Version 0.9 adds drag and drop, canvas editors such as Google Docs, selecting and formatting text, cookie banner and popup handling, and work in a background tab. Version 0.9.1 adds debugging reads for your own app (one request’s headers and response, live WebSocket and server-sent messages, a HAR export, the CSS rules behind an element, and cookie and storage metadata, with credentials redacted), page dialogs, network / CPU / location emulation, and finding the right Chrome profile. Version 0.9.2 makes pages ready sooner and clicks surer: a click in a web app returns with its result, an alert opened after a click is answered at once, every press is checked where it lands, and a whole form fills in one call. Version 0.9.3 adds two modes (default mode asks first; bypass mode, which only you can allow, goes ahead except for payments and blocked actions), an agent that waits for your answer, a new light and dark look and surer typing in Google Sheets, and makes every feature free under AGPL-3.0.',
  version: '0.9.3',
  released: false,
  previousVersion: '0.9.2',
  releasedAt: '2026-12-14',
  lastUpdated: '2026-12-14',
  npm: 'browserzap',
  npmUrl: 'https://www.npmjs.com/package/browserzap',
  storeUrl: 'https://chromewebstore.google.com/detail/bbnmhaonicbmljhbahimpgfafbjoijpe',
  /** Shared pricing summary. */
  earlyAccess:
    'BrowserZap is free and open source. Batch runs, workflow history and local reports are included. Your AI provider may charge separately.',
  contact: 'hello@browserzap.com',
  securityContact: 'security@browserzap.com',
  social: { x: 'https://x.com/akashyadav_dev', handle: '@akashyadav_dev' },
  author: { name: 'Akash Yadav', url: 'https://x.com/akashyadav_dev' },
  platforms: 'Windows 10/11, macOS and Linux with Google Chrome, tested on all three; Microsoft Edge and WSL work too',
  node: 'Node.js 22 or newer',
  tools: 56,
  tests: 397,
  license: 'AGPL-3.0-only',
} as const;

/** The share image. A page with its own `openGraph` does not inherit it, so it names it again. */
export const OG_IMAGES = [{ url: '/og.png', width: 1200, height: 630, alt: `${SITE.name}: ${SITE.tagline}` }];

/** The launch film on the home page (`public/film/`). `date` is the day it is first public: set it on release day. */
export const FILM = {
  name: 'BrowserZap launch film',
  description: 'BrowserZap lets your AI agent work in your own Chrome. The film shows it reading a product site, filling in a launch form, and stopping to ask before it submits.',
  file: '/film/browserzap-launch.mp4',
  poster: '/film/browserzap-launch.webp',
  captions: '/film/browserzap-launch.vtt',
  duration: 'PT1M9S',
  spoken: 'a minute',
  date: '2026-12-27',
} as const;

/** What the banner, hero chip and llms.txt say about availability. */
export const availability = SITE.released
  ? `Version ${SITE.version} is out`
  : `Version ${SITE.version} is in final testing · ${SITE.previousVersion} is on npm`;

/** A shorter form for the hero chip, where the banner already carries the full line. */
export const releaseChip = SITE.released ? `Version ${SITE.version}` : `${SITE.version} in final testing`;

/** The Chrome Web Store link, tagged so the store dashboard shows which button sent the install. */
export function storeLink(placement: string): string {
  return `${SITE.storeUrl}?utm_source=browserzap.com&utm_medium=website&utm_campaign=${encodeURIComponent(placement)}`;
}

export interface DocLink {
  href: string;
  label: string;
  description: string;
  next?: boolean;
}

export const DOCS: DocLink[] = [
  { href: '/docs', label: 'Getting started', description: 'Requirements, install from the Chrome Web Store, the companion program, connect an agent, first prompts, updating.' },
  { href: '/docs/how-it-works', label: 'How it works', description: 'The extension, the local bridge and the MCP server; sessions, tabs, approvals, hand-offs, Stop, slow sites.' },
  { href: '/docs/tools', label: 'Tools', description: 'Every MCP tool, target matching, the result envelope and all error codes.' },
  { href: '/docs/comment-mode', label: 'Comment mode', description: 'Point at elements on any page, write notes, and send them to a coding agent with components, source files and screenshots.' },
  { href: '/docs/workflows', label: 'Workflows', description: 'Record once, replay from the side panel, the agent or the terminal; retries, expectations and resume; batch runs.' },
  { href: '/docs/debugging', label: 'Console & network', description: 'page_console, page_network and the 0.9.1 debug reads: one request’s headers and response body, live streams, a HAR, matched CSS, storage metadata and page dialogs — credentials redacted.' },
  { href: '/docs/files', label: 'Uploads & downloads', description: 'file_upload (secret files always refused, optional per-file approval); browser_downloads for files a click started.' },
  { href: '/docs/profiles', label: 'Chrome profiles', description: 'Several profiles at once, browser_profile_probe, browser_profile_info, PROFILE_REQUIRED, BROWSERZAP_PROFILE.' },
  { href: '/docs/platforms', label: 'Windows, macOS, Linux', description: 'Platform support and what runs where.' },
  { href: '/docs/configuration', label: 'Configuration', description: 'Environment variables and CLI commands.' },
  { href: '/docs/troubleshooting', label: 'Troubleshooting', description: 'browserzap doctor, common problems and likelyCause.' },
  { href: '/docs/changelog', label: 'Changelog', description: 'What changed in each release.' },
];

export interface Faq {
  q: string;
  a: string;
}

/** The visible home-page FAQ, which is also the FAQPage structured data. */
export const FAQS: Faq[] = [
  {
    q: 'What is BrowserZap?',
    a: 'BrowserZap is an MCP server plus a Chrome extension that lets an AI agent work in the Chrome you already use. It targets one exact element and refuses ambiguity. In default mode it asks before anything that submits, sends, deletes or pays, and hands passwords and one-time codes to you. Everything runs on your computer.',
  },
  {
    q: 'Which AI agents work with BrowserZap?',
    a: 'Any MCP client over stdio: Claude Code and the Codex CLI are tested end to end, with configuration snippets for Cursor, Claude Desktop, Windsurf, Gemini CLI, Cline and others.',
  },
  {
    q: 'Does it work in my own Chrome with my logins?',
    a: 'Yes. It drives the Chrome you are signed into, in a tab group you can see. There is no cloud browser and no copied cookies.',
  },
  {
    q: 'How does BrowserZap keep the agent safe?',
    a: 'In default mode submits, sends, deletions and payments wait for your approval on the page card or in the side panel (configurable in Settings → Permissions), and passwords and one-time codes are handed to you. Only you can allow bypass mode, which goes ahead and can type a password you gave it. In both modes payments ask, and card and bank details are yours to type. Stop takes control at any moment; there is no arbitrary JavaScript tool; and the bridge is loopback-only and authenticated.',
  },
  {
    q: 'Who is responsible for what the agent does?',
    a: 'You are, the person directing it. BrowserZap asks before the agent submits, sends, deletes or pays, and you approve or deny each one; an approval is a safety aid, not a guarantee, so read the card. The tool never acts on its own and makes no decisions of its own.',
  },
  {
    q: 'Can it record and replay a workflow?',
    a: 'Yes. Record a task once and replay it with new values from the side panel, the agent or the terminal. Replays are confined to the recorded origins, verify each step, wait for what is blocking a step, retry it in place and resume at the failed step.',
  },
  {
    q: 'How is it different from Playwright MCP?',
    a: 'Playwright MCP is built for cross-browser testing in its own browser; BrowserZap is built for real work in your own signed-in Chrome, with approvals and replayable workflows. The comparison page covers both honestly.',
  },
  {
    q: 'Does BrowserZap see my page data?',
    a: 'No. The extension and the companion run on your computer and send nothing to us; what your agent reads goes to the agent you chose, under its own terms. The website separately stores an email only if you volunteer one for the early-access list.',
  },
  {
    q: 'What platforms does BrowserZap run on?',
    a: 'Windows 10 or 11, macOS or Linux, with Google Chrome and Node.js 22 or newer. The setup is the same on all three, and it has been tested on each. If something goes wrong, please email hello@browserzap.com. Microsoft Edge and agents running inside WSL work too.',
  },
  {
    q: 'Is BrowserZap free?',
    a: 'Yes. BrowserZap is free and open source under AGPL-3.0-only. Your AI provider may charge separately.',
  },
  {
    q: 'Is it in the Chrome Web Store?',
    a: 'Yes. Install BrowserZap from the Chrome Web Store and Chrome keeps it updated. The companion program (the local bridge and the MCP server) is on npm: npm install -g browserzap@latest, then browserzap setup.',
  },
  {
    q: 'What changed in 0.9.3?',
    a: 'Two modes. In default mode your agent asks before it submits, sends, deletes or pays; in bypass mode it goes ahead, except for payments and anything you blocked. Tell your agent which one to start in; bypass mode needs your yes in Chrome, and your agent cannot change the mode once it has started. The side panel, Settings and the approval card have a new look, light and dark. Your agent also types rows into Google Sheets without losing letters and can press F1 to F12. More credentials are redacted and more secret files are refused for upload. Every feature is free. 56 tools, no new permissions.',
  },
  {
    q: 'What changed in 0.9.2?',
    a: 'Pages are ready sooner and clicks are surer. Navigation returns once the page is usable; a click in a web app returns with the content it loaded; an alert opened after a click is answered at once instead of freezing the tab; each press is checked where it lands, so a button that slides under the pointer is not clicked; and a button that is not there but has a near match (for example a changed name) is reported in about a second. New: form_fill fills a whole form in one call, and element_click can right, double or Ctrl+click. 55 tools, no new permissions.',
  },
  {
    q: 'What changed in 0.9.1?',
    a: 'Your agent can debug your own app: read one request’s headers and response body, live WebSocket and server-sent messages, a HAR export, the CSS rules behind an element, and cookie and storage names and sizes, with credentials redacted. It answers a page’s alert, confirm or prompt instead of freezing, emulates dark mode, offline, a slow network or CPU and a location, and finds the right Chrome profile for you. Agents also pick BrowserZap by name. 54 tools, no new permissions.',
  },
  {
    q: 'What changed in 0.9?',
    a: 'Your agent can drag and drop (cards, lists, sliders, drawing on whiteboards), work in editors drawn on a canvas such as Google Docs, select a phrase to bold or link it, and handle cookie banners (Reject listed first; Accept always asks you) and popups with a hidden close button. It works in a background tab while you use Chrome and comes to the front when you ask. It can also check a page at phone and tablet sizes and try CSS fixes. 45 tools.',
  },
  {
    q: 'What changed in 0.8.5?',
    a: 'Typing goes through Chrome\'s own input at the caret, so rich text editors (blog and story editors, email, social posts, chat and comment boxes) keep what the agent writes, and verified means the page kept the text. Attaching a file you named no longer asks; submitting, sending, deleting and paying still do, with Approve once, Deny or Always allow on this site, and Settings → Permissions sets Allow, Ask or Block for each kind of action. Settings has its own page, the agent can hover and press any shortcut, and store updates install without restarting Chrome.',
  },
  {
    q: 'What changed in 0.8?',
    a: 'You can chat with your agent in the side panel of a tab it works in.',
  },
];

export interface UseCase {
  slug: string;
  title: string;
  audience: string;
  body: string;
  example: string;
  docs: string;
}

/** The jobs people actually use it for; also the /use-cases page. */
export const USE_CASES: UseCase[] = [
  {
    slug: 'repeat-a-form',
    title: 'Fill the same form for every record',
    audience: 'Operations, sales and support',
    body: 'Record the form once, then replay it for a CSV of people, orders or tickets. Each row keeps its own values, every step is re-checked, and a row that needs attention is reported with its step, cause and screenshot.',
    example: 'Add these 20 customers to the admin, one row each, and tell me which ones need attention.',
    docs: '/docs/workflows',
  },
  {
    slug: 'switch-accounts',
    title: 'Work in the right account, safely',
    audience: 'Agencies, finance and multi-tenant teams',
    body: 'Connect several Chrome profiles and let the agent act in the one you choose — or find which profile has a site or project with a read-only check. When it is unclear, BrowserZap refuses to guess and asks which account to use.',
    example: 'Switch to the Acme account in my Work profile and download last month’s invoice.',
    docs: '/docs/profiles',
  },
  {
    slug: 'legacy-portals',
    title: 'Use the internal tool that has no API',
    audience: 'Back-office and internal tools',
    body: 'Legacy portals, admin consoles and supplier sites rarely have an API. BrowserZap lets the agent use the interface you already have, with your logins, exact clicks and your approval before anything that changes data.',
    example: 'Open the supplier portal, check the two open orders and save the delivery date as Friday.',
    docs: '/docs/how-it-works',
  },
  {
    slug: 'review-ui',
    title: 'Review a page and hand the fixes to the agent',
    audience: 'Developers and designers',
    body: 'Turn on Comment mode, click the elements that are wrong and write what should change. Send every note at once; the agent gets the element, component, source file and a screenshot, then fixes it and verifies in the same tab.',
    example: 'Use Comment mode on this page. I left four notes; fix them and check the result.',
    docs: '/docs/comment-mode',
  },
  {
    slug: 'debug-a-page',
    title: 'Debug console errors and failed requests',
    audience: 'Developers',
    body: 'The agent reads the page’s console messages and requests itself: status, timing, size and failures. Cookie and storage values are never read; for one request it can read the headers and response body, with credentials redacted. It can reproduce the bug, fix it and verify in the browser.',
    example: 'Reproduce the checkout failure, read the console and network errors, then fix the cause.',
    docs: '/docs/debugging',
  },
  {
    slug: 'regulated-actions',
    title: 'Let an agent act, but not on its own',
    audience: 'Finance, healthcare and anyone with a login',
    body: 'In default mode a click that submits, sends, deletes or pays waits for your approval, and passwords and one-time codes are yours to type. Card and bank details are yours to type in every mode. Stop is always available, and no tool runs arbitrary JavaScript.',
    example: 'Prepare the refund but do not send it; show me the amount and wait for my approval.',
    docs: '/docs/how-it-works',
  },
];

/** What 0.9 added, in product language. Shipped and tested only; nothing planned. */
export const WHATS_NEW = [
  {
    title: 'Drag and drop, like a person',
    body: 'Your agent moves cards between columns, reorders lists, pulls sliders and draws on whiteboards, and its cursor follows the drag. A drop that would delete something waits for you.',
  },
  {
    title: 'Docs, sheets and whiteboards',
    body: 'Editors drawn on a canvas work: the agent types whole lines, uses formatting shortcuts, clicks a point on the page and checks the result with a screenshot, even in a background tab.',
  },
  {
    title: 'Cookie banners and popups, handled',
    body: 'Reject and Accept are named and listed first; accepting tracking always asks you. A popup with a hidden close button is found and closed.',
  },
  {
    title: 'Works behind you',
    body: 'The agent’s tab stays in the background while you use Chrome, and comes to the front when you ask to watch. It can select a phrase to bold or link it, and check a page at phone size.',
  },
];

/** What 0.9.3 added, in product language. Shipped and tested only. */
export const WHATS_NEW_0_9_3 = [
  { title: 'Default mode or bypass mode', body: 'In default mode your agent asks before it submits, sends, deletes or pays. In bypass mode it goes ahead, except for payments. Tell your agent which one to start in; only you can say yes to bypass mode, and your agent cannot change it halfway.' },
  { title: 'It waits for your answer', body: 'When your agent asks for approval or says “Your turn”, it stays there until you answer and then goes on by itself. In bypass mode it can also type a test login you gave it, so nothing interrupts.' },
  { title: 'Light and dark', body: 'The approval card is light on a light page and dark on a dark one. The side panel and Settings follow your browser, or pick a look yourself.' },
  { title: 'Rows into Google Sheets', body: 'Your agent types a list down a column and waits for each cell to be ready, and presses F2 to edit a cell. It checks the result with a screenshot.' },
  { title: 'Safer by default', body: 'More kinds of keys and tokens are redacted when your agent debugs a page, more credential files are refused for upload, and the page is checked again after you approve an upload.' },
  { title: 'Free in full', body: 'Workflows, batch runs, history and reports are open to everyone, with no plan and no limit on saved workflows. The code is on GitHub under AGPL-3.0.' },
];

/** What 0.9.2 added, in product language. Shipped and tested only. */
export const WHATS_NEW_0_9_2 = [
  { title: 'Pages are ready sooner', body: 'Navigation returns once the DOM is loaded and the network is almost idle; waitUntil: "load" still waits for the load event.' },
  { title: 'A click in a web app returns with its result', body: 'When a click starts requests, it waits for them (at most 1.2 s), so the next read shows the new content. An alert opened just after a click is answered at once by page_dialog.' },
  { title: 'Checks where every click lands', body: 'An in-page guard checks where each press lands and re-aims at a target that moved. A mistyped target name with near matches is reported in about a second.' },
  { title: 'Forms and clicks', body: 'form_fill fills several fields in one call; element_click does right, middle, double and modified clicks; closing the main tab, or browser_close_tab with all: true, ends the task. 55 tools, no new permissions.' },
];

export const WHATS_NEW_0_9_1 = [
  {
    title: 'Debug your own app',
    body: 'Your agent reads one request’s headers and response body, live WebSocket and server-sent messages, a HAR export, the CSS rules behind an element, and cookie and storage names and sizes — with credentials redacted first.',
  },
  {
    title: 'A page dialog no longer freezes it',
    body: 'A click that opens an alert, confirm or prompt returns at once and says so; the agent answers it with page_dialog, and accepting one that deletes or pays still waits for you.',
  },
  {
    title: 'Any condition, then put it back',
    body: 'Dark mode, offline, a slow network or CPU, reduced motion, print media or another location, and one reset restores the page.',
  },
  {
    title: 'The right Chrome profile, found for you',
    body: 'browser_profile_probe looks in every connected profile at once (read-only) for the site or project you named and switches to the one that has it, instead of asking you.',
  },
];

/** What 0.8.5 added, in product language (kept for llms-full.txt). */
export const WHATS_NEW_0_8_5 = [
  {
    title: 'Editors keep what the agent writes',
    body: 'Every character is a real keystroke at the caret, so blog and story editors, email, social posts and comment boxes accept the text, and "verified" means the page kept it. Click a title, then type: the text goes into the title.',
  },
  {
    title: 'Fewer prompts, same safety',
    body: 'Preparing goes ahead: attaching a file you named no longer asks. Submitting, sending, deleting and paying still ask: Approve once, Deny, or Always allow on this site.',
  },
  {
    title: 'Your rules, in Settings',
    body: 'Settings has its own page. Set each kind of action to Allow, Ask or Block, and see or remove the sites you allowed. Block always wins, payments can only ask, and the agent cannot change them.',
  },
  {
    title: 'Hover, shortcuts and uploads behind a button',
    body: 'The agent can hover to open menus, press shortcuts such as Ctrl+B or Ctrl+K, and attach a file through an "Add an image" button without a file dialog. Store updates install without restarting Chrome.',
  },
];

/** What 0.8.0 added, in product language (kept for llms-full.txt). */
export const WHATS_NEW_0_8 = [
  {
    title: 'Talk to your agent in the panel',
    body: 'Type to your agent in the side panel of the tab it works in. Ask it to listen to you in BrowserZap and it answers there as soon as you send, formatted, with what it is doing shown while it works.',
  },
  {
    title: 'The conversation stays with the tab',
    body: 'Close the panel or restart Chrome and the chat is still there, kept on your computer. Reopen a closed tab and it comes back; a new tab on the same site starts fresh.',
  },
  {
    title: 'Connected, and staying connected',
    body: 'The panel no longer sticks on Connecting, the bridge comes back by itself after Chrome updates the extension, and profile names stay the same across reconnects.',
  },
  {
    title: 'Unlimited workflows',
    body: 'No limit on saved workflows, and clearer approvals: the card says you press Approve once, then the agent presses the button.',
  },
];

/** What 0.7.0 added, in product language (kept for llms-full.txt). */
export const WHATS_NEW_0_7 = [
  {
    title: 'From the Chrome Web Store',
    body: 'Install the extension from the Chrome Web Store and Chrome keeps it updated. npm brings the small companion program that connects your agent.',
  },
  {
    title: 'One side panel per tab',
    body: 'The panel opens on the tab where you click BrowserZap and stays with it. It shows what your agent did there in plain words, and the toolbar says ON only on tabs BrowserZap controls.',
  },
  {
    title: 'Give it the tab you are on',
    body: 'Press Let the agent use this tab, and its next request works there instead of opening a new one. A tab you share stays yours: it is kept, not closed, when the agent is done.',
  },
  {
    title: 'Close the panel, get the tab back',
    body: 'Closing the panel ends Comment mode and a recording on that tab, and an agent there lets go of it. The page stays exactly as it is, and the agent is told.',
  },
];

/** What 0.6.0 added, in product language (kept for llms-full.txt). */
export const WHATS_NEW_0_6 = [
  {
    title: 'Waits for the real blocker',
    body: 'A step that fails or changes nothing finds out what is blocking it — a slow request, a spinner, a disabled control, a late target — waits for exactly that, then retries the same step.',
  },
  {
    title: 'Retries in place, never blindly',
    body: 'A reversible click with no effect and no request started is retried at most twice. A consequential click, or one that started a request, is never repeated.',
  },
  {
    title: 'Learns each step',
    body: 'Budgets come from what the step usually needs, a frequent blocker is waited for before acting, and patience or maxWaitMs lets you tune a step.',
  },
  {
    title: 'Remembers what a step produced',
    body: 'The recorder stores the dialog, request (ids templated) and settle time; replay verifies it, and Re-run failed resumes at the step that failed.',
  },
];

/** Feature rows shared by the comparison hub and the individual pages. */
export const MATRIX = [
  'Runs in your own Chrome profile',
  'Per-action approval for risky actions',
  'Password / one-time-code hand-off',
  'Stop and take over',
  'Exact ambiguous-target refusal',
  'Record and replay workflows',
  'Many rows in one run',
  'Arbitrary JavaScript',
  'Works with any MCP client',
  'Price',
] as const;

/** BrowserZap's own column, in the same order as MATRIX. */
export const BROWSERZAP_VALUES = [
  'Yes',
  'Yes',
  'Yes',
  'Yes',
  'Refused with candidates',
  'Yes (free)',
  'Included',
  'No, by design',
  'Yes',
  'Free and open source',
] as const;

/** Where BrowserZap is honestly not the right tool, repeated on every comparison page. */
export const ZAP_LIMITS = [
  'Runs on Windows, macOS and Linux with Chrome; Edge and WSL work too.',
  'Chrome only, no Firefox or WebKit: it is not a cross-browser test runner.',
  'No cloud browser or remote scale: it runs on your computer.',
  'Each workflow batch supports up to 50 rows.',
] as const;

export interface Competitor {
  slug: string;
  group: 'MCP browser tools' | 'Built-in AI browsers' | 'Automation frameworks';
  name: string;
  vendor: string;
  license: string;
  price: string;
  metaDescription: string;
  runsIn: string;
  summary: string;
  howItWorks: string;
  practice: string;
  bestFor: string;
  browserzapWins: string[];
  competitorWins: string[];
  chooseThem: string;
  chooseZap: string;
  /** One value per MATRIX row, for this competitor. */
  values: string[];
  faqs: Faq[];
  sources: Array<{ label: string; url: string }>;
}

/**
 * Verified 30 October 2026 from each project's documentation. Competitor
 * claims link to their source on every page; re-check before editing.
 */
export const COMPETITORS: Competitor[] = [
  {
    slug: 'playwright-mcp',
    group: 'MCP browser tools',
    name: 'Playwright MCP',
    vendor: 'Microsoft',
    license: 'Apache-2.0',
    price: 'Free',
    metaDescription:
      'BrowserZap vs Playwright MCP in 2026: your real Chrome with approvals and workflows, versus a Playwright profile with a much larger automation toolbox.',
    runsIn: 'Its own Playwright profile by default; your Chrome with the Playwright extension',
    summary:
      'Playwright MCP is Microsoft\'s MCP server that drives a Playwright browser through accessibility snapshots. It is free, open source and excellent for testing and general automation. It launches its own Chromium profile by default; connecting it to your everyday Chrome needs its extension. It has no risk-based approvals or workflow runner.',
    howItWorks:
      'The server exposes Playwright actions as MCP tools: navigate, click, type, fill forms, screenshots, tabs, network mocking and storage state. Tools address elements by refs from a structured snapshot of the accessibility tree. An optional browser extension (--extension) connects it to a running Chrome or Edge instead of its own persistent profile. It can also evaluate JavaScript and run Playwright code.',
    practice:
      'If the agent must prove a checkout works in Safari as well as Chrome, use Playwright MCP. If it must place that order in the account you are signed into, with you approving the payment, use BrowserZap.',
    bestFor: 'Cross-browser testing, scripted automation and coding agents that need a rich Playwright toolbox.',
    browserzapWins: [
      'Every consequential action waits for your approval; Playwright MCP has no risk classification for submit, pay or delete.',
      'In default mode passwords and one-time codes are handed to you rather than typed by the agent; card and bank fields always are.',
      'A recorded task becomes a workflow you replay with new values, from the side panel, the agent or the terminal.',
      'There is no arbitrary-JavaScript tool at all, so a page cannot talk the agent into running code.',
    ],
    competitorWins: [
      'Drives Chromium, Firefox and WebKit, not only Chrome.',
      'A much larger toolset: network mocking, storage state, tracing, video, PDF and coordinate input.',
      'Mature, widely used and backed by Microsoft, with a large ecosystem and community.',
      'Optional JS evaluation and Playwright code make complex one-off automation possible.',
    ],
    chooseThem:
      'Choose Playwright MCP for cross-browser test automation, network mocking or when your agent needs the full Playwright API.',
    chooseZap:
      'Choose BrowserZap when the agent must work in the Chrome you are signed into, with your approval before anything risky and no arbitrary code.',
    values: [
      'Optional (--extension)',
      'No',
      'No',
      'No',
      'Snapshot refs; agent picks',
      'Partial (code recording)',
      'No',
      'Yes (evaluate, unsafe code)',
      'Yes',
      'Free (Apache-2.0)',
    ],
    faqs: [
      {
        q: 'Can Playwright MCP use my logged-in Chrome?',
        a: 'Yes, with its browser extension and the --extension flag it connects to a running Chrome or Edge. By default it uses its own persistent Playwright profile, which is separate from your everyday browser.',
      },
      {
        q: 'Does Playwright MCP ask before submitting a form?',
        a: 'It does not classify actions by risk. Tool descriptions name the element so the client can show it, but there is no built-in approval step for submits, payments or deletions, and no hand-off for passwords.',
      },
      {
        q: 'Which is better for testing a website?',
        a: 'Playwright MCP, especially if you need Firefox or WebKit, network mocking or tracing. BrowserZap is built for an agent doing real work in a person\'s own browser, not for test suites.',
      },
      {
        q: 'Does Playwright MCP run my existing Playwright tests?',
        a: 'No. It exposes browser actions to an agent; it is not a test runner. Use Playwright itself or its CLI for tests, and the MCP server when an agent needs to explore or automate a page.',
      },
      {
        q: 'Can Playwright MCP run headless in CI?',
        a: 'Yes. It runs headed by default and accepts --headless, and the project publishes a Docker image for headless Chromium in CI.',
      },
    ],
    sources: [
      { label: 'Playwright MCP documentation', url: 'https://playwright.dev/docs/getting-started-mcp' },
      { label: 'microsoft/playwright-mcp (tools, options, license)', url: 'https://github.com/microsoft/playwright-mcp' },
    ],
  },
  {
    slug: 'chrome-devtools-mcp',
    group: 'MCP browser tools',
    name: 'Chrome DevTools MCP',
    vendor: 'Google',
    license: 'Apache-2.0',
    price: 'Free',
    metaDescription:
      'BrowserZap vs Chrome DevTools MCP: browser work in your own Chrome with approvals, versus Google\'s performance, network and debugging toolkit.',
    runsIn: 'A Chrome instance it controls (official Chrome or Chrome for Testing)',
    summary:
      'Chrome DevTools MCP is Google\'s MCP server that gives a coding agent Chrome DevTools: performance traces, Lighthouse, network and console inspection, DOM and CSS. It is free and open source and aimed at debugging the site you are building, not at working in your signed-in browser with approvals.',
    howItWorks:
      'The server launches a Chrome instance and exposes DevTools capabilities as MCP tools: navigate and interact with pages, read console and network activity, record and analyse performance traces, take memory snapshots, run Lighthouse audits and inspect the DOM and CSS. It is available as an MCP server and a CLI.',
    practice:
      'If the task is "why is LCP 4.2 s on this page", reach for Chrome DevTools MCP. If it is "change the plan on this customer\'s account", use BrowserZap and approve the save.',
    bestFor: 'Performance work, Core Web Vitals, network and console debugging, and coding agents fixing their own web app.',
    browserzapWins: [
      'Works in your existing Chrome profile and logins, with you watching and able to stop it.',
      'Approvals for consequential actions and a hand-off for passwords and one-time codes.',
      'Record and replay a task with new values; many rows and run reports are included.',
      'No arbitrary JavaScript tool: the agent gets task-level browser tools only.',
    ],
    competitorWins: [
      'The deepest performance tooling: traces, LCP breakdowns, render-blocking analysis and CrUX data.',
      'Lighthouse audits, memory snapshots and full DevTools inspection.',
      'Official Google project with first-class Chrome and DevTools integration.',
      'Excellent for verifying and debugging a site an agent is building.',
    ],
    chooseThem:
      'Choose Chrome DevTools MCP to measure and fix performance, debug console and network errors, or audit a site you are developing.',
    chooseZap:
      'Choose BrowserZap when the task is real browser work in your own account: filling a form, switching a setting, replaying a routine, with approval before anything risky.',
    values: [
      'Its own Chrome; attach via CDP',
      'No',
      'No',
      'No',
      'Snapshot refs; agent picks',
      'No',
      'No',
      'Yes (script evaluation)',
      'Yes',
      'Free (Apache-2.0)',
    ],
    faqs: [
      {
        q: 'Is Chrome DevTools MCP the same as BrowserZap?',
        a: 'No. Chrome DevTools MCP is a debugging and performance tool for the site you are building. BrowserZap is a browser-control layer for an agent doing real tasks in your own signed-in Chrome, with approvals, hand-offs and replayable workflows.',
      },
      {
        q: 'Can Chrome DevTools MCP use my everyday Chrome profile?',
        a: 'It works with a Chrome instance it controls and can attach over CDP; it is not designed around your personal profile, approvals or a person watching the tab.',
      },
      {
        q: 'Does it have approvals for risky actions?',
        a: 'No. There is no risk classification for submits, payments or deletions, and no password hand-off.',
      },
      {
        q: 'Can Chrome DevTools MCP record performance traces?',
        a: 'Yes. performance_start_trace and performance_stop_trace record a trace, and performance_analyze_insight explains an insight such as an LCP breakdown. It also runs Lighthouse audits.',
      },
      {
        q: 'Does it work with Chrome for Testing?',
        a: 'Google documents support for Google Chrome and Chrome for Testing; check the project README for the exact versions and flags.',
      },
    ],
    sources: [
      { label: 'Chrome DevTools MCP announcement', url: 'https://developer.chrome.com/blog/chrome-devtools-mcp' },
      { label: 'ChromeDevTools/chrome-devtools-mcp', url: 'https://github.com/ChromeDevTools/chrome-devtools-mcp' },
    ],
  },
  {
    slug: 'browser-mcp',
    group: 'MCP browser tools',
    name: 'Browser MCP',
    vendor: 'Browser MCP',
    license: 'Open source (see repository)',
    price: 'Free local use',
    metaDescription:
      'BrowserZap vs Browser MCP: both drive your real Chrome locally. Compare per-action approvals, password hand-off, workflows, JavaScript and price.',
    runsIn: 'Your real Chrome profile, local only',
    summary:
      'Browser MCP is a Chrome extension plus a local MCP server that lets an agent drive your real browser. It pairs once with a six-digit code, works in its own tab group, and offers Stop. It exposes one command-style browser tool and no per-action approvals for risky actions or a workflow runner.',
    howItWorks:
      'A local process on 127.0.0.1 talks to a Chrome extension, which debugs only the tabs the agent owns. The agent gets one browser tool whose commands cover navigation, click, fill, key presses, snapshots, screenshots, waits, console and network. Targets can be Playwright locators, CSS selectors or snapshot refs, and an eval command runs JavaScript.',
    practice:
      'If you want a one-command local browser for a quick lookup, Browser MCP is enough. If the agent will submit, send or pay, BrowserZap adds the approval and the record of what it did.',
    bestFor: 'A simple, local, one-tool setup in the browser you already use.',
    browserzapWins: [
      'Risk-based approval before submits, sends, payments and deletions; Browser MCP pairs once and then lets the agent act.',
      'A hand-off for passwords, cards and one-time codes, with the person finishing the step on the page.',
      'Record once and replay with new values; many rows and runs with a report are included.',
      'Task-level tools instead of an eval command, so arbitrary code is not part of the contract.',
    ],
    competitorWins: [
      'A single, compact browser tool that is easy to understand and cheap in tokens.',
      'Uses your real profile and shows agents\' tabs in a group you can see.',
      'Stop in the popup pauses every agent.',
      'One command to add it to most MCP clients.',
    ],
    chooseThem:
      'Choose Browser MCP for a quick, minimal local setup where you watch the agent and do not need saved workflows or per-action approvals.',
    chooseZap:
      'Choose BrowserZap when you need approvals before consequential actions, a password hand-off, and repeatable workflows; run reports are included.',
    values: [
      'Yes',
      'No (one Allow per pairing)',
      'No',
      'Yes',
      'Locators; agent picks',
      'No',
      'No',
      'Yes (eval)',
      'Yes',
      'Free local use',
    ],
    faqs: [
      {
        q: 'Does Browser MCP ask before submitting a form?',
        a: 'No. It has a one-time pairing Allow and a Stop button, but no per-action risk approval for submits, payments or deletions, and no password hand-off.',
      },
      {
        q: 'Can Browser MCP replay a saved task?',
        a: 'It does not include a workflow runner. The agent repeats the task, or you write the automation yourself.',
      },
      {
        q: 'How is BrowserZap different from Browser MCP?',
        a: 'Both use your real Chrome locally. BrowserZap adds risk-based approvals, sensitive-field hand-off, exact ambiguity refusal, slow-site diagnosis and record-and-replay workflows.',
      },
      {
        q: 'Is Browser MCP free?',
        a: 'The local extension and MCP server are free to use at the time of writing. Check browsermcp.io for the current terms, since the project can change its plans.',
      },
      {
        q: 'Does Browser MCP work in Firefox?',
        a: 'No. It needs Chrome\'s debugger API, so it works in Chrome and Chromium browsers such as Edge and Brave, not Firefox.',
      },
    ],
    sources: [
      { label: 'Browser MCP', url: 'https://browsermcp.io/' },
      { label: 'Browser MCP documentation', url: 'https://browsermcp.io/docs' },
    ],
  },
  {
    slug: 'browser-use',
    group: 'MCP browser tools',
    name: 'Browser Use',
    vendor: 'Browser Use',
    license: 'MIT (library)',
    price: 'Free library; cloud from $0.02/browser-hour',
    metaDescription:
      'BrowserZap vs Browser Use: a person-approved browser tool versus an autonomous agent library with cloud browsers. Features, safety and price compared.',
    runsIn: 'A local browser, including your Chrome profile; or its cloud browser',
    summary:
      'Browser Use is an open-source Python and TypeScript browser-agent library, not just an MCP tool server. It gives an LLM a browser and lets the model decide the steps, locally or on its cloud browsers. It is powerful for autonomous research and extraction; it does not put a person\'s approval in front of risky actions.',
    howItWorks:
      'You give an Agent a task and a model. The library drives a local browser (including Chrome with your profile) or a Browser Use Cloud browser, with optional stealth, CAPTCHA handling and proxies. A saved run can be replayed with new variables, and an MCP server and CLI expose it to other agents.',
    practice:
      'If you want the model to plan a 20-step research task on a cloud browser, Browser Use fits. If a person must approve each consequential step in their own account, BrowserZap fits.',
    bestFor: 'Autonomous multi-step tasks, data extraction and running browser agents at cloud scale.',
    browserzapWins: [
      'A person approves submits, sends, payments and deletions; Browser Use runs autonomously.',
      'In default mode, a password hand-off instead of the agent handling credentials.',
      'Deterministic exact targeting with ambiguity refusal, rather than a model choosing the next click.',
      'No cloud browser and no model key needed for the browser layer: the agent you already use stays in charge.',
    ],
    competitorWins: [
      'A complete autonomous agent that plans and adapts, not only a tool surface.',
      'Cloud browsers with stealth, CAPTCHA handling, residential proxies and a live view.',
      'A very large open-source community and a mature Python/TypeScript ecosystem.',
      'Saved-run replay with variables and a benchmark suite.',
    ],
    chooseThem:
      'Choose Browser Use for autonomous research, scraping at scale, or when the model itself should plan every step and a cloud browser is acceptable.',
    chooseZap:
      'Choose BrowserZap when a person must stay in control of a real account: approvals, sensitive fields, Stop, and repeatable workflows on your own machine.',
    values: [
      'Local profile; cloud syncs cookies',
      'No',
      'No',
      'No (code-level)',
      'Model decides',
      'Yes (saved runs)',
      'Via code/cloud',
      'Yes (Python/TS)',
      'Yes (MCP server)',
      'Free library; cloud $0.02/h',
    ],
    faqs: [
      {
        q: 'Is Browser Use an MCP server?',
        a: 'It can be used through an MCP server and CLI, but its core is an agent library: you give it a task and a model, and it plans the steps. BrowserZap is an MCP tool surface for the agent you already run.',
      },
      {
        q: 'Can Browser Use use my own Chrome profile?',
        a: 'Locally it can reuse a Chrome profile. Its cloud browser syncs cookies only, not local storage, IndexedDB or extensions, so some sites need a fresh sign-in.',
      },
      {
        q: 'Which is safer for actions that spend money?',
        a: 'BrowserZap is built around that case: a consequential click waits for your approval and is never retried blindly. Browser Use runs autonomously and has no equivalent per-action approval.',
      },
      {
        q: 'Do I need an API key to use Browser Use?',
        a: 'The library needs a model provider (for example an OpenAI or Anthropic key) unless you run a local model. Its cloud browsers and BU2 model use a Browser Use API key.',
      },
      {
        q: 'Can Browser Use run on my own machine without the cloud?',
        a: 'Yes. The Python library can drive a local browser, including a Chrome profile, with no Browser Use cloud account.',
      },
    ],
    sources: [
      { label: 'browser-use/browser-use', url: 'https://github.com/browser-use/browser-use' },
      { label: 'Browser Use documentation', url: 'https://docs.browser-use.com' },
    ],
  },
  {
    slug: 'puppeteer-mcp',
    group: 'MCP browser tools',
    name: 'Puppeteer MCP',
    vendor: 'Community projects',
    license: 'Open source (varies)',
    price: 'Free',
    metaDescription:
      'BrowserZap vs Puppeteer MCP: a maintained, approval-first MCP browser tool versus community Puppeteer servers with raw selectors and script execution.',
    runsIn: 'A new Chromium, or an existing Chrome in some implementations',
    summary:
      'Puppeteer MCP is a family of community MCP servers that wrap Puppeteer: navigate, click, fill, take screenshots and run JavaScript, in a new browser or an existing Chrome. It is free and familiar to developers already using Puppeteer, but it has no approvals, hand-offs or workflow runner and quality varies by maintainer.',
    howItWorks:
      'A community MCP server exposes Puppeteer actions. Most launch their own Chromium; some can connect to an existing Chrome window. Targets are CSS selectors or coordinates, and script execution is usually available. There is no single maintained reference implementation.',
    practice:
      'If you already have a Puppeteer script and want an agent to run it, a Puppeteer MCP server is direct. If you want a maintained tool contract with approvals and workflows, BrowserZap is the safer base.',
    bestFor: 'Simple Puppeteer automation by developers already comfortable with selectors and scripts.',
    browserzapWins: [
      'Risk-based approvals and a password hand-off, which community Puppeteer servers do not provide.',
      'Exact, semantic targeting with ambiguity refusal rather than selectors the agent guesses.',
      'Record and replay workflows, slow-site diagnosis and a maintained, tested tool contract.',
      'No arbitrary JavaScript tool, and a fixed extension permission set.',
    ],
    competitorWins: [
      'Familiar to anyone who already writes Puppeteer.',
      'Small and easy to read or fork.',
      'Script execution and raw selectors allow unusual automations.',
      'No vendor account or licence.',
    ],
    chooseThem:
      'Choose a Puppeteer MCP server for a small, familiar automation where you control the code and do not need approvals or saved workflows.',
    chooseZap:
      'Choose BrowserZap when safety, exact targeting and repeatable workflows matter more than raw scripting freedom.',
    values: [
      'Optional (connect to Chrome)',
      'No',
      'No',
      'No',
      'Selectors; agent picks',
      'No',
      'No',
      'Yes (execute)',
      'Yes',
      'Free (open source)',
    ],
    faqs: [
      {
        q: 'Is there an official Puppeteer MCP server?',
        a: 'There is no single official one; several community projects wrap Puppeteer. Features, maintenance and safety vary by project, so check the repository you use.',
      },
      {
        q: 'Does Puppeteer MCP have approvals?',
        a: 'No. Community servers expose raw Puppeteer actions, including script execution, without risk-based approvals or a password hand-off.',
      },
      {
        q: 'Can it use my existing Chrome?',
        a: 'Some implementations can connect to an existing Chrome window; others launch their own Chromium. It depends on the project.',
      },
      {
        q: 'Which Puppeteer MCP server should I use?',
        a: 'There is no official reference server. Compare the community repositories by maintenance, tools and safety, and pin a version you have reviewed.',
      },
      {
        q: 'Does Puppeteer MCP support Firefox?',
        a: 'Puppeteer\'s Firefox support is experimental and most MCP wrappers target Chromium. Check the specific project before relying on it.',
      },
    ],
    sources: [
      { label: 'puppeteer-mcp-server (community)', url: 'https://github.com/merajmehrabi/puppeteer-mcp-server' },
      { label: 'Puppeteer documentation', url: 'https://pptr.dev/' },
    ],
  },
  {
    slug: 'claude-in-chrome',
    group: 'Built-in AI browsers',
    name: 'Claude in Chrome',
    vendor: 'Anthropic',
    license: 'Proprietary (Claude plans)',
    price: 'Included with paid Claude plans',
    metaDescription:
      'BrowserZap vs Claude in Chrome: an agent-agnostic MCP tool with approvals and workflows, versus Claude’s own browser extension on paid plans.',
    runsIn: 'Your Chrome, through Anthropic’s extension; Claude only',
    summary:
      'Claude in Chrome is Anthropic’s extension that lets Claude read the page you are signed in to, click, type and fill forms in a side panel. It is generally available on paid Claude plans, works across tabs and can act autonomously with a safety classifier. It is Claude-only and not an MCP server for other agents.',
    howItWorks:
      'The extension runs Claude in a Chrome side panel with access to the current page and the tabs you put in its group. It can work across tabs, run tasks in the background, and pair with Claude Cowork and Claude Code. A safety classifier reviews actions before they run, Permissions Mode grants site-by-site access, and purchases or financial actions stop for you.',
    practice:
      'If you already pay for Claude and want Claude itself to browse, Claude in Chrome is the shortest path. If you use Claude Code, Codex, Cursor or several agents, BrowserZap gives them the same browser with approvals and replayable workflows.',
    bestFor: 'Claude subscribers who want Claude itself to browse, research and act in their tabs.',
    browserzapWins: [
      'Works with any MCP agent, not only Claude: Claude Code, Codex, Cursor or a mix.',
      'Free; no Claude subscription is required for the browser layer.',
      'Deterministic exact targeting and ambiguity refusal, rather than a model choosing the next click.',
      'Record and replay workflows with parameters and resume, plus several Chrome profiles; run reports and history are included.',
    ],
    competitorWins: [
      'Native Claude in the side panel, with Cowork, skills, plugins and connectors.',
      'Works across tabs, runs tasks in the background, and continues in the Claude desktop, mobile and web apps.',
      'Automatic approvals with a safety classifier, Permissions Mode and admin controls for Enterprise.',
      'Prompt-injection defenses tested against real attacks and documented publicly.',
    ],
    chooseThem:
      'Choose Claude in Chrome if you already pay for Claude and want Claude itself to browse, research and act in your tabs.',
    chooseZap:
      'Choose BrowserZap when the agent is Claude Code, Codex, Cursor or another MCP client, and the work needs approvals and repeatable workflows.',
    values: [
      'Yes',
      'Yes (classifier or manual)',
      'Partial (signed-in session)',
      'Yes (manual mode)',
      'Model decides',
      'No (tasks/skills)',
      'No',
      'No (UI actions)',
      'No (Claude only)',
      'Paid Claude plans',
    ],
    faqs: [
      {
        q: 'Is Claude in Chrome free?',
        a: 'It is included with paid Claude plans. There is no free-plan access at the time of writing.',
      },
      {
        q: 'Can other agents use Claude in Chrome?',
        a: 'No. It is Anthropic’s extension for Claude; other MCP clients cannot connect to it. BrowserZap is the agent-agnostic option.',
      },
      {
        q: 'Does Claude in Chrome ask before risky actions?',
        a: 'It can auto-approve actions that a safety classifier judges safe, or you can keep manual approval. Purchases and financial actions wait for you.',
      },
      {
        q: 'Does it work outside Chrome?',
        a: 'No. Anthropic says it does not run on other Chromium browsers or on mobile yet.',
      },
    ],
    sources: [
      { label: 'Claude in Chrome', url: 'https://claude.com/claude-in-chrome' },
      { label: 'Claude in Chrome is generally available', url: 'https://claude.com/resources/articles/claude-in-chrome-generally-available' },
    ],
  },
  {
    slug: 'gemini-in-chrome',
    group: 'Built-in AI browsers',
    name: 'Gemini in Chrome',
    vendor: 'Google',
    license: 'Proprietary (Google AI plans)',
    price: 'Google AI Pro/Ultra for auto browse',
    metaDescription:
      'BrowserZap vs Gemini in Chrome: an agent-agnostic MCP tool with approvals and workflows, versus Google’s built-in Gemini side panel and auto browse.',
    runsIn: 'Chrome itself, on Windows, macOS and Chromebook Plus; Gemini only',
    summary:
      'Gemini in Chrome is Google’s built-in assistant with a side panel and auto browse. On Windows, macOS and Chromebook Plus in the US, it can research across tabs, fill forms and run errands, and it pauses for confirmation on purchases and social posts. It is Gemini-only and not an MCP server for other agents.',
    howItWorks:
      'Gemini runs in Chrome’s side panel on Gemini 3 and can use Connected Apps such as Gmail, Calendar, Maps, Flights and Shopping. Auto browse, in preview for Google AI Pro and Ultra subscribers in the US, handles multi-step chores; it can use Google Password Manager when you allow it and asks for confirmation before purchases or social posts.',
    practice:
      'If you live in Google’s apps and want Gemini to run errands in Chrome, auto browse fits. If your coding agent must do repeatable work in your own Chrome with approvals, BrowserZap fits.',
    bestFor: 'Google AI subscribers who want Gemini itself to research, fill forms and run errands in Chrome.',
    browserzapWins: [
      'Works with any MCP agent, not only Gemini; your coding agent can drive the same browser.',
      'Free; no Google AI subscription is required for the browser layer.',
      'Exact semantic targeting and ambiguity refusal instead of a model deciding the click.',
      'Replayable workflows with parameters, approvals and a password hand-off, local only; reports are included.',
    ],
    competitorWins: [
      'Built into Chrome, with no extension to install.',
      'Gemini 3, auto browse, Nano Banana image editing and deep Google app integrations.',
      'Pauses for confirmation on purchases, social posts and other sensitive actions.',
      'Available on Windows, macOS and Chromebook Plus, with Google account context.',
    ],
    chooseThem:
      'Choose Gemini in Chrome if you use Google AI plans and want Gemini itself to handle research and errands in Chrome.',
    chooseZap:
      'Choose BrowserZap when the agent is Claude Code, Codex, Cursor or another MCP client, and the work must be repeatable and approved.',
    values: [
      'Yes',
      'Yes (confirms sensitive actions)',
      'Partial (Password Manager)',
      'Yes (take over)',
      'Model decides',
      'No',
      'No',
      'No (auto browse)',
      'No (Gemini only)',
      'Google AI Pro/Ultra for auto browse',
    ],
    faqs: [
      {
        q: 'Is Gemini in Chrome free?',
        a: 'The side panel is available to Gemini in Chrome users. Auto browse is rolling out in preview in the US for Google AI Pro and Google AI Ultra subscribers.',
      },
      {
        q: 'Can other agents use Gemini in Chrome?',
        a: 'No. It is Google’s assistant inside Chrome, not an MCP server, so Claude Code, Cursor or Codex cannot connect to it.',
      },
      {
        q: 'Does it ask before buying something?',
        a: 'Auto browse is designed to pause and ask for confirmation before purchases, social posts and similar sensitive actions.',
      },
      {
        q: 'Which platforms does it support?',
        a: 'At launch, Windows, macOS and Chromebook Plus in the US. Check Google’s current availability for your account and region.',
      },
    ],
    sources: [
      { label: 'The new era of browsing: Gemini in Chrome', url: 'https://blog.google/products-and-platforms/products/chrome/gemini-3-auto-browse/' },
      { label: 'Gemini in Chrome overview', url: 'https://gemini.google/overview/gemini-in-chrome/' },
    ],
  },
  {
    slug: 'stagehand',
    group: 'Automation frameworks',
    name: 'Stagehand',
    vendor: 'Browserbase',
    license: 'Open source (see repository)',
    price: 'Free SDK; Browserbase cloud paid',
    metaDescription:
      'BrowserZap vs Stagehand: an MCP browser tool for agents with approvals, versus Browserbase’s code-first TypeScript, Python and Go automation SDK.',
    runsIn: 'A local Chromium or a Browserbase cloud browser; your own code',
    summary:
      'Stagehand is Browserbase’s code-first browser automation framework. Developers mix AI primitives (act, extract, observe) with Playwright-style page APIs in TypeScript, Python or Go, locally or on Browserbase cloud browsers. It is a library for building automations, not an MCP tool surface for an agent.',
    howItWorks:
      'Your code calls Stagehand’s AI primitives or familiar page methods. It drives Chromium over the Chrome DevTools Protocol, works with any model you configure, returns typed extraction results and reports token and timing metrics. Browserbase recommends its cloud for caching and its model gateway.',
    practice:
      'If you are writing an automation in TypeScript or Python and want AI steps inside it, Stagehand is the developer tool. If you want an agent to do a repeatable task without a script, BrowserZap is the agent tool.',
    bestFor: 'Developers building production browser automations or agent harnesses in code.',
    browserzapWins: [
      'No code to write: an MCP tool surface the agent already speaks.',
      'Approvals, a password hand-off and Stop for real accounts, with no arbitrary JavaScript tool.',
      'Record and replay workflows without a script, with exact targeting and ambiguity refusal.',
      'A free, local core with no cloud requirement.',
    ],
    competitorWins: [
      'Code-first control: mix deterministic Playwright-style calls with AI steps.',
      'TypeScript, Python and Go SDKs, typed extraction and built-in model metrics.',
      'Works with any Chromium over CDP and scales to Browserbase cloud browsers.',
      'A strong fit for developers building their own agent harness.',
    ],
    chooseThem:
      'Choose Stagehand if you are writing a browser automation or agent harness in TypeScript, Python or Go and want AI steps inside your code.',
    chooseZap:
      'Choose BrowserZap when an existing MCP agent should perform a repeatable task in your own browser, with approvals and no script.',
    values: [
      'Yes (local or Browserbase)',
      'No (code decides)',
      'No',
      'No (code-level)',
      'Code/model chooses',
      'No (reusable scripts)',
      'Via code/cloud',
      'Yes (SDK)',
      'No (SDK)',
      'Open source; Browserbase cloud paid',
    ],
    faqs: [
      {
        q: 'Is Stagehand an MCP server?',
        a: 'No. It is a TypeScript, Python and Go SDK for developers building browser automations; an agent cannot connect to it over MCP.',
      },
      {
        q: 'Do I need Browserbase to use Stagehand?',
        a: 'No. It can drive a local Chromium browser. Browserbase is recommended for cloud browsers, caching and its model gateway.',
      },
      {
        q: 'Does Stagehand have approvals?',
        a: 'No. Your code decides what runs; there is no person-in-the-loop approval layer for consequential actions.',
      },
      {
        q: 'When should I use Stagehand instead of BrowserZap?',
        a: 'When you are writing an automation and want AI steps inside it. Use BrowserZap when an agent should perform a repeatable task in your own browser without a script.',
      },
    ],
    sources: [
      { label: 'Stagehand introduction', url: 'https://docs.stagehand.dev/v4/first-steps/introduction' },
      { label: 'Browserbase', url: 'https://www.browserbase.com/' },
    ],
  },
];

export const COMPARE_PATH = '/compare';
export const vsPath = (slug: string) => `/vs/${slug}`;

export const COMPARISON_UPDATED = '2026-10-30';
