---
'qhhoj-backend': patch
---

Update sanitize-html to 2.19.0, htmlparser2 to 12 and launder to 1.7.3; Node 22.12 or later is needed. Newly rendered HTML closes a nested link or heading, reads `<image>` as a browser does, escapes markup inside an `iframe`, and can show what follows a `>` inside `<![CDATA[`.
