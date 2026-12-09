---
'onadiet': minor
'@onadiet/core': minor
---

Folder runs now exit 2 when a file could not be read, staged or written. The report still lists every file, now with a `failed` count (`totals.failed` in `--json`). Scripts that relied on exit 0 after a per-file I/O failure will now see 2; refusals, kept files, size-cap skips and name collisions still exit 0.
