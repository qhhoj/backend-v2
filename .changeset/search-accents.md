---
'qhhoj-backend': patch
---

Every list search ignores Vietnamese accents, so `cay khung` finds `Cây khung`. A null character in a search finds nothing instead of failing.
