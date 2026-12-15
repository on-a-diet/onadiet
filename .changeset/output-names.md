---
'onadiet': minor
---

Default output names carry the plan (`report-balanced-diet.pdf`, `photos-keto-diet/`). New `-o, --output <file>`, which replaces its file. An existing default output, or a same-named file in an `--out` folder, is asked about at a terminal and otherwise stops with exit 4 (`OUTPUT_EXISTS` in `--json`) instead of being replaced silently; a `CI` environment variable also means no question. `plan` shows the name it would write and refuses what a real run refuses. A folder output that contains the input is refused.
