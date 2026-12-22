---
'qhhoj-backend': patch
---

Bridge:

- Submissions wait in the queue while the external judge is down, until its `maxWaitMinutes` has passed.
- A failed database write of a judge's message is tried again. A failed source fetch gets an answer.
- The waiting queue is rebuilt from the database on every tick, and one failed resync step no longer stops the others.
- A disable reaches a judge that is still in its handshake.
