# web/ — browserzap.com

The marketing site, as a **Next.js app** (App Router) exported statically and served by
Cloudflare Pages. It lives in the same repository as the product so the copy, the
screenshots and the licence text cannot drift apart.

```cmd
npm --prefix web install   :: once, after cloning (this app has its own lockfile)
npm run build:site     :: from the repository root  ->  web/out
npm run deploy:site    :: build + upload to Cloudflare Pages (project "browserzap")
```

## Structure

```
web/
├─ app/
│  ├─ layout.tsx          the document: fonts, metadata, header, footer, skip link
│  ├─ page.tsx            /            home
│  ├─ docs/page.tsx       /docs
│  ├─ benchmarks/page.tsx /benchmarks
│  ├─ privacy/page.tsx    /privacy
│  ├─ security/page.tsx   /security
│  ├─ terms/page.tsx      /terms
│  ├─ not-found.tsx       404
│  └─ globals.css         Tailwind v4 source + design tokens
├─ components/
│  ├─ site-header.tsx     the one header (client component: menu + theme toggle)
│  ├─ site-footer.tsx
│  └─ mark.tsx            the logo, inline SVG
└─ public/                copied as-is to the site root
   ├─ theme.js            applies the saved theme before first paint
   ├─ _headers            CSP, HSTS and cache rules for Cloudflare Pages
   ├─ _redirects          old paths → canonical pages
   ├─ fonts/              the two self-hosted variable faces
   └─ favicon.svg, logo.svg, og.png, robots.txt, llms.txt
```

## Deployment

The Cloudflare Pages project is `browserzap` (account **Akashdev**) and it serves
`browserzap.com`, `www.browserzap.com` and `browserzap.pages.dev`. It was created by
**direct upload**, not by a Git integration. The Release run uploads it after npm (`docs/RELEASE.md` §3a); by hand:

```cmd
npm run deploy:site
```

That runs `next build` (static export to `web/out`) and then:

```cmd
wrangler pages deploy --branch main      :: from web/, the version pinned in web/package.json
```

Preview without touching the live domain:

```cmd
npm run build:site
wrangler pages deploy web/out --project-name browserzap --branch preview
```

Rollback: the Pages dashboard lists every previous deployment and can restore one.
Deployments are immutable, so nothing is lost by redeploying.

## Rules

- **The header exists once**, in `components/site-header.tsx`. Never duplicate it.
- **Navigation appears twice by design** — the desktop bar and the mobile panel. Adding a
  page means editing `LINKS` once (both lists read from it).
- **No inline JavaScript.** `_headers` sets `script-src 'self' 'unsafe-inline'` only
  because Next hydrates with inline `<script>` tags; new code belongs in a file under
  `public/` or in a component.
- **Self-hosted fonts only.** No font CDN. The one third-party request is the self-hosted
  Minilytics analytics script in `app/layout.tsx`; `_headers` allows exactly
  `https://minilytics.akashdev.pro` in `script-src` and `connect-src`.
- **Analytics.** The script loads once from the root layout on every page. Track calls to action
  with `data-ml-goal="…"` attributes (no JavaScript); the privacy policy describes the two
  first-party cookies it sets.
- Design tokens live in `app/globals.css` and are shared with the extension UI
  (`src/sidepanel/sidepanel.css`). The brand blue is `#3F5FE8` on light, `#8EA2FF` on dark.
- `site/` is the previous hand-written static build. It is kept only until this app is
  live on the domain; after that it can be removed with
  `git rm -r site scripts/build-site.mjs`.
