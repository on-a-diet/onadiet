---
'onadiet': patch
'@onadiet/image': patch
---

User-facing messages no longer name a release. The refusal to overwrite the original now says why (onadiet never writes over its input, so pick another `--out`), and the image adapter's animated-image and `cleanse` messages drop "in v0.2", which read as a version the user did not have.
