---
'@onadiet/pdf': minor
---

PDFs whose page JPEGs are tagged with an embedded ICC profile (RGB or gray, as most scanned reports are) are now slimmed instead of being kept unchanged; the image keeps its colour space and profile exactly as it was. Slimming also now compares and re-encodes a JPEG's stored sample values without converting them through a colour profile embedded in the JPEG itself, which PDF viewers ignore.
