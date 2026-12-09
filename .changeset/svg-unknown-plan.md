---
'@onadiet/svg': patch
---

`svgAdapter.slim` now returns an `UNKNOWN_PLAN` failure for a plan it does not know, instead of throwing, like the PDF and image adapters. The CLI already rejected unknown plans before calling it, so only direct library callers see the change.
