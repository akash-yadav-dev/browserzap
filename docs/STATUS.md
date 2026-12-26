# BrowserZap status

[Documentation](README.md) · [Release history](../CHANGELOG.md) · [Open issues](https://github.com/akash-yadav-dev/browserzap/issues)

## Current development

BrowserZap is open source since [PR #113](https://github.com/akash-yadav-dev/browserzap/pull/113), under one licence, [AGPL-3.0-only](../LICENSE), with no paid tier ([D-0.9-5](DECISIONS.md)). The bridge includes batch runs, version history, restore and local reports without activation. Deleting a workflow keeps its saved versions. See [workflow storage](WORKFLOWS.md).

Settings → Help links to public issues, private vulnerability reporting and the source repository. External changes need owner review. Dependabot covers npm dependencies in the root and website, plus GitHub Actions.

## Verification and release

The local release check for the transition passed 811 unit and integration tests and four package tests. Browser checks and hosted CI are separate. Consult the PR for the final results before release. Merging source does not publish the npm package, extension or website.

## Historical records

- [Status, defect log and previous priorities](archive/status-2026-12-22.md)
- [Performance review and release handoff](archive/review-2026-12-22.md)
- [Original audit tracker](AUDIT.md)
