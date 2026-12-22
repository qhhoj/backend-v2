---
'qhhoj-backend': patch
---

Contests:

- A contest edit queues its rescore before the save, so saving again repairs a failure. A deletion is one transaction.
- An edit gets 409 when the window or the visibility of the contest changed meanwhile.
- A disqualification queues its rescore before it answers.
- A board that a purge overtook is never cached.
- A replay build that failed waits one hour before the next try.
- The format ioi16 names no first solve, because its cells have no times.
