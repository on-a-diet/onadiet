---
'@onadiet/svg': patch
'@onadiet/image': patch
---

Adapters now report an invalid request as a typed failure, the same way in every format. `svgAdapter.slim` returns an `UNKNOWN_PLAN` failure for a plan it does not know, instead of throwing, and an `INVALID_SIZE` failure for a byte target that is not a positive number (it used to report `TARGET_INFEASIBLE`). `imageAdapter.slim` returns `INVALID_SIZE` for an out-of-range `floor` or a non-positive byte target, where it used to report "No candidate output format could encode this image." The CLI validates plans and sizes before calling an adapter, so only direct library callers see the change.
