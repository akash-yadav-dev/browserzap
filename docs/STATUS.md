# BrowserZap status

[Documentation](README.md) · [Release history](../CHANGELOG.md) · [Open issues](https://github.com/akash-yadav-dev/browserzap/issues)

## Current development

BrowserZap is open source since [PR #113](https://github.com/akash-yadav-dev/browserzap/pull/113), under one licence, [AGPL-3.0-only](../LICENSE), with no paid tier ([D-0.9-5](DECISIONS.md)). The bridge includes batch runs, version history, restore and local reports without activation. Deleting a workflow keeps its saved versions. See [workflow storage](WORKFLOWS.md).

Settings → Help links to public issues, private vulnerability reporting and the source repository. External changes need owner review. Dependabot covers npm dependencies in the root and website, plus GitHub Actions.

## Verification and release

**0.9.3 is not released.** Its first part is on `main` ([PR #118](https://github.com/akash-yadav-dev/browserzap/pull/118)); the rest comes with `feature/release-0.9.3`: an agent can ask to start in bypass mode (D-0.10-3), one light and dark look for the page, the side panel and Settings (D-0.10-4), and more careful presses. npm and the store are on 0.9.2. All checks pass, and it goes out in one step with the launch film. What is left is the release itself: upload the store zip named in [store/NEXT.md](store/NEXT.md), the manual Release run once the store shows 0.9.3 Published, then the website, then the film is posted. Excel Online typing is not checked on the live site. Evidence: [0.9.3 checklist](releases/0.9.3-release-checklist.md).

The local release check for 0.9.3 passed 877 unit and integration tests and four package tests. Browser checks and hosted CI are separate. Consult the PR for the final results before release. Merging source does not publish the npm package, extension or website.

## Historical records

- [Status, defect log and previous priorities](archive/status-2026-12-22.md)
- [Performance review and release handoff](archive/review-2026-12-22.md)
- [Original audit tracker](AUDIT.md)
