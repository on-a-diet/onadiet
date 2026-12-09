# Changelog

All notable, user-facing changes to onadiet are recorded here, in the
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) form. Every package (`onadiet`, `@onadiet/core`,
`@onadiet/image`, `@onadiet/pdf` and `@onadiet/svg`) is released together at one version. Changes land under
**[Unreleased]** and are cut into a version on release. The per-package `CHANGELOG.md` files under `packages/` are
frozen history up to 0.1.1; new entries go here.

## [Unreleased]

### Added

- **`onadiet`, `@onadiet/pdf`:** scanned PDFs whose page images use an ICC-based RGB or gray colour space are now slimmed (CMYK is still left alone).

### Changed

- Releases are now published from a pushed version tag, with npm provenance.
- **`onadiet`:** `diet plan --json` reports `"action": "plan"` on kept and failed outcomes; it used to say `"slim"`.
- **`onadiet`, `@onadiet/image`:** receipt wording changed: the refusal to overwrite the original now says why and
  suggests another `--out`, and the animated-image and `cleanse` messages no longer name a release.
- **`onadiet`:** `--to-total` now applies the gentlest plan that fits, so it may apply `lowcarb` where it used to apply
  `balanced`.
- **`@onadiet/svg`, `@onadiet/image`:** library callers now get typed failures for invalid requests.
  `svgAdapter.slim` returns an `UNKNOWN_PLAN` failure instead of throwing, and both adapters return `INVALID_SIZE` for an
  invalid byte target (the image adapter also for an invalid floor), where the image adapter used to say
  `UNSUPPORTED_INPUT` and the SVG adapter `TARGET_INFEASIBLE`.
- **`onadiet`, `@onadiet/core`:** folder runs (`diet <dir>`, `diet plan <dir>`, `--to-each`, `--to-total`) exit 2 when a file or a folder cannot be read, staged or written; the JSON report gains `totals.failed` and a per-file `failed` flag, and `ok` is false when any file failed.

### Fixed

- **`@onadiet/pdf`, `onadiet`:** JPEG images whose filter is written as a one-element array, `/Filter [ /DCTDecode ]`,
  are now slimmed instead of skipped; images with real decode parameters are still left untouched. A kept-original
  receipt now says why.
- **`@onadiet/pdf`:** images whose JPEG data carries its own colour profile are no longer colour-shifted when slimmed, and CMYK JPEG data mislabelled as gray or RGB is left untouched instead of being re-encoded.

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
