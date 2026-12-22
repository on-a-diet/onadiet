---
'@onadiet/core': patch
---

`--include` and `--exclude` patterns are matched without backtracking, so a pattern with many `*` takes time in proportion to the name and the pattern instead of slowing a folder run down on long names. A `**` now also matches a line break inside a file name.
