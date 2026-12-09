---
'@onadiet/pdf': patch
'onadiet': patch
---

Saving a slimmed PDF no longer walks its page tree, and the signature check visits each form field once, so a page or field tree that repeats a child cannot stall or crash a slim.
