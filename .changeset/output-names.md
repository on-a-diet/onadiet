---
'onadiet': minor
---

Default output names carry the plan (`report-balanced-diet.pdf`, `photos-keto-diet/`). New `-o, --output <file>` and `--if-exists replace|rename|stop`; an existing default output is asked about at a terminal and otherwise stops with exit 4 (`OUTPUT_EXISTS` in `--json`) instead of being replaced silently. `plan` shows the name it would write.
