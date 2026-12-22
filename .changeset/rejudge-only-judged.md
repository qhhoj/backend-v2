---
'qhhoj-backend': patch
---

Submissions:

- A rejudge or a score override takes only judged submissions. One that still waits gets 409.
- A bulk rejudge is logged before it starts and keeps to the submissions that it counted.
- A rejection records who rejected the submission.
- A similarity run whose job is gone shows as abandoned.
- The new index `{problem, contest, user}` makes the count of the submission list faster when contests are hidden.
