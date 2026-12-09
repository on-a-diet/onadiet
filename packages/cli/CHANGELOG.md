# onadiet

## 0.2.0

### Minor Changes

- c0561fb: Folder runs now exit 2 when a file could not be read, staged or written. The report still lists every file, now with a `failed` count (`totals.failed` in `--json`). Scripts that relied on exit 0 after a per-file I/O failure will now see 2; refusals, kept files, size-cap skips and name collisions still exit 0.

### Patch Changes

- 8abed1b: User-facing messages no longer name a release. The refusal to overwrite the original now says why (onadiet never writes over its input, so pick another `--out`), and the image adapter's animated-image and `cleanse` messages drop "in v0.2", which read as a version the user did not have.
- a67d1f7: PDF: slim JPEG images whose filter is written as a one-element array, `/Filter [ /DCTDecode ]`. Many PDF producers, bank statements and generated reports among them, use that form, and those images were being skipped, so such files came back "kept original" with nothing slimmed. Images that carry real decode parameters are still left untouched. A kept-original receipt now says why: there are no images it can safely re-encode, or it couldn't make the existing images smaller within the plan's settings.
- 61c69d5: `diet plan --json` now reports `"action": "plan"` on every outcome. A dry run that kept the original or could not proceed used to say `"action": "slim"`, as if a write had been attempted.
- 5c8e676: `--to-total` now applies the gentlest plan that fits, as documented. The sweep walked the plans in their listed order, which puts `balanced` before the stricter `lowcarb`, so when `lowcarb` already fit the budget it applied `balanced` and gave up quality for nothing. The sweep now runs cleanse, lowcarb, balanced, keto, crash, ordered by each plan's quality floor.

## 0.1.1

### Patch Changes

- docs: package READMEs now reflect the public npm release (`0.1.0` shipped) — install with `npm i -g onadiet`
  (or `npm i @onadiet/…`), with the honest `0.x`/early framing kept. No code changes; this patch exists to
  refresh the npm package pages, which were published from the pre-release READMEs.

## 0.1.0

### Minor Changes

- e54da0a: Bounded memory & fail-fast (v0.4). Folder mode is now memory-safe on arbitrarily large trees: slimmed
  outputs are streamed to temp files on disk as they're produced (the sorted-first winner is renamed into place
  at commit) instead of held in memory, so peak stays ~`--concurrency` regardless of tree size. A new
  `--max-input <size>` flag (folder `maxInputBytes`) skips-with-reason (folder) / fails fast (single file) any
  file larger than the cap, checked by **stat before the file is ever read** — no OOM on a hostile huge file.
  Single-file `check` is now **stat-only** (it no longer reads the whole file just to measure its size), so it's
  memory-safe on any size. The pure-core compiled-glob memo is now bounded (FIFO cap) so it can't grow
  unboundedly on a long-lived server.
- e54da0a: Cancellation / deadlines (v0.4). `SlimRequest.signal` now accepts an `AbortSignal`: it's checked between
  the expensive per-image encode+SSIM evaluations (and in the PDF apply loop), so a slow or oversized slim can
  be abandoned mid-flight without leaking further work — the slim returns an honest `ABORTED` outcome and never
  leaves a partial write. Essential when the engine runs on a request path. Pass the caller's own signal, or
  `AbortSignal.timeout(ms)` for a deadline. New `throwIfAborted` helper and `ABORTED` error code in
  `@onadiet/core`. The CLI gains `--timeout <ms>`: a single file writes nothing on abort, a folder run stops
  early and marks the unprocessed files `aborted` in the manifest (and `--to-total` refuses rather than report
  a budget verdict on a truncated sweep); either way an aborted run exits `2`.
- e54da0a: Fixed-quality fast path (v0.4). A new opt-in `--fast` / `SlimRequest.fast` encodes each image ONCE at the
  plan's nominal (gentlest) quality and verifies the floor, skipping the SSIM ladder search — the single
  biggest per-call latency win for latency-sensitive callers (a server slimming one file per request), trading
  the deeper savings of the full search. Honesty holds: it still measures its output and keeps the never-bigger
  and quality-floor guarantees (if the nominal encode can't beat the original, the original is kept). Mutually
  exclusive with a byte target (`--to`/`--to-each`/`--to-total`), which is a usage error. The **default**
  no-target slim is unchanged — it keeps the full ladder search, which is what delivers the meaningful shrink.

### Patch Changes

- e54da0a: Concurrent per-format search (v0.4 perf). Under `--format auto` (and the `keto`/`crash` plans, which force the
  format switch) the image engine searches each candidate format — WebP, AVIF, JPEG/PNG — for its own
  floor-holding minimum. Those searches are independent (each format's lever has its own encode cache; the
  one-time source decode they share is read-only), so they now run **concurrently** instead of serially: AVIF's
  slow search overlaps WebP/JPEG's rather than stacking on top. Measured **~1.6× faster** back-to-back on the
  corpus photo (`keto` 9.0 s → 5.8 s, `--format auto` 13.3 s → 8.5 s), with **byte-for-byte identical** output
  (the golden corpus pins the winners). No API or behavior change — just less waiting on the hot path. Keep-format
  plans
  (`balanced`/`lowcarb`) search a single format and are byte- and memory-identical to before. Tradeoff: peak
  memory rises with the number of formats searched at once (bounded by the format count, multi-format plans
  only).
