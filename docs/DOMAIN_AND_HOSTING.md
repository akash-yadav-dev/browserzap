# browserzap.com — domain, hosting and email (Cloudflare)

**State on 2026-10-23:** zone active on Cloudflare (nameservers moved from Spaceship); Pages project `browserzap`
created and deployed; `browserzap.com` and `www.browserzap.com` connected (proxied CNAMEs to `browserzap.pages.dev`),
active with TLS. **Still to do:** the www → root redirect rule (§2), Email Routing (§3), DNSSEC and DMARC (§1, §3),
Search Console verification and sitemap (§4).

The domain was bought on 2026-10-23 and its DNS is moving to Cloudflare. This is the checklist to finish, in order.
Everything here is done in your Cloudflare and registrar accounts; nothing in the repository holds a credential.

## 1. Move DNS to Cloudflare

1. Cloudflare dashboard → **Add a domain** → `browserzap.com` → Free plan.
2. At your registrar, replace the nameservers with the two Cloudflare shows. Wait until the domain shows **Active**
   (minutes to a few hours).
3. **SSL/TLS → Edge Certificates**: turn on *Always Use HTTPS*, set *Minimum TLS Version* to 1.2.
4. **DNS → Settings → DNSSEC**: enable it, then add the DS record it shows at your registrar.

## 2. The website (Cloudflare Pages)

