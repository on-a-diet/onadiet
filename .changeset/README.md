# Changesets

Changesets is the version bumper for the packages and nothing else. Each pull request that changes what a package
ships adds a small note here that carries the **bump type**; `pnpm version:packages` later consumes every note, bumps
all the manifests together and deletes the notes. This folder holds the configuration (`config.json`) and the notes
waiting for the next release.

```text
  your pull request ─► .changeset/<name>.md   (the bump type)
                     + an entry under [Unreleased] in CHANGELOG.md   (the words users read)
        │
        ▼ merged to main
  release branch: pnpm version:packages ─► every version moves together, the notes are deleted
                  CHANGELOG [Unreleased] is cut into ## [<version>] ─► pull request ─► merged
        │
        ▼ the maintainer tags the merge commit v<version>; the release workflow publishes (RELEASING.md)
```

## Adding a changeset

A pull request needs a note when it changes what a package ships: its source, its `README.md`, its licence, or the
dependencies, `exports`, `files`, `bin`, `engines` or any other published field of its `package.json`. It needs none
for tests, docs, the root configuration, CI, the repository's own scripts, or a `package.json` edit that only touches
`version` or `devDependencies`. A change to the `scripts` of a published `package.json` needs a note: its lifecycle
scripts ship to users.

1. Run `pnpm changeset`.
2. Choose the bump: `patch` for a fix, `minor` for a feature, `major` for a breaking change (below 1.0, a breaking
   change takes `minor`). The packages are one fixed group, so any package you pick bumps all of them to the same
   version.
3. Write one sentence in the note, for the reviewer. The note's text goes into no document (see below).
4. Commit the new `.changeset/<random-name>.md` file with your change, and add the changelog entry.

`pnpm changeset status` shows what the notes would release.

## The changelog entry

**A note's text goes into no document.** The project keeps one curated root `CHANGELOG.md` in Keep a Changelog form,
and the GitHub Release for a version quotes that version's section (`./scripts/changelog-section.mjs`), so the notes and
the changelog cannot drift. Write the user-facing entry under `## [Unreleased]` in the same change, in the words a user
of the library would use. Changesets generates no changelog and no per-package `CHANGELOG.md`: leaving
`"changelog": false` in place is what keeps one source of truth.

## Configuration

`config.json` sets, and why:

| Setting           | Value                                | Why                                                                                                                                                                          |
| ----------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fixed`           | every published package, one group   | one version number for every package                                                                                                                                         |
| `access`          | `public`                             | `changeset publish` is not used (`release.yml` publishes with `npm publish <file> --access public`); it stays so a future `changeset publish` cannot default to `restricted` |
| `privatePackages` | `{ "version": false, "tag": false }` | a private workspace root is never versioned or tagged                                                                                                                        |
| `changelog`       | `false`                              | one curated root `CHANGELOG.md`; no generated changelog                                                                                                                      |
| `commit`          | `false`                              | Changesets never commits for you                                                                                                                                             |

Nothing in this folder publishes, tags or opens a pull request. `changeset publish` is not used: a pushed version tag
starts the release workflow, which publishes the packed tarballs.
