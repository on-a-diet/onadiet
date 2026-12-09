---
'onadiet': patch
---

`--to-total` now applies the gentlest plan that fits, as documented. The sweep walked the plans in their listed order, which puts `balanced` before the stricter `lowcarb`, so when `lowcarb` already fit the budget it applied `balanced` and gave up quality for nothing. The sweep now runs cleanse, lowcarb, balanced, keto, crash, ordered by each plan's quality floor.
