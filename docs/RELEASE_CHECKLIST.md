# Release checklist

Two kinds of release (owner decision 2026-11-02). Copy the right list into the release pull request and tick it
there; the pull request is the record of what was checked. How each step is done is in [RELEASE.md](RELEASE.md).

| Kind | Versions | Who sees it | Published to |
|---|---|---|---|
| **Public** | 0.7.0, 1.0.0, … | Everyone | Chrome Web Store, npm, browserzap.com |
| **Internal** | 0.8.x, … | The owner only | Nothing. Built and installed from the checkout |

## Internal release

For trying work on the owner's own machine before it is public. **It must never publish by accident.**

- [ ] Use `release/<minor>` by default. The owner approved merging 0.9.4 into `main` for internal testing on 1 January 2027.
- [ ] `npm run verify` and the fast E2E lane are green; any failure is logged in the internal scope file.
- [ ] Version: `0.8.0-internal.N` style or a plain bump on the release branch, no public tag. A merge to main can build a ZIP. Keep the manual Release workflow off.
- [ ] Install from the checkout: `npm run build`, `npm install -g .`, `browserzap setup --dev`,
      `browserzap restart-bridge`, then Load unpacked `extension/` in the profile you test with (turn the store copy
      off in that profile).
- [ ] Findings and bugs go into the internal scope file for that release, to be fixed before the next public release.
- [ ] No website deployment or dashboard submission. For 0.9.4 the existing store notes are a draft for a future public release.

## Public release

### 1. Scope and changes

- [ ] When moving beyond internal 0.9.4 and 0.9.5, remove the root package’s private flag only for an approved public version. Update the website to match. The internal website check pins the public site to 0.9.3 for these two trials.

- [ ] The list of changes since the last public release is written from git, not from memory:
      `git log --oneline v<last>..HEAD` and the merged pull requests. Every item is either in the CHANGELOG or
      deliberately left out (internal-only, held behind a feature switch).
- [ ] Features held back (e.g. `src/sidepanel/features.ts`) are off in this build and not
      described anywhere public.

### 2. Promises match the product

- [ ] Every claim on the website (`web/`), in `README.md`, in `llms.txt` / `llms-full.txt` / `pricing.md` and in
      `docs/store/NEXT.md` is shipped in this build **and** matches the current defaults. Nothing planned is described
      as available.
- [ ] **Defaults & permissions audit:** verify `DEFAULT_PERMISSIONS` (`src/permissions/rules.ts`) and approval UX
      (on-page card + side panel + "Always allow on this site" + Settings → Permissions + 8 s same-call hold) match
      `/`, `/docs/how-it-works`, `/docs/files`, `/docs/tools`, `/security`, `/privacy`, `pricing.md`, `llms-full.txt`,
      `README.md`, `bridge-server/tools.js` and the `mcp-transport.js` instructions. Never describe `file_upload` as always
      prompting when `upload` defaults to `allow`.
- [ ] **Behavior & caveats audit:** every behavioral change in the release (e.g., trusted background clicks via focus
      emulation, lazy response-body buffering in `page_request`/`page_har`, remembered profile per folder, new CLI flags
      like `--timings` / `--forget` / `--screenshots`) is reflected across `/docs/how-it-works`, `/docs/debugging`,
      `/docs/profiles`, `/docs/configuration`, `/docs/troubleshooting`, and `/docs/tools` (including tool options,
      error codes, and accurate `since` badges — only badge newly added tools, not existing tools with added options).
- [ ] **Setup & client-list parity:** the copyable setup prompt on `/docs` (Option A), Option B, `llms-full.txt`, and
      `README.md` all list the exact same auto-configured MCP clients as `mcpClientFiles()` in `bridge-server/mcp-clients.js`.
- [ ] **CI & testing claims match `.github/workflows/ci.yml`:** never claim E2E or macOS runs "on every change" unless
      those jobs actually trigger on every PR.
- [ ] **Homepage & agent files stay current:** the homepage "New in …" highlight uses the current release's highlights
      (`WHATS_NEW_<version>`), `pricing.md` includes the current release's additions, and no pre-0.7 unpacked wording
      ("same folder", "then reload the extension") remains in user docs.
