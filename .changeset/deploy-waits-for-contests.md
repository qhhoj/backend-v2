---
'qhhoj-backend': patch
---

Deploy:

- The deploy looks for a running contest again just before the restart.
- The worker gets two minutes to finish its jobs when it stops.
- nginx no longer caches the answer for a missing asset.
