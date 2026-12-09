---
'onadiet': patch
---

`diet plan --json` now reports `"action": "plan"` on every outcome. A dry run that kept the original or could not proceed used to say `"action": "slim"`, as if a write had been attempted.
