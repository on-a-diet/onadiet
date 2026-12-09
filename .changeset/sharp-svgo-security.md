---
'onadiet': minor
'@onadiet/core': minor
'@onadiet/image': minor
'@onadiet/pdf': minor
'@onadiet/svg': minor
---

Move to sharp 0.35 and svgo 4.1, which fix five high-severity and one moderate advisory in the image, PDF and SVG paths. sharp 0.35 changes how lossy AVIF is tuned, so the smallest `keto` output for the sample photo is now AVIF instead of WebP (smaller, at a slightly lower SSIM), and one flat-graphic result under `balanced --format auto` is WebP instead of AVIF.
