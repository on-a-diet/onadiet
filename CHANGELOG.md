# Changelog

All notable, user-facing changes to onadiet are recorded here, in the
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) form. Every package (`onadiet`, `@onadiet/core`,
`@onadiet/image`, `@onadiet/pdf` and `@onadiet/svg`) is released together at one version. Changes land under
**[Unreleased]** and are cut into a version on release. The per-package `CHANGELOG.md` files under `packages/` are
frozen history up to 0.1.1; new entries go here.

## [Unreleased]

### Changed

- Releases are now published from a pushed version tag, with npm provenance.

## [0.1.1] — 2026-07-21

### Changed

- Documentation only: the package READMEs now reflect the public npm release. No code changed; this patch exists to
  refresh the npm package pages. Published by hand, without provenance.

## [0.1.0] — 2026-07-21

### Added

- The first coordinated public release: every published package at `0.1.0`, published by hand, without provenance.
- **`onadiet`**, **`@onadiet/core`**: `--max-input` skips or refuses oversized files, with a stat-only check, and
  folder mode streams outputs to disk so memory stays bounded on large trees.
- **`onadiet`**, **`@onadiet/core`**: `--timeout` and an `AbortSignal` on a slim request cancel it cleanly, with an
  honest `ABORTED` outcome and no partial write.
- **`onadiet`**, **`@onadiet/core`**, **`@onadiet/image`**, **`@onadiet/pdf`**: an opt-in `--fast` path encodes each
  image once at a fixed quality.
- **`onadiet`**, **`@onadiet/image`**: under `--format auto`, the per-format search runs concurrently.

The per-package changelogs, [`packages/cli`](packages/cli/CHANGELOG.md), [`packages/core`](packages/core/CHANGELOG.md),
[`packages/image`](packages/image/CHANGELOG.md), [`packages/pdf`](packages/pdf/CHANGELOG.md) and
[`packages/svg`](packages/svg/CHANGELOG.md), hold the detail.
