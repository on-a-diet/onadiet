# Releasing onadiet

Status: 0.2.0 (2026-12-09) was the first release through this pipeline, with a provenance attestation on every
package; 0.1.0 and 0.1.1 were published by hand.

How a new version of the five packages, `onadiet`, `@onadiet/core`, `@onadiet/image`, `@onadiet/pdf` and `@onadiet/svg`, reaches npm: a maintainer pushes a version
tag, and an automated, tokenless, human-gated workflow publishes it. You never run `npm publish` by hand, except to
create a new package name or as break-glass.

This is the map to the pipeline in `.github/workflows/release.yml`. The scripts it runs are in `./scripts/`, and their
tests are in `tests/scripts/`.

All the packages release **in lockstep**: one version number, one tag, everything published together (a `fixed` group
in `.changeset/config.json`). The publish job works the publish order out from the packed manifests, a package after
every family package it depends on or peers with. The workflow names its packages in one place,
`PUBLISHED_PACKAGES`, and `pnpm check:release` fails when that list and the workspace disagree.

## Table of contents

- [Where this project stands](#where-this-project-stands)
- [Workspace dependency pins](#workspace-dependency-pins)
- [TL;DR: cutting a release](#tldr-cutting-a-release)
- [Security checklist before the tag](#security-checklist-before-the-tag)
- [The version bump](#the-version-bump)
- [What the automation does](#what-the-automation-does)
- [Why the leak scan runs inside `verify`](#why-the-leak-scan-runs-inside-verify)
- [A manual run](#a-manual-run)
- [Why tokenless](#why-tokenless)
- [One-time setup](#one-time-setup)
- [Bootstrapping a name](#bootstrapping-a-name)
- [Manual or break-glass release](#manual-or-break-glass-release)
- [Troubleshooting](#troubleshooting)

## Where this project stands

- **Five packages are published; one workspace package is not.** `onadiet` (the CLI, in `packages/cli`),
  `@onadiet/core`, `@onadiet/image`, `@onadiet/pdf` and `@onadiet/svg` release together at one version.
  `@onadiet/testkit` (`packages/testkit`) is private test support and is never published or versioned.
- **0.1.0 and 0.1.1 were published by hand, without provenance.** A maintainer's own `npm publish` put both on npm, so
  neither carries a build provenance attestation. 0.2.0 was the first release through this pipeline and the first
  version that does.
- **The old release workflow never published.** It ran on every push to `main`, but its publish job was skipped every
  time, so no package was ever published by it. This pipeline replaces it.
- **The git tags so far are per package** (`onadiet@0.1.1`, `@onadiet/core@0.1.1`, and so on). The pipeline's tag is
  one `v<version>` for the whole family, so the first release through it is `v0.1.2` or later.
- **Every name already exists on npm**, so no name needs [bootstrapping](#bootstrapping-a-name) today. That section
  applies only to a package added later.
- **The Trusted Publisher bindings were first exercised by 0.2.0.** Nothing in CI can read a binding back, so before
  each tag, check each of the five names by eye with `npm trust list <package>`: it must show
  `publish, stage publish`. If a name is unbound or lacks "Allow npm publish", the run publishes the packages it reaches
  first and then fails at that one, immutably.
- **The Homebrew tap updates itself.** Nothing in this pipeline touches it: the tap's hourly updater
  (`sync-formula.yml` in `on-a-diet/homebrew-tap`) opens a bump pull request for each new npm version that carries a
  provenance attestation. The maintainer approves that pull request's CI run and then the pull request; a bot opened
  it, so the maintainer's approval counts.

## Workspace dependency pins

Packages in this repository depend on each other with the exact range `workspace:*`, never `workspace:^`. The packages
always release together at one version, so the exact pin `pnpm pack` writes into a tarball is the version that tarball
was built with, and a published package can never resolve a newer version of another package of the family than the one it was tested against. A caret
range would let a later release of one package change what an already-installed package of the family resolves to, which no test of
the older tarball ever saw. A fix to one package still reaches users, because every release republishes all of them.
`tests/scripts/workspace-pins.test.mjs` fails when any publishable `packages/*/package.json` depends on another
publishable package with a different range.

## TL;DR: cutting a release

`main` is protected and squash-merged, so the version bump reaches it through a pull request like any other change,
and the tag goes on the commit that pull request makes on `main`.

1. **Land every change on `main`** with the gate green, a [changeset](#the-version-bump) when it changes what a
   package ships, and its entry under `## [Unreleased]` in `CHANGELOG.md`.
2. **On a `chore/release-<version>` branch, bump every version with one command:** `pnpm version:packages`. It runs
   `changeset version`, which moves every `packages/*/package.json` together and deletes the changesets it consumed,
   then refreshes the lockfile. Run `pnpm install` before anything else on that branch: the new versions change the
   workspace, and pnpm refuses to run any script, the pre-commit hook included, until the install matches. Commit the
   bump before running the full gate.
3. **Cut the changelog section.** Rename `## [Unreleased]` to `## [<version>] — <YYYY-MM-DD>`, the version the
   manifests now carry and the UTC date of the publish (fix the heading before the merge if the publish slips to a
   later UTC day), and open a new, empty `## [Unreleased]` above it. The release notes are that section:
   `./scripts/changelog-section.mjs` quotes it, and the workflow refuses a tag whose version has no section or an empty
   one, before anything is published. Update every place the documents state the version, and the `version` in
   `.claude-plugin/plugin.json`: Claude Code keeps people who installed the Skill on the version that file names
   until it changes, so a release that leaves it alone never reaches them.
4. **Check the branch, then open the pull request, wait for green, and squash-merge it** once it is approved. Before
   opening it: `node scripts/check-release.mjs --tag v<version>` passes (and fails for a wrong tag, as a control),
   `node scripts/changelog-section.mjs <version>` prints the section, and the five packed tarballs pass
   `verify-tarballs --require-extra` with the private needles. A person opens it, so its CI
   runs without anyone approving the runs.
5. **Tag the merge commit by SHA and push the tag**, once `GITHUB_TOKEN="$(gh auth token)" node scripts/tree-tested.mjs <sha>`
   passes. It proves the merge commit's tree equals the pull request head's tree and that `check (22)`,
   `check (24)` and `integration` succeeded on that head, so the squash adds nothing `main`'s CI has not tested; do
   not wait for `main`'s CI run on this commit to finish, but it may only be pending, never failed, when you tag.
   The script also requires the pull request to have merged into `main`, and counts only check runs reported by
   GitHub Actions. The `verify` job re-runs the whole gate
   before anything is published. If the script refuses (for example the merge was not a squash of a tested head),
   wait for `main`'s CI on the commit instead: all three checks finished there, not just "no pending checks". Read
   `main`'s open code-scanning alerts first ([checklist](#security-checklist-before-the-tag)). An agent does this
   with the maintainer's credentials; the maintainer's one release step is the approval in step 6. A SHA, so that a
   pull request which lands after it cannot take the tag instead: `gh pr view <number> --json mergeCommit --jq .mergeCommit.oid`
   prints it, then `git fetch origin && git tag v<version> <sha> && git push origin v<version>`.
   The push prints "Cannot create ref due to creations being restricted": that is the tag ruleset reporting the
   admin bypass, and the tag is created. Confirm it with `git ls-remote --tags origin v<version>`.
6. **Wait for `verify`, then approve `release`.** The first job checks the tag against the tree, re-runs the gate and
   the audit, packs the tarballs and leak-scans them. It needs no approval. The `publish` job then waits on the
   `release` environment: open the run, choose _Review deployments_, and approve `release`. What you approve is a
   build that has already passed. `gh run list -R on-a-diet/onadiet --workflow release.yml --limit 1` finds the run,
   and `gh api repos/on-a-diet/onadiet/actions/runs/<id>/pending_deployments` shows it waiting.
7. `publish` checks the tarballs against their checksums, probes the registry, and publishes every package from those
   tarballs, tokenlessly, with a signed provenance attestation. A third job then reads the registry, and creates the
   GitHub Release with that changelog section as its notes.

8. **Read the release back** once `github-release` has passed:
   - `npm view <package>@<version> version dist.attestations.provenance.predicateType` and `dist-tags.latest`, for all
     five packages;
   - in an empty folder outside the repository, `npm install onadiet@<version> @onadiet/core@<version>`, then
     `npm audit signatures` (0.2.0: 32 verified registry signatures, 10 verified attestations);
   - `gh release view v<version>` against `node scripts/changelog-section.mjs <version>` (trailing blank lines aside);
   - the tap's bump pull request for the new version, for the maintainer to approve.

```text
Figure — a release (expected; the order and the permissions are those of release.yml)

 maintainer                         GitHub Actions
 ──────────                         ──────────────────────────────────────────────────────────────────
 pnpm version:packages
 cut CHANGELOG [Unreleased] ─► PR ─► CI green ─► squash-merge to main
 git tag v0.2.0 <sha> ─► git push origin v0.2.0
                                     │
                                     ▼
                                    verify          contents: read, actions: read; no id-token, no write, no environment
                                     │   tag vs tree, commit on main, environment check, gate, audit,
                                     │   pack, leak scan of the tarballs, SHA256SUMS, upload
 approve `release` ◄─────────────────┤
                                     ▼
                                    publish         id-token: write, contents: read; environment: release
                                     │   download, sums, exact npm, tarball set, registry probes,
                                     │   npm publish <tarball> --provenance  (dependency order)
                                     ▼
                                    github-release  contents: write; only after a real publish from a tag push
                                         registry check (set, version, provenance), notes from CHANGELOG,
                                         gh release create v0.2.0
```

Nothing reaches npm before the approval. Everything in `verify` has passed before you are asked; after it, `publish`
checks the tarballs' sums and set and probes the registry, and any of those can still refuse the run. The publish step
is the one that cannot be taken back.

## Security checklist before the tag

Walk this list on the commit the tag will go on, before step 5 above. Each line is a thing to look at, not a gate that
runs for you.

- [ ] **Dependency audit clean.** `node ./scripts/audit-release.mjs --level=high` (the `verify` job runs it again and
      refuses what it refuses).
- [ ] **Code scanning clean on `main`.** Read the default branch's code-scanning alerts: a pull request's check shows
      only the lines it changed.
- [ ] **`main` is green** for the commit being tagged, on every Node version CI runs; `verify` builds on the one in
      `.nvmrc` only.
- [ ] **The leak scan is clean,** on the tracked files and on the packed tarballs (the `verify` job scans them too,
      with the private needles from the `LEAK_SCAN_EXTRA` secret).
- [ ] **The workflows' permissions are unchanged,** or each change was reviewed: compare the `permissions:` blocks of
      `.github/workflows/release.yml` and the others with the previous tag.
- [ ] **The `release` environment still requires a reviewer and admits only the version tag** (repository settings,
      Environments). `node ./scripts/check-release.mjs --environment` reads both.
- [ ] **Each package's Trusted Publisher is bound with "Allow npm publish" ticked:** `npm trust list <name>` must show
      `publish, stage publish`. Nothing in CI can read it.
- [ ] **No package name is new.** A name that was never published must be [bootstrapped](#bootstrapping-a-name) first.
- [ ] **Version tags can be created only by the maintainer.** A tag ruleset (Settings, Rules, Rulesets, target tags,
      pattern `v*`) restricts creating, updating and deleting `v*` tags to the repository Admin role, the ruleset's
      only bypass actor (bypass mode: always). Today only the maintainer holds Admin, and any admin can also edit the
      ruleset, so the admin list is the boundary: review it before each release. The maintainer's identity pushes the tag (by hand, or an agent with the
      maintainer's credentials), so no workflow needs a bypass. The workflow's
      "tagged commit is on `main`" check runs from the tagged commit's own copy of `release.yml`, so a tag on a branch
      whose workflow file was edited could skip it; the required reviewer on `release` is the gate that remains then,
      so read the commit the `verify` summary shows before approving.
- [ ] **The repository settings still read back as set.** Read, never change, from the maintainer's shell:
      `gh api repos/on-a-diet/onadiet/actions/permissions --jq .sha_pinning_required`,
      `gh api repos/on-a-diet/onadiet --jq '.security_and_analysis, .delete_branch_on_merge'`,
      `gh api repos/on-a-diet/onadiet/private-vulnerability-reporting` and
      `gh api repos/on-a-diet/onadiet/environments/release --jq .can_admins_bypass`, which should be false.
- [ ] **`LEAK_SCAN_EXTRA` is readable by write access.** As a repository secret it is available to a workflow that
      someone with write access dispatches on any branch, so the private names it holds are as private as the list of
      people who can push branches, and to any dependency code that runs in CI or in `verify`. Keep that list short, and do not put a credential in it: it holds names, never
      secrets.

## The version bump

`pnpm version:packages` is the whole bump:

```text
changeset version             # the manifests move together
pnpm install --lockfile-only  # the lockfile follows the manifests
```

**Changesets is used here as a version bumper and nothing else**, and two of its defaults are deliberately off. The
reasoning is in `.changeset/README.md`; the short version:

- **It generates no changelogs** (`"changelog": false`). The project keeps one curated root `CHANGELOG.md`, and
  `./scripts/changelog-section.mjs` quotes one version's section into the GitHub Release, so the two cannot drift. **So
  write the user-facing entry under `[Unreleased]` yourself, in the same change as the code.** A changeset carries the
  bump _type_, not the prose.
- **`changeset publish` is not used.** Publishing is in `release.yml`, which is tokenless, provenance-signed,
  human-gated and carries probes that refuse an unbootstrapped name or a version already on the registry.

Adding a changeset:

```text
pnpm changeset
```

Below 1.0, a breaking change is a **minor** bump. Choose the bump for the family: the packages move together, so any
package you pick bumps all of them; the bump type of the notes waiting in `.changeset/` decides the new version.

`pnpm check:release` fails a pull request in which the manifests are not at one version, and the release refuses a tag
that any manifest disagrees with.

## What the automation does

A pushed `v*.*.*` tag starts a workflow of three jobs, in this order:

```text
  verify ───────────────────▶ publish ───────────────────▶ github-release
  contents: read              environment: release         contents: write
  no id-token, no approval    id-token: write              (a tag push, after a real publish)
  runs every dependency's     waits for the reviewer;      checks the registry, then creates
  code: install, gate,        runs NO repository or        the Release from the changelog
  pack, leak scan,            dependency code: downloads,
  uploads the tarballs        checks, publishes the
  and SHA256SUMS              tarballs
```

`verify` does the following, in order (a run started by hand skips the steps that key on a tag; see
[A manual run](#a-manual-run)). It holds no publish identity, so a dependency that runs in it cannot publish; it can
change the tarballs it uploads, which is why the leak scan reads those very files and why the reviewer approves after
`verify`.

- **Refuses a real publish that does not start from a version tag**, first, before the checkout.
- **Refuses a tagged commit that is not on `main`.** A tag on a feature branch, or on a commit a squash merge dropped,
  would publish a tree no review saw. The run's summary page then shows the tag, the commit and that it is on `main`,
  so the reviewer sees them before approving.
- **Checks the tag against the tree** (`./scripts/check-release.mjs --tag`): the tag is `v` plus the version of every
  package, the packages are at one version, no changeset note is pending (the version bump consumed them), and the
  changelog has a non-empty section for the version.
- **Verifies the `release` environment** (`./scripts/check-release.mjs --environment`): it exists, has a required
  reviewer and a custom deployment policy that admits the `v*.*.*` tag and no pattern that matches every ref. It is
  checked in `verify` because `publish` runs no repository script, and because a missing environment is auto-created
  without protection, so the check has to stop the run before `publish` starts.
- **Re-runs the gates** (lint, format check, type check, tests, the release scripts' tests) against the exact commit
  being published. It does not repeat CI's slower jobs or its Node matrix: it builds on `.nvmrc`. The private needles
  are not in those steps' environment, but that is not isolation: every step runs as the same user in the same
  checkout after the dependencies' code has run, and could be changed by it. They hold names, never credentials.
- **Audits what ships** (`./scripts/audit-release.mjs --level=high`): an advisory at or above `high` that reaches a
  published package blocks. It is repeated here because it is the one gate whose verdict changes with no commit at all.
- **Builds, smoke-tests, then packs the tarballs** with `pnpm pack` (which writes the exact versions of the family into
  the packed `package.json`), **leak-scans those files** (`./scripts/verify-tarballs.mjs --require-extra --from <dir>`,
  which fails on a missing or extra tarball and on the missing `LEAK_SCAN_EXTRA` secret), writes a `SHA256SUMS` over
  them and uploads them as one artifact with a short retention (7 days: it only has to outlive the approval; if it has
  expired, re-run the workflow, which re-verifies). It lists each tarball's name and sum on the run's summary page, so
  the reviewer can read what `publish` will upload.

`publish` then runs, after the approval. It checks out nothing and installs no dependency, so no code from the
repository's dependency tree runs in the one job that can mint the publish token:

- **Checks the tarballs against `SHA256SUMS`**, first: the sums file must match the digest `verify` handed over as a
  job output (the file travels inside the artifact it protects, so a replaced artifact cannot carry a matching one),
  every tarball must match its sum, and the directory may hold nothing the sums do not list.
- **Installs one exact npm** (Trusted Publishing needs 11.5.1 or newer). It is exact, not a floor, because this job
  holds the publish identity and the npm that runs in it is code with that identity; see [Bumping npm](#bumping-npm).
- **Checks the tarball set**: exactly the packages `PUBLISHED_PACKAGES` names, one each, none private, all at one
  version (the tag's, on a tag ref), and works out the publish order from the packed manifests.
- **Refuses a name the registry does not have, and a version it already does.** Both produce a _partial_ release of a
  family that ships in lockstep. A brand-new name has no Trusted Publisher, and this pipeline is tokenless, so
  publishing would put the packages before it on the registry, immutably, and then fail on it. A version already on
  the registry is rejected on the publish, after the packages before it have gone out. Two read-only `npm view` probes
  catch both before anything irreversible happens, and they fail closed: only a clean 404 reads as "not there".
- **Publishes tokenlessly with provenance**: `npm publish <tarball> --provenance --access public` for each tarball, in
  dependency order. `--provenance` is on the command line, so a failed attestation fails the publish instead of
  publishing the tarball unsigned.

`github-release` then runs, only after a real publish from a tag push. It holds the file's one `contents: write`:

- **Reads the registry** (`./scripts/verify-published.mjs`): the set published equals `PUBLISHED_PACKAGES`, every version
  resolves, and every one carries a provenance attestation.
- **Creates one GitHub Release** for the `v<version>` tag, with the changelog section as its notes
  (`./scripts/changelog-section.mjs`, which fails on a missing, empty or oversize section). A hyphenated version is
  marked a pre-release on GitHub and is published under the `next` dist-tag, so `latest` never moves to it (npm
  refuses to publish a prerelease without `--tag`). There is one tag and one Release for the family, not one per
  package.

**The ordering is the design, not an accident.** Everything before the publish is recoverable; the publish is not,
because an npm tarball is immutable outside a 72-hour unpublish window. So every check that can still be _fixed_ runs
before the one step that cannot be undone, and the Release, which announces a version, runs only after the registry
shows it. `tests/scripts/release-workflow.test.mjs` asserts the job graph, the permissions of each job, that only
`publish` holds the environment, and this order.

The workflow's `concurrency` group includes the ref and never cancels: cancelling a build is free, but cancelling a
release part-way leaves npm holding part of the family. Every `uses:` is pinned to a full commit SHA; Dependabot bumps
the SHA and the version comment together.

### Bumping npm

Dependabot does not see the npm version (it is in a shell command, not a manifest), so a bump is a deliberate pull
request: read the npm the last release published with (`npm view <package>@<version> _npmVersion`), pick the newer one
from `npm view npm versions`, read its changelog, and edit the one line `npm install -g npm@<version>` in the
`publish` job of `release.yml`. Keep it at or above 11.5.1. The release-workflow test fails on a range, a tag, or a
version below that.

## Why the leak scan runs inside `verify`

The scan reads the packed tarballs, which exist only after the build, so it sits in `verify`, after the pack. The hard
boundary in this pipeline is publishing power: `publish` runs no repository code and alone holds the OIDC token. The
scan is not that boundary. It catches honest mistakes (a private name or an internal document id left in a comment or
a sourcemap), and the needles are names, never credentials. Moving it to a job that installs nothing would not keep
dependency code away from the build output it reads, or from CI's copy of the needles, so it would buy nothing. If
that is ever revisited, change this section and the comments in `release.yml` together.

Where the scans run: not in the commit hook, and not on a push to a branch. CI runs the committed-files check on every
pull request and every push to `main` that changes more than `site/` or `assets/` (a fraction of a second, inside `test:release`), and `pnpm run check` runs it
locally. At release, `verify` scans the committed files again and then the package contents.

## A manual run

_Actions, Release, Run workflow_ starts the same jobs by hand, on the ref you pick, with one input, `dryRun`, which
defaults to `true`. `verify` runs without approval; `publish` waits for the same approval as a tag push.

- **A dry run** (the default) runs `verify` (the gate, the pack and the tarball leak scan), then `publish` checks the
  tarballs and ends with `npm publish <tarball> --provenance --access public --dry-run` for each, which uploads
  nothing and mints no attestation. npm refuses a dry run of a version already on the registry, so the step skips each
  such package and says so. It skips the registry probes and creates no GitHub Release. The `release` environment
  admits only version tags, so a dry run reaches `publish` on a tag; on a branch `verify` runs in full and the
  environment then refuses `publish`.
- **A dry run cannot come before the workflow is merged:** a dispatch runs the workflow file at its ref, and a tag
  carries the file it was made with. Nor can a dry run on a release's tag come before that release's own run, because
  pushing the tag starts the real run. So a change to `publish` is first exercised by the next release's real run.
- **`dryRun: false` publishes for real, and only from a version tag.** Dispatched on a branch, or on any ref that is
  not a version tag, it fails in the first step of `verify`, before the checkout, so nothing is installed, packed or
  published and no approval is asked for. No run started by hand creates a GitHub Release: after a real manual
  publish, create it yourself, as the [break-glass](#manual-or-break-glass-release) steps do.

## Why tokenless

There is **no `NPM_TOKEN`** anywhere: not in the repository, not in Actions secrets, not on a laptop. npm
authenticates the publish directly from this workflow's GitHub **OIDC identity** ("Trusted Publishing").

- **There is no secret to leak.** A long-lived publish token is the single highest-value credential a library
  repository holds. The safest version of it is one that does not exist.
- **It survives a compromised dependency.** A malicious install script in CI can read environment secrets. It cannot
  mint an OIDC token bound to this workflow and environment, and the job that can runs no dependency code.
- **It is what makes the npm hardening usable.** Each package is set to _require two-factor authentication and
  disallow tokens_, which rejects a token publish outright. Trusted Publishing is not a token, so it passes.

## One-time setup

Configured once, outside the repository; documented here so the pipeline can be rebuilt or audited.

**npm**, per package (the five names above):

- Account-level two-factor authentication, ideally a passkey or hardware key. Once tokens are gone, the account is
  the root of trust.
- Publishing access set to **"Require two-factor authentication and disallow tokens"**.
- A **Trusted Publisher** bound to repository `on-a-diet/onadiet`, workflow `release.yml`, environment `release`, with
  **"Allow npm publish"** ticked: npm's form always allows `npm stage publish`, and publishing directly is a separate
  checkbox, because this pipeline publishes directly. With it unticked the run publishes the packages it reaches first
  and then fails at that name. Leave "Allow npm dist-tag" off unless the workflow moves a dist-tag itself (for
  example `latest` following the newest prerelease before the first stable version). For each name:
  `npm trust github <package> --file release.yml --repo on-a-diet/onadiet --env release --allow-publish`, then
  `npm trust list <package>`, which needs a fresh two-factor approval and must show `publish, stage publish`.

**GitHub:**

- A **`release` environment** with the maintainer as a **required reviewer**, whose deployments are limited to the
  **`v*.*.*` tag pattern** by a custom deployment policy ("Selected branches and tags"), so a tag push can deploy and
  nothing else can. Create or update it with two API calls. `PUT` replaces the environment's settings, so it lists the
  reviewer; look the reviewer's numeric id up with `gh api users/<login> --jq .id`:

  ```text
  gh api -X PUT repos/on-a-diet/onadiet/environments/release --input - <<'EOF'
  {
    "prevent_self_review": false,
    "can_admins_bypass": false,
    "reviewers": [{ "type": "User", "id": <reviewer-user-id> }],
    "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true }
  }
  EOF
  gh api -X POST repos/on-a-diet/onadiet/environments/release/deployment-branch-policies -f name='v*.*.*' -f type=tag
  ```

  `custom_branch_policies` must be `true` (and `protected_branches` `false`; GitHub refuses two equal values) before a
  policy can be created, and a policy of `type=tag` matches tag names. Until this is done a version tag's `publish` is
  refused by GitHub (the environment admits only protected branches, or nothing a tag can match), and
  `node ./scripts/check-release.mjs --environment` reports it, which fails `verify` before `publish` is reached. If you
  leave "Prevent self-review" off, the maintainer who pushes the tag can approve it; turn it on when someone else
  reviews. Read the result back with
  `gh api repos/on-a-diet/onadiet/environments/release/deployment-branch-policies`, which must list one entry,
  `"name": "v*.*.*"`, `"type": "tag"`, and
  `gh api repos/on-a-diet/onadiet/environments/release --jq .can_admins_bypass`, which must be false. A manual run on a branch is refused by the environment: do not add a branch to
  the policy, and dry-run from a tag instead.

- `main` **branch-protected**: pull requests required, the CI checks required, force-pushes and deletions blocked,
  and administrators included.
- A **tag ruleset** on `v*`: creating, updating and deleting a release tag is limited to the repository Admin role, the ruleset's only
  bypass actor (bypass mode: always). Today only the maintainer holds Admin, and any admin can also edit the ruleset,
  so the admin list is the boundary: review it before each release. The maintainer's identity pushes the tag (by hand, or an agent with the maintainer's credentials), so
  no bypass is needed for a workflow.
- A **repository secret `LEAK_SCAN_EXTRA`** (required for a release): extra patterns the release must never ship
  (private names), one regular expression per line, the same content as a gitignored `.leak-needles` file in the main
  checkout. The tarball scan always runs with `--require-extra` and stops when no pattern is supplied.
- Account two-factor authentication.

## Bootstrapping a name

**Every package name has to be created by hand once, because a Trusted Publisher cannot be bound to a package that
does not exist yet.** This applies to **every package ever added to the family**.

> **Do this before tagging, not after.** The release pipeline authenticates by OIDC against a per-package Trusted
> Publisher, which a brand-new name does not have. The publish job walks the packages in dependency order and stops at
> the first failure, so tagging with an unbootstrapped name in the tree publishes the packages before it, immutably,
> and then dies there. `release.yml`'s registry probe refuses such a run before its publish step, once the run is
> approved and the gate has passed, but the refusal is a backstop for this procedure, not a replacement for it.

A manual publish carries **no provenance attestation**: provenance attests to a workflow identity, and a laptop has
none. So create the name at a throwaway prerelease and let the real version ship through the gated, attested pipeline.
Publishing the real version by hand would burn it: the registry probe then refuses the real tag, because that version
is already there.

**The sequence** (each step gates the next):

1. **Land the new package on `main`**, at the version of the rest of the family, with `"private"` absent, and add its
   name to `PUBLISHED_PACKAGES` in `release.yml` only after steps 2 and 3 (`pnpm check:release` refuses a publishable
   package that is not listed, so the order is: bootstrap, bind, then add the name).
2. **Create the name,** from an authenticated account that owns the npm scope. Use pnpm, because npm would ship
   `workspace:` ranges unrewritten: from the package folder, `pnpm publish --access public --tag rc` at a prerelease
   such as `0.1.0-rc.0`, restoring the manifest afterwards. A package's first version takes `latest` whatever `--tag`
   says, so the prerelease may briefly be what a plain `npm i <name>` serves; ship the real version promptly.
3. **Bind a Trusted Publisher** and set its publishing access, as in [One-time setup](#one-time-setup). Until this is
   done the tokenless pipeline cannot publish that name. Check it with `npm trust list <name>` before tagging.
4. **Ship the real release** by tag, the normal [TL;DR](#tldr-cutting-a-release).

## Manual or break-glass release

Only if the pipeline is down and a release genuinely cannot wait. It needs npm 11.5.1 or newer and your **interactive
npm two-factor authentication**: automation tokens are disallowed by design, so there is no unattended fallback.

Run it on the `main` commit the version bump made; the [TL;DR](#tldr-cutting-a-release)'s steps 1 to 4 still apply.
This path runs only what you type, so it types the checks the workflow runs around the publish.

```text
pnpm install --frozen-lockfile
pnpm run lint && pnpm run typecheck && pnpm run test && pnpm run test:release
node ./scripts/audit-release.mjs --level=high
node ./scripts/check-release.mjs --tag v<version>
pnpm run build && pnpm run smoke
mkdir -p release-tarballs
for d in $(node ./scripts/check-release.mjs --print-publishable-dirs); do (cd "$d" && pnpm pack --pack-destination "$OLDPWD/release-tarballs"); done
node ./scripts/verify-tarballs.mjs --require-extra --from release-tarballs
npm view <package>@<version> version
npm publish release-tarballs/<tarball>.tgz --access public
git tag v<version> <sha> && git push origin v<version>
node ./scripts/changelog-section.mjs v<version> > notes.md
gh release create v<version> --title v<version> --notes-file notes.md --verify-tag
```

Set `LEAK_SCAN_EXTRA` to the needle list for the scan. Run the `npm view` line for every package: each must fail with a
404 at that version (it is the probe the workflow makes). Run the `npm publish` line for every tarball, in dependency
order, the core first. Pushing the tag starts `release.yml`, which waits for approval: reject that deployment, since
every package is on the registry by then and the run's probe would refuse it anyway.

This path publishes **without provenance** (there is no workflow identity to attest to), so prefer the automated flow.

## Troubleshooting

| Symptom                                                                            | Cause                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `verify` fails: `tag vX.Y.Z does not match <pkg> version …`                        | A manifest and the tag disagree. Fix the manifests through a pull request, delete the tag (`git push origin --delete vX.Y.Z && git tag -d vX.Y.Z`), and tag the merge commit.                                                                                                                                                                               |
| `verify` fails: `changeset note(s) are still pending`                              | The tagged commit still carries a note, so it is not the commit the version bump made. Tag the release pull request's merge commit.                                                                                                                                                                                                                         |
| `verify` fails: `CHANGELOG.md cannot supply the release notes`                     | No `## [<version>]` section, or an empty one, or one over the size cap. Cut `[Unreleased]` into the version in a pull request, delete the tag, and tag again.                                                                                                                                                                                               |
| `verify` fails: `the tagged commit … is not on main`                               | The tag points at a commit that is not in `main`'s history. Tag the squash-merge commit on `main`.                                                                                                                                                                                                                                                          |
| `verify` fails at the environment check                                            | The `release` environment is missing, has no reviewer, or does not admit the `v*.*.*` tag: run the commands in [One-time setup](#one-time-setup). Nothing was published.                                                                                                                                                                                    |
| `verify` fails: `no private needles supplied … --require-extra`                    | The `LEAK_SCAN_EXTRA` repository secret is missing or empty.                                                                                                                                                                                                                                                                                                |
| `verify` fails: `<package> tarball contains <kind>`                                | A packed file holds a credential, a home path, a private pointer or a private needle. Fix the source, delete the tag, merge the fix and tag again.                                                                                                                                                                                                          |
| `publish` is refused by GitHub before it starts                                    | The environment's deployment policy does not admit the tag (the one-time environment setting in [One-time setup](#one-time-setup) was not made), or the reviewer is missing.                                                                                                                                                                                |
| The run never pauses for approval                                                  | The `release` environment has no required reviewer: the gate is the reviewer, not the environment. `verify` refuses this before `publish` starts; if it ran anyway, the environment was changed after `verify`.                                                                                                                                             |
| `publish` fails at the download, or at the checksum or tarball-set check           | The artifact expired before the approval (it is kept 7 days), or it does not hold exactly the declared packages and their `SHA256SUMS`. Nothing was published: use "Re-run all jobs", which re-verifies, packs again and replaces the artifact.                                                                                                             |
| `<pkg> does not exist on the registry` during a release                            | A package was added without bootstrapping its name. See [Bootstrapping a name](#bootstrapping-a-name). The guard fired before anything was published.                                                                                                                                                                                                       |
| `<pkg>@<version> is already on the registry` during a release                      | That version was published before, most likely by hand. Bump the version.                                                                                                                                                                                                                                                                                   |
| Publish rejected: token not permitted                                              | Something re-introduced token auth. The packages disallow tokens; the workflow must authenticate by OIDC.                                                                                                                                                                                                                                                   |
| `npm error unable to authenticate`, or a package fails to publish after others did | The Trusted Publisher binding is missing, its repository, workflow or environment do not match exactly, or "Allow npm publish" is unticked. Check `npm trust list <name>`, then follow the partial-publish row below.                                                                                                                                       |
| Provenance missing on a published package                                          | `id-token: write` was dropped from the `publish` job, or the job ran on a self-hosted runner. `github-release` fails on it, so no Release is created for such a version.                                                                                                                                                                                    |
| A publish failed PART-WAY through the family                                       | Some packages are on the registry at this version, immutably, and the rest are not. **Do not re-run the workflow**: the registry probe refuses, correctly, and a re-run publishes nothing more. Recovery is a **patch release of the whole family**: fix what failed (the log names the package), then a patch changeset and the TL;DR at the next version. |
| `github-release` fails at `verify-published`                                       | The registry has not caught up (the script waits up to 12 minutes in all, polling every 5 s; npm says a new version may take a few minutes to become available), or a package is missing or unattested. Use "Re-run failed jobs", which skips the green `verify` and `publish`. A full re-run stops at the already-on-the-registry guard, by design.        |
| `gh release create` failed after a successful publish                              | Use "Re-run failed jobs". If the Release must be made by hand: `node ./scripts/changelog-section.mjs v<version> > notes.md`, then `gh release create v<version> --title v<version> --notes-file notes.md --verify-tag`.                                                                                                                                     |
| A publish logs `PUT 200` but `npm view` returns 404 for minutes                    | npm acknowledges on the write path and serves reads from a replica that lags. The publish succeeded; confirm with `npm access get status <pkg>`.                                                                                                                                                                                                            |
| `npm i <package>` cannot resolve another package of the family at `X.Y.Z`          | The family is mid-publish or a package was published alone. The packages are published together and pin each other; wait for the run to finish.                                                                                                                                                                                                             |
