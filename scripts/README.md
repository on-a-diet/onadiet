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
`pnpm run build`. That job runs on every push to `main` and every pull request (except changes confined to
`site/` or `assets/`), on both Node 22 and Node 24.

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

Scripts that support publishing are listed here. Add one subsection per script, each with what it does, how to
run it, and what a failure looks like.

_None yet._