- [ ] **Automated consistency check:** `npm run build:site && npm --prefix web run seo:check` passes (verifies
      version/tool-count parity, every `MCP_TOOLS` entry documented on `/docs/tools`, SEO limits, and retired-claim guards).
- [ ] Counts agree: tool count (`MCP_TOOLS`, public tools only) on the site and in docs; test counts in TESTING.md.
- [ ] Version agrees everywhere: `package.json`, `src/manifest.json`, `web/lib/site.ts`, `CHANGELOG.md`, the website
      changelog page.
- [ ] Platforms claimed = platforms tested (Windows 10/11, macOS and Linux with Chrome; Edge and WSL noted accurately).

### 3. Quality gates

- [ ] `npm run release:check` green on the release commit.
- [ ] Full `npm run test:e2e` green on the release commit (with at least 3 GB free memory; a run cut short by memory
      does not count). Real-timer lane before the release once it exists (0.8).
- [ ] `npm run demo` (headed) when clicking, keys, tabs, waiting or the panel changed.
- [ ] `npm run audit` and `npm run license:scan`; third-party notices list everything bundled.
- [ ] The owner's own check in real Chrome (docs/REAL_CHROME_TESTING.md), with the store-installed extension when
      the store already has this version, otherwise the unpacked build.
- [ ] CI green on Windows and Ubuntu on the release PR, and macOS once by hand (Actions → CI → Run workflow on the
      release branch: it adds macOS, which costs 10× minutes, so it is not run on every PR).

### 4. Chrome Web Store (before npm)

- [ ] The package is the `store-package.yml` artifact of the release commit; a local build gives the same sha256.
- [ ] Screenshots regenerated if the panel or pages changed (`scripts/store-screenshots.mjs`), checked by eye.
- [ ] `docs/store/NEXT.md` copied to `docs/store/<version>/LISTING.md` with the text **as pasted**, the images in
      `docs/store/<version>/images/`, the sha256 and the date; `docs/store/README.md` history updated;
      `node scripts/store-page.mjs` regenerates `docs/store/index.html`. Committed.
- [ ] Uploaded, listing updated, visibility chosen, submitted. Permission changes since the last submission are
      named in the record (they lengthen review).
- [ ] Review outcome recorded in the **Review** section of the record.

### 5. Publish (only after the store shows the version Published)

- [ ] No open or draft pull request belongs to this release (`gh pr list`); stale ones are merged or closed with a
      reason, and their branches deleted.
- [ ] Nothing that goes into the extension was merged to `main` after the store zip was built (docs-only merges are fine) (or the Release run's sha256 equals the store record's).
- [ ] The release-day PR is merged, because the Release run deploys the site from `main`: `web/lib/site.ts` `released: true` and
      `releasedAt` / `lastUpdated` = the publish date (while it is `false` the banner reads "<version> is in final
      testing"), and three more dates by hand: `FILM.date` in the same file (only the first time the film is public),
      "Effective" in `web/app/privacy/page.tsx` when its text changed (it did for 0.9.3), and the version's heading in
      `web/app/docs/changelog/page.tsx`.
- [ ] The `npm-release` environment asks for the owner's approval (docs/RELEASE.md §3a).
- [ ] Run **Release** by hand on `main` (`gh workflow run release.yml --ref main -f version=<version> -f store_published=true`).
      It creates the tag and the GitHub release; never push a `v*` tag from a laptop.
- [ ] The owner approves the `npm-release` environment in the browser; check `npm view browserzap version` and that `npm pack browserzap@<version>`
      has no `extension/`.
- [ ] The site follows by itself: the run's last job builds it, runs the SEO check, uploads it and reads the live site. Open
      browserzap.com. If the job failed, re-run it, or `npm run build:site`, the SEO check and `npm run deploy:site` by hand.
- [ ] STATUS.md and the roadmap say the version is released; the internal scope items that shipped are moved out.
- [ ] Announce (X first). Then start `docs/store/NEXT.md` for the following release.
