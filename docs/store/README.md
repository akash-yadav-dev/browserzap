# Chrome Web Store records

What is live in the Chrome Web Store, release by release, kept in git so anyone can see exactly what users were shown
and what the reviewer was told.

**Read it in a browser:** open `docs/store/index.html` (tabs for the next listing, each submission with its images, the
release checklist; a Copy button on every text block). Regenerate it after editing any of these files:
`node scripts/store-page.mjs`. The Markdown files stay the source of truth.

```
docs/store/
  README.md          this file: the rules
  TEMPLATE.md        copy this for a new submission
  NEXT.md            the draft for the next submission: edit this as features land
  <version>/
    LISTING.md       exactly what was submitted: text, answers, package, images, review result
    images/          the screenshots and promo tile that were uploaded
```

## Rules

1. **One folder per submission**, named after the extension version (`0.7.0/`). A listing-only change with no new
   package gets a suffix (`0.7.0-listing-2/`).
2. **A submitted folder is never edited**, except its **Review** section (status, date, reviewer notes). If something was
   wrong, the next submission fixes it.
3. **`LISTING.md` holds the text exactly as pasted** into the dashboard, not a summary. If the dashboard and the file
   disagree, the dashboard wins and the file is corrected the same day with a note.
4. **`NEXT.md` is updated in the same pull request as the feature it describes.** A feature that changes what a user
   sees (panel, permissions, setup, limits) is not done until `NEXT.md` says so, or says why the listing does not change.
5. **Nothing planned goes in.** The description promises only what the submitted package does and is tested. Pro
   features are named only as "planned", never as available, until they are on sale.
6. The package in a record is the CI artifact from `store-package.yml` for the release commit, with its sha256. A local
   build must give the same hash (the panel CSS build is reproducible since 0.7.0).

The release checklist that uses these files is [docs/RELEASE_CHECKLIST.md](../RELEASE_CHECKLIST.md).

## History

| Version | Submitted | Package sha256 | Visibility | Review |
|---|---|---|---|---|
| 0.5.0 | 2026-10-29 | (not recorded) | Unlisted | Approved 2026-10-29 |
| [0.7.0](0.7.0/LISTING.md) | 2026-11-02 | `7f0534dd…27cd3` | **Public** | Approved, published 2026-11-02 |
| [0.8.0](0.8.0/LISTING.md) | 2026-11-03 | `2dcf554b…3ab3b2` | **Public** | Approved, published 2026-11-04 |
