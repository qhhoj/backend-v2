---
'qhhoj-backend': patch
---

Comments, tickets, shares and organizations:

- A deleted comment keeps its text in its history.
- Ticket notes that changed meanwhile get 409 instead of being overwritten.
- The organization admin role follows who administers an organization.
- A share link that staff took down stays for review, and an edit checks whether the user is muted.
- A comment or share report accepts null as no note.
- The activity list filters by every user whose name matches.
