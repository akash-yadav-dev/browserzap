# BrowserZap status

[Documentation](README.md) · [Release history](../CHANGELOG.md) · [Open issues](https://github.com/akash-yadav-dev/browserzap/issues)

## Current development

BrowserZap is open source since [PR #113](https://github.com/akash-yadav-dev/browserzap/pull/113), under one licence, [AGPL-3.0-only](../LICENSE), with no paid tier ([D-0.9-5](DECISIONS.md)). The bridge includes batch runs, version history, restore and local reports without activation. Deleting a workflow keeps its saved versions. See [workflow storage](WORKFLOWS.md).

Settings → Help links to public issues, private vulnerability reporting and the source repository. External changes need owner review. Dependabot covers npm dependencies in the root and website, plus GitHub Actions.

## Verification and release

**0.9.3 is released** (28 December 2026): Chrome Web Store, npm and browserzap.com. The launch film is on the home page. The Release run's first npm publish was refused (`E422`: `package.json` had no `repository`, which npm's provenance needs now that the repository is public), so the owner published the package built from `v0.9.3` by hand (the same checksum as the run's, without provenance), and re-running the run deployed the site. Left for the owner: post the film, and add the `www` redirect in Cloudflare. Excel Online typing is not checked on the live site. Evidence: [0.9.3 checklist](releases/0.9.3-release-checklist.md) and [store record](store/0.9.3/LISTING.md).

The release check for 0.9.3 passed 877 unit and integration tests and four package tests. Browser checks and hosted CI are separate. Merging source does not publish the npm package, extension or website.

## Historical records

- [Status, defect log and previous priorities](archive/status-2026-12-22.md)
- [Performance review and release handoff](archive/review-2026-12-22.md)
- [Original audit tracker](AUDIT.md)
