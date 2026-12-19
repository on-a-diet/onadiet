# scripts

Repository-level scripts: small programs that are run by developers and CI, not shipped in any npm package.
Each script is described below with what it checks, how to run it, and what a failure looks like.

## Table of contents

- [Package smoke test (`smoke.cjs`)](#package-smoke-test-smokecjs)
  - [What it checks and why](#what-it-checks-and-why)
  - [What it exercises](#what-it-exercises)
  - [How to run it](#how-to-run-it)
  - [When CI runs it](#when-ci-runs-it)
  - [What a failure looks like](#what-a-failure-looks-like)
  - [What it stores](#what-it-stores)
- [Release scripts](#release-scripts)
  - [check-release.mjs](#check-releasemjs)
  - [changelog-section.mjs](#changelog-sectionmjs)
  - [audit-release.mjs](#audit-releasemjs)
  - [verify-tarballs.mjs](#verify-tarballsmjs)
  - [verify-published.mjs](#verify-publishedmjs)
  - [tree-tested.mjs](#tree-testedmjs)

## Package smoke test (`smoke.cjs`)

### What it checks and why

The unit tests import source files. This script does something different: it loads the **built** packages the
way a user's project would, **by package name**, on real Node, under **both** module systems. That exercises
each package's `exports` map (the `import` and `require` conditions), not just the files in `dist/`.

It guards against the failures that only appear after packaging: a broken `exports` map, a missing build
output, a CommonJS/ESM interop regression, or a native dependency (`sharp`) that fails to load. Any of these
would pass every unit test and still ship a package that cannot be imported.

For each of the five packages it checks that the expected exports exist and that one cheap, I/O-free behavior
works:

| Package          | Exports required                                                                        | Behavior checked                                                                                                                           |
| ---------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `@onadiet/core`  | `parseSize`, `formatBytes`, `savedPercent`, `resolvePlan`, `DIET_PLANS`, `OnadietError` | `parseSize('5mb')` is `5000000`; `resolvePlan('keto').plan` is `'keto'`.                                                                   |
| `onadiet` (CLI)  | `run`, `nodePorts`                                                                      | `run(['--help'], nodePorts)` returns code `0` and output containing `diet`. `--help` touches no files, so the real ports are safe.         |
| `@onadiet/pdf`   | `pdfAdapter`, `sharpImageCodec`, `ssimMetric`, `PDF_ADAPTER_KIND`                       | Adapter kind is `pdf`; `detect` accepts the bytes of `%PDF-`. Loading the package pulls in `sharp`, so a broken native install fails here. |
| `@onadiet/image` | `imageAdapter`, `sniffImageFormat`, `sharpImageCodec`, `IMAGE_ADAPTER_KIND`             | Adapter kind is `image`; `detect` accepts PNG magic bytes; `sniffImageFormat` of a JPEG header is `jpeg`.                                  |
| `@onadiet/svg`   | `svgAdapter`, `looksLikeSvg`, `optimizeSvg`, `configForPlan`                            | Adapter kind is `svg`; `detect` accepts `<svg `; `detect` rejects `%PDF` (no false positive).                                              |

It also runs the built `diet` binary (`packages/cli/bin/diet.js`) three ways:

| Check        | What it proves                                                                                                                                                                                                   |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Streams      | `--version` prints the package version on standard output and nothing on standard error; `completion fish` exits 3 with empty standard output.                                                                   |
| Lazy loading | `diet --version` imports none of `sharp`, `pdf-lib` or `svgo`, and `diet weigh <svg file>` imports all three (the control that proves the recorder sees them). It reads what was imported, not how long it took. |
| Closed pipe  | `diet --help` whose standard output is closed before the first write exits 0 with nothing on standard error, so no `write EPIPE` stack trace.                                                                    |

The lazy-loading check runs the binary with `node --import scripts/record-imports.mjs`. That file is a Node loader
that appends every module specifier to a log file named by the `ONADIET_IMPORT_LOG` environment variable; one file
serves as both the `--import` preload (which registers it) and the loader's `resolve` hook.

The script itself is dependency-free CommonJS (it builds its sample bytes with `Uint8Array.of`, not `Buffer`).

### What it exercises

```text
                       scripts/smoke.cjs   (plain CommonJS, run by Node)
                                │
              ┌─────────────────┴─────────────────┐
              ▼                                   ▼
     require('<name>')                    await import('<name>')
     "require" condition                  "import" condition
     of each exports map                  of each exports map
              │                                   │
              └─────────────────┬─────────────────┘
                                ▼
     package name            resolves (via node_modules workspace link) to
     ──────────────────      ───────────────────────────────────────────────
     @onadiet/core     ───►  packages/core   dist/index.cjs  |  dist/index.js
     onadiet           ───►  packages/cli    dist/index.cjs  |  dist/index.js
     @onadiet/pdf      ───►  packages/pdf    dist/index.cjs  |  dist/index.js
     @onadiet/image    ───►  packages/image  dist/index.cjs  |  dist/index.js
     @onadiet/svg      ───►  packages/svg    dist/index.cjs  |  dist/index.js
                                │
                                ▼
          check required exports exist  ->  call one cheap function  ->  compare to expected value
                                │
                                ▼
          "smoke: OK — @onadiet/core, onadiet, @onadiet/pdf, @onadiet/image, @onadiet/svg
                       load under import + require"
```

The names resolve because the repository root lists all five packages as workspace dependencies. The `dist`
files named above are the ones the `core` and `cli` `exports` maps point at; the other packages are resolved
the same way through their own maps.

### How to run it

The packages must be built first, because the script imports their `dist/` output:

```bash
pnpm run build
pnpm run smoke
```

`pnpm run smoke` is the root script `node scripts/smoke.cjs`. The aggregate `pnpm run check` runs it last,
after lint, format check, typecheck, tests and build. On success it prints one line and exits 0:

```text
smoke: OK — @onadiet/core, onadiet, @onadiet/pdf, @onadiet/image, @onadiet/svg load under import + require
```

### When CI runs it

In the `check` job of `.github/workflows/ci.yml`, as the final step (`pnpm run smoke`), right after
`pnpm run build`. That job runs on every pull request and every push to `main` (a push confined to `site/` or `assets/`
skips it), on both Node 22 and Node 24.

### What a failure looks like

The script prints `smoke: FAILED — <reason>` to stderr and exits 1. The reason names the module system
(`require` or `import`), the package and the problem:

```text
smoke: FAILED — require @onadiet/core: missing export parseSize
smoke: FAILED — import: cli run(--help) failed
smoke: FAILED — require @onadiet/pdf: detect failed
```

A failure that never reaches one of those messages (for example `Cannot find module '@onadiet/pdf'` or a
`sharp` load error) is thrown while resolving or loading the package and is reported the same way, as
`smoke: FAILED — <the error message>`. The usual causes:

| Message                                    | Likely cause                                                                                                                                    |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `Cannot find module` / package path errors | Packages were not built, or an `exports` map points at a file the build no longer produces.                                                     |
| `missing export <name>`                    | An export was renamed or removed without updating the barrel, or the wrong condition resolves.                                                  |
| `detect failed` / `wrong adapter kind`     | An adapter's sniffing or identity changed.                                                                                                      |
| `cli run(--help) failed`                   | `run(['--help'])` returned a non-zero code, or the help text no longer contains `diet`. A load failure gives a module-resolution error instead. |
| A native load error from `sharp`           | The native dependency did not install for this platform.                                                                                        |

### What it stores

Nothing. It reads built package files through Node's module loader, writes nothing to disk, uses no network,
and leaves no temp files.

## Release scripts

The release scripts back `.github/workflows/release.yml` and `.github/workflows/ci.yml`; their tests are in
`tests/scripts/` (`pnpm run test:release`). The release steps themselves are in [`RELEASING.md`](../RELEASING.md).
The smoke test above runs in both flows, as the last check before the tarballs are made.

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

 before the tag push (a person or agent, locally)
 ────────────────────────────────────────────────
 tree-tested.mjs <merge sha>   (is this commit a squash of an already-tested head?)
```

Every script exits 0 on success and non-zero on any failure, and each fails closed: input it cannot read is an error,
never a pass. Errors go to stderr, prefixed with the script's name.

### check-release.mjs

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

### changelog-section.mjs

Prints one version's section of `CHANGELOG.md`, used as the GitHub Release notes. Runs in `check-release.mjs --tag`
(before anything is published) and in the `github-release` job (the real extraction).

Usage: `node scripts/changelog-section.mjs <version> [--file <changelog>]`. A leading `v` is accepted. No environment
variables.

Errors: no version argument (prints usage); no `## [<version>]` section; an empty section, or one holding only a
comment; a section over the size cap (120,000 characters, under GitHub's body limit).

```text
node scripts/changelog-section.mjs v0.2.0 > notes.md
```

### audit-release.mjs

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

### verify-tarballs.mjs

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

### verify-published.mjs

Reads the public npm registry after the publish and fails unless the set published equals `PUBLISHED_PACKAGES`, every
package resolves at its version, and every one carries a provenance attestation. Runs in the `github-release` job,
before the Release is created. It retries every 5 seconds, for up to 12 minutes in all, to absorb registry
propagation.

Usage: `node scripts/verify-published.mjs '<published packages JSON>' '<space-separated expected names>'`. No flags or
environment variables.

Errors: the first argument is not JSON or not an array; the expected list is empty (not a pass); the published set
differs from the expected names; a package is not resolvable on the registry at that version; a package was published
without a provenance attestation (check that the publish job still holds `id-token: write` and ran on a GitHub-hosted
runner).

```text
node scripts/verify-published.mjs '[{"name":"onadiet","version":"0.2.0"}]' 'onadiet'
```

### tree-tested.mjs

Proves that a merge commit may be tagged without waiting for `main`'s own CI run. It asks the GitHub API for the
merged pull request whose `merge_commit_sha` is the commit, compares the commit's tree (`git rev-parse
<sha>^{tree}`, so the commit must be fetched locally) with the tree of that pull request's head commit, and checks
that the latest run of each required check (`check (22)`, `check (24)`, `integration`) on that head concluded
`success`. It exits 0 with one line giving the reason, or 1 naming what it could not prove. It fails closed: an API
or git error is a refusal, never a pass.

Usage: `GITHUB_TOKEN="$(gh auth token)" node scripts/tree-tested.mjs <full merge commit SHA>`. `GITHUB_REPOSITORY`
(default `on-a-diet/onadiet`) names the repository. The token is only sent to api.github.com and is never printed.

Errors: the argument is not a 40-character SHA; `GITHUB_TOKEN` is unset; no merged pull request has that SHA as its
merge commit (a rebase merge, a direct push or a wrong SHA); the trees differ (the pull request changed after its
checks, or the merge was not a squash of the head); a required check has no run or its latest run did not succeed; a
GitHub API call or `git rev-parse` failed.

```text
GITHUB_TOKEN="$(gh auth token)" node scripts/tree-tested.mjs c01a162d1d2be9c5825ffb62adb5e23124ebfae3
```