The site lives in `web/`: a Next.js app exported as static pages (`web/README.md`), Tailwind compiled at
build time, fonts self-hosted from `web/public/fonts/` (Newsreader for headlines, Inter for text), one 1 KB script
(`web/public/theme.js`, the light/dark toggle, remembered on the visitor's device only), no cookies, no analytics.

Design rules (inspired by the calm, editorial style of mailcheap.ai, not copied): one neutral grey ramp carries
canvas, cards, text and borders in light and dark; the brand blue from the logo appears only on the logo, links, focus
and small "live" accents; serif headlines, 18 px muted body copy, sections 96–128 px apart; depth from a 1 px ring
instead of shadows. The product demo on the home page is CSS-only tabs (Inspect, Click, Approve, Slow site, Replay)
showing real BrowserZap result shapes.

```cmd
npm run build:site                                    :: web/ → web/out
npm --prefix web exec -- wrangler login               :: once: opens Cloudflare in your browser
npm --prefix web exec -- wrangler pages project create browserzap --production-branch main   :: once
npm run deploy:site                                   :: build + upload web/out, by hand
```

Since 0.9.3 the Release run deploys the site by itself after npm (`website` job, docs/RELEASE.md §3a); the command above
stays for a text fix between releases. Its Cloudflare token is an owner-made user token with **Cloudflare Pages: Edit** on
this account only, saved as `CLOUDFLARE_API_TOKEN` in the GitHub environment `website`. To replace it: make a new one,
save it there, delete the old one in Cloudflare.

Then in **Workers & Pages → browserzap → Custom domains**: add `browserzap.com` and `www.browserzap.com`. Cloudflare
creates the DNS records and certificates by itself.

### 2a. Early-access list and roadmap votes (2026-11-03, retired with 0.9.3)

> **Retired.** Pro is gone (D-0.9-5), so the forms and `web/functions/api/` were removed from the site; the next deploy
> takes the endpoints below off browserzap.com. The D1 database keeps the earlier sign-ups, and `npm run site:data` still
> reads them. The rest of this section describes how it worked.

The site is the Next.js static export in `web/` plus a small API in `web/functions/api/` (Cloudflare Pages Functions)
backed by the D1 database `browserzap-site` (binding `DB`, `web/wrangler.toml`; tables in `web/db/schema.sql`).

| Endpoint | What it does |
|---|---|
| `POST /api/notify` | Joins the early-access list: email, voted feature ids, optional note, source page |
| `GET /api/ideas` | Public roadmap: `planned` and `approved` ideas with vote counts |
| `POST /api/ideas` | Suggests an idea; stored `pending`, never shown until approved |
| `POST /api/vote` | One vote per idea per visitor |

Guards: writes need an `Origin` of browserzap.com (or a `browserzap.pages.dev` preview) and a JSON body under 4 KB;
a hidden honeypot field; per-visitor rate limits (5 sign-ups an hour, 5 suggestions a day, 60 votes an hour). Visitors
are identified by a salted SHA-256 of the IP (Pages secret `VOTER_SALT`); no IP is stored.

**There is no admin page.** The data is read and moderated only with the owner's Cloudflare login:

```cmd
npm run site:data                       :: sign-ups, votes, pending suggestions, ideas by votes
npm run site:data -- signups            :: every sign-up
npm run site:data -- pending            :: suggestions waiting for review
npm run site:data -- approve 12         :: show suggestion 12 on /ideas  (reject 12 hides it)
```

Every "Add to Chrome" button links to the store with `utm_source=browserzap.com&utm_campaign=<placement>` and fires
a Minilytics goal (`store_click`, `pro_notify`, `idea_vote`, `idea_suggest`). Deploy with `npm run deploy:site`
(`web/`: `next build` then `wrangler pages deploy`).

Send `www` to the main address: **Rules → Redirect Rules → Create** → *When* hostname equals `www.browserzap.com`,
*Then* dynamic redirect to `concat("https://browserzap.com", http.request.uri.path)`, status 301, preserve query string.

What the site sends with every page is in `web/public/_headers`: a strict Content-Security-Policy
(`default-src 'none'`, with only the site itself and the self-hosted Minilytics origin allowed),
HSTS, `nosniff`, no framing. Old paths are redirected in `web/public/_redirects`.

Do **not** turn on Cloudflare Web Analytics or other trackers. The only analytics is the
self-hosted Minilytics script (`https://minilytics.akashdev.pro`, website id
`5b101t4z4l2b4c2l`) loaded once in `web/app/layout.tsx`; the privacy policy names it and the two
first-party cookies it sets.

## 3. Email addresses (Cloudflare Email Routing)

The site and the product use `hello@`, `security@` and `privacy@browserzap.com`.

1. **Email → Email Routing → Enable.** Cloudflare adds the MX and SPF (`v=spf1 include:_spf.mx.cloudflare.net ~all`)
   records.
2. **Destination addresses**: add your personal inbox and confirm the email Cloudflare sends.
3. **Routing rules**: create `hello`, `security` and `privacy`, each forwarding to that inbox.
4. Protect the domain from spoofing. While no mail is *sent* from @browserzap.com, add a TXT record:
   `_dmarc` → `v=DMARC1; p=quarantine; adkim=r; aspf=r`. Revisit it before sending mail from the domain
   (e.g. replying as hello@ through a mail provider, which needs that provider's SPF/DKIM records first).

## 4. Prove ownership to Google (needed for the Chrome Web Store)

The Web Store shows a "verified" site only for a domain you own in Google Search Console.

1. <https://search.google.com/search-console> → **Add property** → *Domain* → `browserzap.com`.
2. Add the `google-site-verification=…` TXT record it gives you in Cloudflare DNS, then **Verify**.
3. Submit `https://browserzap.com/sitemap.xml` under *Sitemaps*.

## 5. After the site is live

- Check <https://browserzap.com>, `/privacy`, `/security`, `/docs`, `/benchmarks` and a missing page (shows the 404).
- Check the headers: `curl -sI https://browserzap.com | findstr /i "content-security strict-transport"`.
- Send a test email to hello@, security@ and privacy@.
- Use `https://browserzap.com/privacy` as the privacy policy URL in the Chrome Web Store listing
  (docs/STORE_LISTING.md).

## Where the domain is used in the product

| Place | Value |
|---|---|
| `src/manifest.json` `homepage_url` | `https://browserzap.com` (Chrome's "Visit website" link) |
| `package.json` `homepage`, `bugs.email` | `https://browserzap.com`, `hello@browserzap.com` |
| README, privacy policy, security page | website, `hello@`, `security@`, `privacy@` |
