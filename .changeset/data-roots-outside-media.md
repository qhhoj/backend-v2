---
'qhhoj-backend': patch
---

The api and the worker refuse to start when `PROBLEM_DATA_ROOT` or `PDF_CACHE_ROOT` lies inside `MEDIA_ROOT`, because nginx serves everything in `MEDIA_ROOT`.
