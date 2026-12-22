# Contributing to BrowserZap

[Open an issue](https://github.com/akash-yadav-dev/browserzap/issues/new/choose) to describe a bug or propose a change. Use synthetic examples. Follow [SECURITY.md](SECURITY.md) for vulnerabilities.

1. Fork the repository and branch from main. Use Node.js 22 or later and run `npm ci`.
2. Keep the change focused and add a regression test. Preserve Stop, approvals, hand-offs, origin checks and redaction.
3. Run `npm run release:check`. For browser changes also run `npm run build:e2e` and `npm run test:e2e`. See [Testing](docs/TESTING.md).
4. Open a pull request with the reason, tests and any privacy or compatibility impact. Outside contributions need approval from @akash-yadav-dev. New commits require a fresh review. Approval to run CI is separate from approval to merge.

Contribute only work you can license under [AGPL-3.0-only](LICENSE). Preserve third-party notices.
