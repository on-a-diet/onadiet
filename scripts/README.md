# scripts

Scripts a maintainer or CI runs from the repository root. The release scripts back `.github/workflows/release.yml`
and `.github/workflows/ci.yml`; their tests are in `tests/scripts/` (`pnpm run test:release`). The release steps
themselves are in [`RELEASING.md`](../RELEASING.md).

```text
 pull request (ci.yml)                    tag push vX.Y.Z (release.yml)
 ─────────────────────                    ─────────────────────────────
 pnpm run test:release                    verify job
 check-release.mjs --environment            check-release.mjs --tag vX.Y.Z
                                              changelog-section.mjs   (inside --tag: notes exist?)
 local: pnpm run check                      check-release.mjs --environment
   -> check-release.mjs (offline)           audit-release.mjs       (advisories?)
   -> smoke.cjs                             smoke.cjs, then pnpm pack
                                            verify-tarballs.mjs --require-extra --from <dir>
                                          publish job   (runs none of these; publishes the checked tarballs)
                                          github-release job
                                            verify-published.mjs    (did it land?)
                                            changelog-section.mjs   (the Release notes)
```

Every script exits 0 on success and non-zero on any failure, and each fails closed: input it cannot read is an error,
never a pass. Errors go to stderr, prefixed with the script's name.

## smoke.cjs

Loads each built package by name (ESM and CJS entry points, the `diet` CLI's `--help`, and the native sharp load in `@onadiet/image` and `@onadiet/pdf`) as the last check before the
tarballs are made. Runs in CI and in `pnpm run check`, after `pnpm run build`. No flags. A failure prints which
package or entry point did not load.

```text
pnpm run build && pnpm run smoke
```

## check-release.mjs

The release-setup check. Offline it verifies that `PUBLISHED_PACKAGES` in `release.yml` names exactly the publishable
manifests under `packages/`, that every publishable package is at one version, and that every pending changeset
names only public, known packages. Runs on every pull request (`--environment`), in `pnpm run check` (offline) and in
the `verify` job (`--tag`, then `--environment`, two steps).

| Flag            | Effect                                                                                                                                                                |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--environment` | Also reads the GitHub `release` environment: it must exist, have a reviewer, and admit the `v*.*.*` tag pattern and no pattern that matches every ref. Needs network. |
| `--tag vX.Y.Z`  | Also checks the tag against the tree: every manifest at X.Y.Z, no pending changeset, and a non-empty `## [X.Y.Z]` section in `CHANGELOG.md`.                          |

Inputs: `.github/workflows/release.yml`, `packages/*/package.json`, `.changeset/*.md`, `CHANGELOG.md`, the root
`package.json` repository URL. Environment variables: `GITHUB_TOKEN` for `--environment`;
`GITHUB_REPOSITORY` when set in Actions.

Errors, each naming what to fix:

- the workflow does not declare `PUBLISHED_PACKAGES` as one single-quoted line, lists a name twice, lists a name no
  publishable manifest has, or a publishable manifest is not listed (a new package must have its npm name created and
  bound before it is added);
- packages are not at one version;
- a changeset names a private or unknown package;
- unknown or incomplete arguments (prints usage);
- `--environment`: the environment is missing, has no reviewer, does not admit the version tag, admits every ref, or
  the API answered with a timeout, a 5xx or anything unreadable;
- `--tag`: the tag is not `v` plus a manifest version, a manifest disagrees, a changeset is still pending, or the
  changelog section is missing, empty or too large.

```text
node ./scripts/check-release.mjs --tag v0.2.0
```

## changelog-section.mjs

Prints one version's section of `CHANGELOG.md`, used as the GitHub Release notes. Runs in `check-release.mjs --tag`
(before anything is published) and in the `github-release` job (the real extraction).

Usage: `node scripts/changelog-section.mjs <version> [--file <changelog>]`. A leading `v` is accepted. No environment
variables.

Errors: no version argument (prints usage); no `## [<version>]` section; an empty section, or one holding only a
comment; a section over the size cap (120,000 characters, under GitHub's body limit).

```text
node scripts/changelog-section.mjs v0.2.0 > notes.md
```

## audit-release.mjs

Audits production dependencies at release time, because an advisory can appear after the merge, and blocks only on
advisories that reach a published package (an advisory reaching only a private or example workspace is reported, not
blocking). Runs in the `verify` job and in the manual path in `RELEASING.md`.

Flag: `--level=high|moderate|low` (default `high`). Reads `pnpm-lock.yaml` and runs `pnpm audit`; no environment
variables.

Errors: an unknown level; no publishable packages found; the lockfile's workspace projects unreadable or empty; no
usable audit report after 3 attempts; a report whose totals the listed advisories do not account for; an advisory
whose path starts at a project the script cannot place; and the blocking case, where each advisory at or above the
level is printed as `::error::<severity> advisory in <module> ...` followed by the count.

```text
node ./scripts/audit-release.mjs --level=high
```

## verify-tarballs.mjs

Scans the packed tarballs (every byte, including sourcemaps) for private keys, cloud credentials, absolute home paths,
references the public cannot follow, and the private needles. A hit is reported by pattern name, or by needle number
for a private needle, never by the matched text. Runs in the `verify` job on the tarballs that will be published, and
by hand before a manual publish.

| Flag              | Effect                                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| `--require-extra` | Fails when no private needle is supplied. The release always sets it.                           |
| `--from <dir>`    | Scans the tarballs already in `<dir>` (exactly one per publishable package) instead of packing. |
| `--root <dir>`    | Reads packages from `<dir>/packages`; used by the tests.                                        |

Environment variables: `LEAK_SCAN_EXTRA` (needles, one regular expression per line; a repository secret in CI),
`LEAK_NEEDLES_FILE` (path of a needles file; defaults to the gitignored `.leak-needles` of this checkout or the main
worktree). `#` starts a comment in either source.

Errors: `--root` or `--from` without an existing folder; an invalid needle expression (reported by number);
`--require-extra` with no needle supplied; a missing or extra tarball for the publishable set; `pnpm pack` producing
nothing for a package; and a finding, listed per package with the kind of pattern that matched.

```text
LEAK_NEEDLES_FILE=.leak-needles node scripts/verify-tarballs.mjs --require-extra
```

## verify-published.mjs

Reads the public npm registry after the publish and fails unless the set published equals `PUBLISHED_PACKAGES`, every
package resolves at its version, and every one carries a provenance attestation. Runs in the `github-release` job,
before the Release is created. It retries briefly to absorb registry propagation.

Usage: `node scripts/verify-published.mjs '<published packages JSON>' '<space-separated expected names>'`. No flags or
environment variables.

Errors: the first argument is not JSON or not an array; the expected list is empty (not a pass); the published set
differs from the expected names; a package is not resolvable on the registry at that version; a package was published
without a provenance attestation (check that the publish job still holds `id-token: write` and ran on a GitHub-hosted
runner).

```text
node scripts/verify-published.mjs '[{"name":"onadiet","version":"0.2.0"}]' 'onadiet'
```
