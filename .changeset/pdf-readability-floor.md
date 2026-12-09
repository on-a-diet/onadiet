---
'@onadiet/pdf': minor
'@onadiet/core': minor
'onadiet': minor
---

PDF: slimming no longer downscales a page image below a minimum effective resolution, so fine print stays legible. The minimum is per plan (`lowcarb` 200 ppi, `balanced` 150, `keto` 120; `cleanse` and `crash` have none), measured at the size each image is drawn on the page, and it applies on top of the SSIM floor, which is unchanged. An image already below the minimum is still re-encoded, just never downscaled further. The receipt and `--json` report `readability` (the plan's minimum, the lowest image after slimming, and how many placements were assumed to fill the page because the page content could not be read). A target that only the readability floor blocks now says so. `--force` (a floorless request, `floor: 0`) lifts the readability floor too, as `crash` does; any other `floor` override leaves it in place. Savings on slide decks whose images are already near these resolutions are smaller than before. `@onadiet/core` adds `readabilityFloor`, `ImageLever.ppi` and `SlimConstraints.minPpi`; standalone images and SVG are unchanged.
