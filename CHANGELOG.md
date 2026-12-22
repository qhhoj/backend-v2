# qhhoj-backend

## 2.43.6

### Patch Changes

- c535caf: Accounts and staff actions:

  - Every former username keeps finding its user after quick renames.
  - Only an unban lifts a ban.
  - A refused social signup can be tried again.
  - The audit log records an impersonation. A staff change to an account is logged before its sessions are cleaned up.

- c535caf: Bridge:

  - Submissions wait in the queue while the external judge is down, until its `maxWaitMinutes` has passed.
  - A failed database write of a judge's message is tried again. A failed source fetch gets an answer.
  - The waiting queue is rebuilt from the database on every tick, and one failed resync step no longer stops the others.
  - A disable reaches a judge that is still in its handshake.

- c535caf: A submission can no longer run on two judges at once when one judge reconnects while another one takes the submission.
- c535caf: Comments, tickets, shares and organizations:

  - A deleted comment keeps its text in its history.
  - Ticket notes that changed meanwhile get 409 instead of being overwritten.
  - The organization admin role follows who administers an organization.
  - A share link that staff took down stays for review, and an edit checks whether the user is muted.
  - A comment or share report accepts null as no note.
  - The activity list filters by every user whose name matches.

- c535caf: Migration `2026-12-22-contest-tag-catalogue`: every tag that a contest carries gets a row in the tag catalogue, so the tag filter lists it. A tag that was deleted but is still on a contest comes back.
- c535caf: Contests:

  - A contest edit queues its rescore before the save, so saving again repairs a failure. A deletion is one transaction.
  - An edit gets 409 when the window or the visibility of the contest changed meanwhile.
  - A disqualification queues its rescore before it answers.
  - A board that a purge overtook is never cached.
  - A replay build that failed waits one hour before the next try.
  - The format ioi16 names no first solve, because its cells have no times.

- c535caf: The api and the worker refuse to start when `PROBLEM_DATA_ROOT` or `PDF_CACHE_ROOT` lies inside `MEDIA_ROOT`, because nginx serves everything in `MEDIA_ROOT`.
- c535caf: Deploy:

  - The deploy looks for a running contest again just before the restart.
  - The worker gets two minutes to finish its jobs when it stops.
  - nginx no longer caches the answer for a missing asset.

- ad541cd: fix(problems): PUT external-judge refuses an active link with 409 external_judge_not_configured while no external judge is configured
- 06270b6: Share the paged-read helper (findPage) and the guarded JSON parse (jsonObjectOf); drop unused exports.
- 72472e2: Refactor: one `@IntQuery(min, max)` decorator replaces the stacked integer query-parameter decorators in the query DTOs.
- c535caf: Package updates: Markdown, the web server, the database client, mail and the similarity engine.
- c535caf: Problem statements and data:

  - A `$$` formula over several lines renders as one formula. Block rules no longer split it.
  - A statement save applies to the text that it rendered. A failed save never loses a statement or material file, and the slower of two parallel uploads gets 409.
  - The title search finds titles that were stored with separate accent marks.
  - `POST /problems/{code}/data/files/generator` is gone. It always refused the file.
  - Checker arguments that the judge file cannot hold are refused on save.
  - A chunked upload survives a rename of the problem. After a writer is killed, the data can be saved again within 60 seconds instead of 15 minutes.

- c535caf: Submissions:

  - A rejudge or a score override takes only judged submissions. One that still waits gets 409.
  - A bulk rejudge is logged before it starts and keeps to the submissions that it counted.
  - A rejection records who rejected the submission.
  - A similarity run whose job is gone shows as abandoned.
  - The new index `{problem, contest, user}` makes the count of the submission list faster when contests are hidden.

- c535caf: Every list search ignores Vietnamese accents, so `cay khung` finds `Cây khung`. A null character in a search finds nothing instead of failing.
- fb08ecd: fix(similarity): the engine child watches the worker channel from its first line, so it exits when the worker dies before the config line arrives
- c535caf: Worker:

  - A file that changes while a package is built fails only that build.
  - Inline code that holds a dollar sign no longer fails a Polygon import.
  - An import whose worker stopped after the commit is finished by the next delivery.
  - A rescore never overwrites the points of a newer verdict.
  - One contest that fails no longer stops the sweep of the others.
  - The browser for PDF statements stays open until the running renders finish.

## 2.43.5

### Patch Changes

- 9d7cdb7: Bridge: the dispatcher's waiting queue (ordered list plus id index) moves to `DispatchQueue`; no behaviour change.
- c209e74: `GET /organizations/:slug/usage` returns `costs { problem, contest, dataPer10MiB }`, the credit prices from the `quota.cost.*` settings.

  Submissions: a problem's editors who may read a submission's source see every test case result of it, whatever `testcaseResultVisibility` is.

## 2.43.4

### Patch Changes

- bd4eac9: Shared account rules (e-mail and username checks, e-mail lock, site look) move to `modules/accounts/`; auth no longer imports users.
- 717a5ba: `CatalogApiModule` owns the cached catalog queriers; the judges, home and users modules import it and `SharedApiModule` instead of the problems module.
- 1997ae9: Disqualification moves from `ContestParticipationService` to `ContestDisqualificationService`.
- 50c407d: The judges module's submission queries (runs in flight, pins on rename) move to `JudgeRunsRepository`; `WAITING_STATUSES` names the queued and pending set.
- e2bb7cd: The submit check and the bridge pick a mirror's judged data through one helper, `judgedProblemIdOf`.
- 77b55f4: Shared API helpers (change history, user summary, DTO transforms and timestamps, multipart) move out of the problems module into `modules/shared`.
- c3a6f98: Submission list filters move from `SubmissionsService` to `SubmissionFiltersService`.
- 5b0bbe9: A problem whose data was never saved (an `init.yml` without a data-version stamp) refuses submissions with `problem_has_no_tests` instead of judging them into internal errors.

## 2.43.3

### Patch Changes

- 674e865: check-host: no random failures from `grep -q` under pipefail.
- 0697a92: One name for each contest role check; the staff panel's two-factor flag uses the login rule.
- 89d1f41: The bridge no longer fills the unused Assign metadata, saving one or two database reads per judging.
- be2315f: Remove the one-off data migrations production has recorded and the reads that still accepted the rows they backfilled.
- 39c67b2: The staff ban and the contest-cheating ban share one implementation.
- ea208ab: Deleting a synced contest removes everything the contest editor's delete removes.
- b69ec4d: Join, request approval and signup into an organization share one slot check. An approval now waits briefly for a held member lock instead of refusing at once.
- af1c968: Links in mails, Discord messages, feeds and notifications use the site's plural paths (`/problems/`, `/contests/`, `/blog/`, `/tickets/`, `/users/`).
- b311578: The `judge` bridge command no longer carries an always-empty banned-judge list; the problems and contributions modules no longer import each other.
- cafe1d8: The audit log can filter by tickets and site settings changes (`ticket`, `miscConfig`); revision kinds come from one typed list.

## 2.43.2

### Patch Changes

- 4c868c7: Add a Content-Security-Policy report endpoint (`POST /api/internal/csp-report`) and point the site's report-only policy at it.
- 89555e1: Security update (GHSA-339x-xfw8-834q)
- 89555e1: Security update (GHSA-3hx2-vpwm-g4p3)
- 2a8a019: Security update (GHSA-hvc9-h6jm-2qrf)
- 8443a2c: Security update (GHSA-qx9v-48j6-q8rh)
- b347b3d: Security update (GHSA-wfrh-6pph-p53m)
- cad700d: Refuse a submission to a judge-graded problem with no `init.yml` (409 `problem_has_no_tests`); the problem data response gains `isMissingTests`

## 2.43.1

### Patch Changes

- e12e1e2: Manual worker steps `rehost-hackmd-images` and `rerender-content`: dry run by default, `--apply --backup <file>` to write.

## 2.43.0

### Minor Changes

- 57f7fce: New optional env `EXTRA_ORIGINS`: exact https origins besides `SITE_URL`'s that may send cookie requests and WebAuthn assertions, so a staging frontend (staging.qhhoj.com) can use the production api. Empty by default. `qhhoj-deploy` gains `frontend-staging`, and nginx a staging site that is never indexed. The session cookie becomes `__Host-qhhoj_session` (with `COOKIE_SECURE`); an existing `qhhoj_session` is accepted only for a session from before this release and reissued, so nobody is logged out; the old name keeps working for 60 s after that first reissue (the page's parallel requests), then is refused; a session issued as `__Host-` refuses the old name at once. Logout also expires the old name on the site's domain. `EXTRA_ORIGINS` refuses an origin with a port. `qhhoj-deploy-serve --staging-only` restricts the staging deploy key to `frontend-staging` through its own allow-list, with a 256 MiB limit per uploaded file and its own deploy lock; a frontend tarball that unpacks to more than 512 MiB is refused. A backend rollback past this release logs out users whose cookie was already reissued as `__Host-`.

## 2.42.1

### Patch Changes

- a510f73: The home page counts only public problems, so it no longer reveals how many private problems exist.
- 6da728b: Pasted C++ such as `#include<bits/stdc++.h>` is no longer shown as a heading in comments and blog posts.

## 2.42.0

### Minor Changes

- 96551fb: The staff contest list rows carry `editor.frozenLastMinutes`.

## 2.41.0

### Minor Changes

- dd462ce: Problem list: editors get `setup` (`hasStatement`, `hasTests`, `hasPoints`) on each problem they may edit, and `status=unfinished` lists the editable problems that lack a statement or scored tests.

### Patch Changes

- 2cf9c48: The share-link 403 `hidden` now also carries a stable issue code (`problem_hidden` or `source_hidden`) naming the rule; code and message are unchanged.

## 2.40.0

### Minor Changes

- 20ecd78: `GET /contests/current` now returns `standing`: the caller's own rank, score and penalty on the board a non-editor sees (frozen values during a freeze), read from the cached ranking.

## 2.39.0

### Minor Changes

- 9c9c347: Appearance for palette A: `appearance` takes `contrast` and the five accents (ultramarine, teal, plum, terracotta, graphite); Clay/Glass theme ids and the old accents are answered as their successors.

## 2.38.5

### Patch Changes

- 8f48c23: A personal look may carry an optional page `background` (one of nine styles; absent means the default), accepted by `PATCH /profile` and returned in `appearance`.

## 2.38.4

### Patch Changes

- d2438d8: Activating an account reports `passwordVoided` even when the password-reset mail fails, so clients can tell the signup password no longer works.

## 2.38.3

### Patch Changes

- 236203e: Security update (GHSA-43j5-pfv2-4mfq).

## 2.38.2

### Patch Changes

- cd45585: Security update (GHSA-6cg3-4q79-8hq3).

## 2.38.1

### Patch Changes

- 9f5dc46: Security update (GHSA-hr2c-g5mj-w95j).

## 2.38.0

### Minor Changes

- 036e6bc: Share links at `/c/<code>`: frozen copies of a submission (owner only, contest-guarded on every read) and pastes, with edit, delete, staff takedown and restore, reports, and `viewer.canShare` on the submission detail.

### Patch Changes

- 736cbe6: Security update (GHSA-mh3m-3rhj-pqff).
- c495a47: Security update (GHSA-898m-vjq8-2jf8).
- 8b6ebc9: Security update (GHSA-662g-9vq2-39jx).

## 2.37.10

### Patch Changes

- f72d7b7: Submissions: the contest window is checked against the instant the row is dated with, so a submission accepted as in-contest is always dated inside the window, however long the request then takes.
- f72d7b7: Problem data: a PUT or upload whose points are all on plain pretest cases is refused with a 400 before anything is written, since a full run grades those at 0 and could never score. The stored data and init.yml stay as they were. Pretest batches keep counting.
- f72d7b7: Bridge: a Final GRADED is stored only when the run's cases are exactly the positions 1..n its Started announced. A short or holed run stores no verdict and is requeued like a Final that could not be stored (IE once the allowance is spent), with an error logged.

## 2.37.9

### Patch Changes

- caee3f4: Test seams become process tuning: each process declares its fixed limits, hash cost, change-stream switch and outbound clients once (`TUNING`), and no production code reads a test-only environment variable. Shutdown drains BullMQ workers before Redis and Mongo close, by phase rather than module order. `SCHEMAS` derives from the schema export list. No environment variable changes.

## 2.37.8

### Patch Changes

- 9ba5d38: Bridge: a judge resuming its runs after a bridge restart holds them while their rows are read, so a resync tick can no longer requeue a run to another judge while its judge is told to continue it (#360).

## 2.37.7

### Patch Changes

- f53f68d: Bridge: a judge that connects while a resync tick reads the judge rows is no longer disconnected as revoked; the tick reconciles only the sessions whose rows it read (#367).
- be22c61: Every api answer without its own `Cache-Control` gets `private, no-store`, whatever the path. The Polygon and external judge connection tests are limited to 10 per user per minute. A password login that overlaps a sign out everywhere, password change or reset, staff set-password or ban no longer leaves a session behind (401 instead).
- 348d836: Problem test data: an upload or data change whose problem was renamed meanwhile is refused (409 `conflict`, issue `problem_renamed`) instead of leaving an empty directory at the old code, and an empty leftover directory no longer blocks reusing a code. A chunked complete or cancel reads the stored archive only once every chunk is received and the upload budget allows it. A problem package is never built from data that is being written (the build waits briefly) or whose last save did not finish (409, "save the test data again"); such refusals give the package request back.

## 2.37.6

### Patch Changes

- 0d0f616: Each process reads only the env variables it uses: the bridge no longer needs `SITE_URL`, `TOKEN_SECRET`, `SESSION_SECRET`, `PROBLEM_DATA_ROOT` or `PDF_CACHE_ROOT`, and the worker no longer needs `TOKEN_SECRET`. No variable was added, removed or renamed. `LISTEN_HOST` unset now means loopback whatever `NODE_ENV` is (production already listened on loopback).

## 2.37.5

### Patch Changes

- 2302a27: A job whose worker was killed twice mid-run is queued again while it has attempts left, instead of staying failed (effects, rescore, rating, points and final-judge queues only); queues start consuming without waiting for another queue's index build; a points recompute flag set after its 1 s bound is cleared when its add fails.

## 2.37.4

### Patch Changes

- 1d6e7bc: fix(deploy): the helper restores the previous version when the ssh session is gone; the contest deferral prints only the end time.

## 2.37.3

### Patch Changes

- f1078fc: Problem jobs (statement PDF, Polygon import and auto-sync, compile check, solvers recompute, purge, package) run as typed job contracts. The daily package cache sweep now runs at 04:15 in the site time zone (`site.timeZone`) instead of the server's.

## 2.37.2

### Patch Changes

- 6f8f083: Contest and community jobs run as typed job contracts, like the judging jobs. The nightly notification trim and organization usage audit now run at 03:30 and 03:00 in the site time zone (`site.timeZone`) instead of the server's.

## 2.37.1

### Patch Changes

- 7a3e708: Judging jobs (graded, problem rescore, effects sweep, similarity) are declared once as job contracts that the api, bridge and worker share; queue names, job ids, schedules and options are unchanged, so jobs queued before the deploy still run. Every worker of these queues now logs worker errors.

## 2.37.0

### Minor Changes

- c183fff: Test-data archives of up to 2 GiB can be uploaded in 48 MiB chunks (`/problems/{code}/data/uploads`) and resumed after a dropped connection; complete stores them exactly like the single archive upload. nginx: a 64m chunk location, the archive and import location lowered to 95m (Cloudflare's 100 MB).

### Patch Changes

- f7009a3: The deploy's migrate step now fills fields that rows written before them lack (contests, participations, problems, test generations, users, languages, tickets) with the value every read already assumed, seals a Polygon API key still stored plain and redacts plain keys in its setting history. A contest or problem that lacked a visibility flag now matches every filter that tests the flag for false (lists, sitemap, home, user and organization pages, contest deletion, performance points and the cheating-ban count), as its own page already did; production has no such rows; an account with a TOTP flag but no key no longer shows two-factor as on.
- eef122e: One-off data fixes run once through `worker migrate`, which the deploy runs after the index step and records in a `migrations` collection; the worker and api no longer run them at boot. `quota.enforce` now waits for the size backfill's `migrations` row, so a Redis flush no longer turns it off. Removed: the session key migration and `SESSION_KEY_MIGRATION`, the unused legacy crypto helpers, and the warning for environment variables that became settings. The worker refuses to start while a migration is pending (`npm run migrate` in dev), and `worker <step>` exits 64 for an unknown step. The deploy runs `migrate` only on images that list it in the `org.qhhoj.deploy-steps` label, and runs both one-shot steps confined and under a 30-minute timeout. The deploy health check now checks the api, bridge and worker units each on its own and requires them to stay up for 30 s, so a dead or crash-looping unit rolls the deploy back. Re-run `install-host.sh` before deploying this release: mandatory, because the earlier helper skips `migrate` and sees only the api, so it would leave the worker down and report success.
- 1de3fa6: One IP parser, one Redis lock helper set, one error-envelope builder, and one home each for `excerpt`, the control-character check, mail message checks, `retryOnConflict`, `orderedProblems`, byte units and the archive size cap.

## 2.36.12

### Patch Changes

- 867fd75: A problem code rename moves the test data directory before it saves the code, so the problem stays judgeable. A failed move saves nothing, and a failed save moves the directory back unless the new code was stored. A taken target returns 400 `data_directory_taken`. Data that cannot be put back fails the edit with 500 `rename_data_stranded`.
- bf79a6b: One shared primitive each for atomic file writes, path containment, duplicate-key retries, CSV, HTML and XML escaping, time units and id chunks.
- 92a12bc: Audit rows of tag problems show the tag problem's code instead of "deleted", and comments on a tag problem no longer get a link to a page that does not exist.

## 2.36.11

### Patch Changes

- c3f20db: A problem's package key now covers its cached PDF statements, so a package built before a PDF was rendered is rebuilt with the PDF instead of being served as current.
- 0709e55: Every setting in the registry can be read, changed and restored through the settings API; `quota.cost.dataPer10MiB` was refused because its key contains digits.

## 2.36.10

### Patch Changes

- f97f31a: Accepting a contest's rules requires the rules revision the user read; a request without it is refused with `rules_changed`.

## 2.36.9

### Patch Changes

- 39a7dd0: Hide audit-feed notes from staff who lack the permission for the record's kind.
- 7934b44: A deleted comment's revision count includes the deletion, so its history shows for moderators.

## 2.36.8

### Patch Changes

- 6a72562: The audit feed hides the notes of user, problem and contest records, and the rows of superuser-only settings, from viewers who lack the matching permission; deleting user activity needs a browser session, refuses oneself and superusers (unless a superuser) and is recorded as a revision.
- ec84107: A comment's revision history lists the deletion (so moderators can read the text of an unedited deleted comment) and pages with `?page=` instead of stopping at the newest 100 rows; an author making a post visible can no longer overwrite a moderator hide that landed in between.
- d257bf9: An output limit of 0 or less is refused when a problem is saved; empty stays the default.
- a71477e: A Polygon sync's failure record and its "synced meanwhile" check find the problem by id, so a rename and relink of the same code no longer moves them onto the new problem's link.
- 8362aef: Register and join take `acceptRulesRevision` and answer 409 `rules_changed` when the rules were saved after the user read them.
- 83ff8b6: Security update (GHSA-6r54-269m-m38h).
- 0a8c02c: Security update (GHSA-9w2x-v4j6-g3c2).
- 97b4557: Security update (GHSA-539j-ccv3-qjff).
- af8fc65: Security update (GHSA-34qw-26f6-mx5r).
- d315d21: A social sign-in whose provider account is not linked no longer attaches to an existing account by e-mail: it is refused with `social_email_in_use` and changes nothing.

## 2.36.7

### Patch Changes

- ef32062: Social sign-in links can be removed by the user and by staff, and a staff e-mail change removes them; a social auto-link ends the account's other sessions and API token, and on a never-used account also its password; bans revoke the API token, the automatic cheating ban also signs the user out, and resetting another user's 2FA needs a browser session.
- a0ec007: Every `/api` response says how caches may treat it: one without its own `Cache-Control` gets `private, no-store`, and one with a `private, max-age` also sends `Vary: Cookie`. nginx adds the same default (`20-qhhoj-api-cache.conf`).
- df2764a: Event streams no longer spend the daily session-cookie refresh, a session short of 2FA or the password gate counts as a visitor in activity logs, access times and submission streams (the visitor detail limit applies when a submission stream opens), the "nested too deeply" 400 carries `issues`, and the signup e-mail lock is renewed while a slow signup waits for its password hash.
- 11dec4b: Hardens social sign-in linking for unverified accounts.
- dc2e9a0: New organization admins count against `slots`; organization problem tag, archive, bulk and usage routes respect problem visibility; mail, organization admin role and sign-in settings are superuser-only.
- b4640d9: ioi16: a full AC on a problem with a plain pretest case, or on an externally judged problem, scores the full points; ticket internal notes go only to staff and assignees.
- d9769d9: Bound per-address login work: password checks are served fairly across client networks and, inside one, across client addresses; one address holds at most 64 at once (running or queued), so a classroom behind one NAT signs in at once; per-address rate limits count an IPv6 client per /64. nginx mirrors the login bound of 64 (`deploy/nginx/login-limit.conf`).
- 61c8dc0: Archive uploads read every entry, so a bad size or checksum is refused at upload; folder records get the same method and bounds checks as files, and a repeated folder record is refused.
- 4b15056: Archive uploads refuse zips the judge would refuse or read differently; init.yml quotes every string; linematches weights above 2^53 are refused at save.
- b137545: Failed logins are also counted per account and network (IPv6 /48).
- 15d4606: Import jobs and Polygon sync runs follow the problem's id, not its code, so a renamed problem's job is never shown to another problem's editors and a failed run lands in the right history; the all-problems sync history needs `judge.edit_own_problem` as well as `judge.edit_all_problem`; the cached statement PDFs are dropped after every import that wrote statements, also one that ends needing attention.
- fd4fbd6: An automatic Polygon sync that reaches a problem in a running contest waits until the contest ends instead of rewriting it (a week at most, then fails with `problem_in_running_contest`; a manual sync of the same package replaces it and runs now); a package header named like one of the problem's own data files (a kept local checker) is left out; contest export and data zips are swept after 7 days (crashed temp files after a day) and removed with their contest, and each kind is built at most 3 times per contest per day.
- 1bff39e: Security update (GHSA-562v-ghpq-742g).
- 307e9b2: Contest fixes: deleting a contest with live or virtual participations needs `judge.edit_all_contest`; a clone is refused when it holds a problem the cloner could not add to the copy; removing a user from a contest's authors, curators or testers ends the spectator access that role gave them.
- 0b59588: The legacy statement-PDF and short-link redirects accept only code characters in the path.

## 2.36.6

### Patch Changes

- 2fa3082: A TOTP flag without a stored key no longer blocks sign-in and can be enrolled again; a run resumed after a bridge restart gets the same deadline as one that never left; a submission queued before a problem rename is assigned under the problem's current code; a user-aborted run whose Final cannot be stored ends AB instead of being judged again.
- dc920be: A problem visible only through the viewer's current contest (live or virtual) lists and opens only that contest's submissions and the viewer's own.
- 6fa996f: Contest fixes: solve times before a participation's start count as 0; spectators other than contest staff cannot submit to a running contest's problems; `GET /site` returns the site `timeZone`; scope edits re-check members-only problems; lifting an automatic cheating ban no longer activates an inactive account; `rankingAccessCode` needs `judge.contest_access_code`; the public heatmap counts public problems only; `testcaseVisibility` C keeps output hidden on a contest submission until its contest ends; a ranking code sent to a contest without one no longer spends the code budget.
- 867db44: Tighten statement markup rendering rules, keep moderator post hides, narrow short-link create answers and PDF media access, and redact the legacy public ranking path in the activity log.

## 2.36.5

### Patch Changes

- ca09417: Login failures lock only the mistyped username on a shared address (per-address ceiling 300, refused attempts uncounted); suggesters read submission sources only on problems they may edit.
- c3b5505: A near miss no longer rounds up to full points: only a submission that earned every case point scores the problem's (or contest problem's) full points.
- bfa5fc8: RUNBOOK and env example: v2 uses its own Redis instance (`redis-qhhoj.service`, port 6380, ACL user `qhhoj`, db 0) instead of the shared host Redis.

## 2.36.4

### Patch Changes

- 50f604b: Bridge: a judge connection that drops during its key check no longer leaves a session that blocks bridge shutdown, and a judge blocked right after its Welcome gets the forced Disconnect. Bridge specs: two fixture races and a 500 ms test handshake deadline that failed them under host load are fixed.
- 4265acf: bridge: the resume grace of a lost judge's runs and the handshake deadlines (socket and Hello) are timed through injectable clocks (`GRACE_CLOCK`, `HANDSHAKE_CLOCK`; production keeps one real timer each). The conformance runner drives them from the transcript, waits before each `api` and `wait` step until the bridge has handled every judge message, and ends an `api` step once the bridge has applied the command, so 04, 23 and 33 no longer depend on host timing.

## 2.36.3

### Patch Changes

- fb7ca42: Problem renames run under the data locks of both codes; open-organization joins and signups respect `slots` under the member lock; deploy builds indexes before the restart; graded jobs keep their effects stamp when another owner recomputes the participation; participant counts are coalesced.
- 60ac6fb: Sessions are keyed and signed with the new required `SESSION_SECRET` (at least 32 bytes); existing sessions are rebound on the api's first boot with `SESSION_KEY_MIGRATION=1` (staff, superusers and permission holders sign in once). Per-user session indexes now expire and drop dead members.

## 2.36.2

### Patch Changes

- 96341a9: bridge: the Accepted window of an Assign is timed through an injectable `AcceptClock` (`ACCEPT_CLOCK`; production keeps one real `acceptMs` timer per Assign). The conformance runner uses a manual clock, so the accept-timeout scenarios (28, 28b, 28c) no longer depend on host timing.
- 4c33348: Meter correct passwords atomically (one per-account budget for login and confirmation, plus per address on login), cap concurrent PBKDF2 hashes at 2 and refuse a check that waited 20 s for a slot with 429; contests admit only problems the editor edits, site-public ones, or members-only problems of organizations the contest is private to and the editor administers; suggesters edit only their own suggestions; unban restores the pre-ban active flag and ban/unban are audited; sessions have an absolute lifetime (`auth.sessionMaxDays`) and expired members leave the user's session set.
- 395f682: Deploy and host hardening: deploys only from main to commits on main, deploy user restricted to its dispatcher, problem-data owner-only with per-user ACLs, HSTS one year, current CSP hash, ACME gate exemption on port 80 only, scratch mongod on unix sockets only, CI without dependency install scripts.
- 2d571ff: bridge judging fixes:

  - `RETRY` DATA_UNAVAILABLE, RUNTIME_MISSING, SANDBOX_FAILURE: requeued with a jittered backoff outside the 3-RETRY cap, held while the problem's data is written, shown as `waitingReason`, IE after 30 minutes; another requeue starts the wait over.
  - Per-case jury time (judge proto minor 4) is stored.
  - A Final whose store fails is retried in the session; if it never lands the slot is freed and the row requeued (free twice, then it spends a RETRY).
  - Case points are clamped to the case total, and the clamp is logged.
  - Judge-reported error text is sanitized before logging.
  - A run whose Final is being stored is not voided or timed out, so it no longer leaks a judge slot.

## 2.36.1

### Patch Changes

- beef651: Contests: a clone starts unrated, drops gated settings the cloner may not set and keeps the 14-day duration limit; a rejudge, reject or score override after the end of a contest with ratings re-rates it (debounced per contest); the public ranking is built once per burst and cached at least 5 s even with `scoreboardCacheTimeout` 0; rating ignores rows on removed problems; ICPC with `penalty: 0` marks an unsolved problem pending by its latest try.
- a313622: Enforce contest hide-problem-tags/authors in problem detail and list; keep hidden-contest submissions out of the public activity heatmap.
- 0063139: Polygon standard-package imports check the generated tests against the organization's storage quota.
- 02dae4e: The local judge-v2 stack starts its judge with `allow_unbounded_disk`, which judge-v2 now needs on a box root without a disk quota.
- 41991d6: bridge: a Judging a judge refuses as unsupported (`RETRY_REASON_UNSUPPORTED`) is requeued without spending a RETRY and not offered to that judge build again until the problem's data changes; it waits queued (`waitingReason: waiting_for_capable_judge` on the submission detail) instead of ending IE.

## 2.36.0

### Minor Changes

- ebd34d1: Organization judging-time meter (measure only, nothing is refused): the worker charges each finished grading attempt of an organization problem once, in `organizationJudgingCharges` (CPU ms of the stored cases, solution plus `juryTime`), to the problem's first listed organization in the site time-zone month. `GET /organizations/:slug/usage` adds `judging`, `topProblems` and `quota.judgingMs`; the staff overview adds `judgingUsed`/`judgingLimit` and sort `judging`; `PATCH /organizations/:slug/quota` accepts `quotaJudgingMs` (null = setting `quota.defaultJudgingMs`, 10 h). Credit fields are unchanged.
- a5b9518: Polygon and zip imports take `importTutorial` (default true), independent of `appendMainSolution`. False imports no tutorial: a new problem gets no editorial (or only the main-solution block), and an update, re-import or sync leaves the problem's editorial untouched. The Polygon link stores it with its options (`PATCH /problems/{code}/polygon`), so a sync keeps the choice; links and jobs made before it behave as true.

### Patch Changes

- bc82544: nginx: refuse requests that did not come through Cloudflare (per server block, loopback and ACME allowed).
- cd57ffc: Move the Jest configs, global setup and helpers into `test/jest/`; the root keeps `jest.config.js`.
- b858dd5: Remove the DMOJ parity recipe (submit-all, compare, parity seed): its reference judge no longer exists.
- 587dbd4: Keep the origin host address out of the repo: docs and examples use `<production-host>`, since the site sits behind Cloudflare.

## 2.35.1

### Patch Changes

- 59846ed: New accounts default to the `Asia/Ho_Chi_Minh` time zone (was `America/Toronto`); existing accounts keep theirs. Logging in to an account that staff deactivated answers 403 `account_disabled` instead of `account_not_activated`.
- ba7c116: Creating, cloning or renaming a problem to a code that a live problem uses answers `code_taken` instead of `data_directory_taken`. A problem edit refuses an empty `allowedLanguages` list ("Chọn ít nhất 1 ngôn ngữ.").

## 2.35.0

### Minor Changes

- 127e4b4: A Polygon import or sync refuses a package whose `run-count` is not 1 (Polygon run-twice) with the import error `polygon_run_count_unsupported` (`{runCount}`), instead of importing it as a one-run problem that would be misjudged.

### Patch Changes

- ca67e70: Migration gate tooling: `scripts/judge/parity/gate-snapshot.mjs` exports a problem's submissions and verdicts from Mongo (read-only), `gate-compare.mjs` classifies two snapshots into unchanged, improved, worsened and other rows.

## 2.34.12

### Patch Changes

- f41c48f: Organization problem creates (`POST /organizations/{slug}/problems` and imports with `organization`) accept authors and curators from the organization's administrators without `judge.edit_all_problem`.

## 2.34.11

### Patch Changes

- cb3505e: A bridged checker compiles with the problem's uploaded header (`customHeader`) beside it, so a checker that includes the signature grader's header, or one uploaded for it alone, no longer fails to compile.

## 2.34.10

### Patch Changes

- 7ba5a77: Polygon interactive problems with "treat points from checker as percent" read the interactor's points as a percentage (`interactive.treat_checker_points_as_percentage`, routed only to judges that advertise feature `interactive.percentage`); an import with rescaled fractional points is refused for an interactor without the flag.

## 2.34.9

### Patch Changes

- 3f188c1: A judge's Final RETRY for a run the user already aborted ends the submission as AB instead of requeuing it for another judge.
- 822b6ca: Contest event streams treat a session short of its 2FA or password gate as anonymous. Activation resend and activation skip accounts deactivated by staff.
- f9b4654: Grading no longer rounds a near-miss case sum (9.96 of 10) up to full marks: case points stay a tenth below the total unless every point was earned, and a non-partial problem gives full points only when the cases earned their whole total.
- 9240157: The contest export names a problem taken out of the contest by its code, in `submissions.csv` and in `sources/<code>/`, instead of `problem`.
- 39c6c60: Problem create, suggest and clone refuse a code whose test data directory already exists (400 `data_directory_taken`). A Polygon import takes the data lock before its commit, waiting up to 60 s for an API data write, so a committed import no longer leaves its files unwritten.
- 8aa2a13: External judge: poll once more before timing a run out; refuse `.`/`..` remote ids; clear the API token when the base URL changes origin.
- 7c1af90: A zip or Polygon-link import that changes a problem's `authors` or `curators` needs `judge.edit_all_problem`, as the editor does: an update may only repeat the stored lists, a create may name only the requester as curator and no author. Otherwise 403 `forbidden`, before the package is stored.
- 97ed59d: ioi16 credits each case outside batches on its own instead of pooling them under one minimum, and rounds a cell to 3 decimals so a full cell counts as solved. A 0-point contest problem has no solvers, first solve or balloons.
- 4bdf1de: PUT and uploads refuse what judge-v2 refuses: a generator (upload or stored), an output limit above 64 MiB, and case files in dot folders; a delete is never refused, so a stored generator can always be removed; uploads can no longer take, and deletes no longer remove, a Polygon helper header.
- 8be538f: Every UUID body, query and path field is lowercased before use, so an uppercase id acts exactly like the lowercase one. Fixes: moving a problem into an organization named by an uppercase id skipped its storage limit and its code prefix; kicking a co-admin named by an uppercase id removed them instead of answering 409 `admin_not_kickable`.
- c4adb89: In-memory queriers (groups, settings, catalogs) re-apply the change-stream events handled while a resync was loading, so a permission revoke, setting change or catalog delete made during the load is no longer undone by the swap until the next resync.
- ab2b149: A score override on an IE or AB submission clears its cases, so ioi16 no longer credits a batch the run stopped inside. Best submissions rank a row without a time (an overridden CE, IE or AB) after every timed row of equal points.
- 279bbde: The posts sitemap and the sitemap index count posts published after the API started; the publish-time filter is now built per request instead of once at boot.
- be355ea: Sync API: a contest PUT keeps the isPretested, maxSubmissions and outputPrefixOverride set on each remaining problem instead of resetting them to defaults.

## 2.34.8

### Patch Changes

- ddd79ec: `PATCH /api/internal/admin/users/{username}/access` also accepts a superuser's API token; its audit record carries the comment `via API token`. Any other API token, and every other session-only route, still answers 403 `This endpoint requires a browser session`.

## 2.34.7

### Patch Changes

- 720f52f: Polygon sync: a kept checker or interactor keeps the headers it compiles with, and the headers count as part of both settings. An import marks the compile checks of the sources it replaced as pending inside its transaction, so a failed file step no longer shows the old file's result. The bridge refreshes the judge features a queued submission needs on every resync. The problem package manifest includes `interactiveChecker` and `helperHeaders`.

## 2.34.6

### Patch Changes

- ccd9ff3: Polygon import: an interactive problem's checker runs after the interactor (`interactive.checker`), bridged checkers compile with the package's headers, and both checker and interactor get a compile check at import. The bridge sends such problems only to judges that advertise `interactive.checker`. A sync that keeps a local grader keeps its `interactiveChecker` too, and an import compile-checks only the sources it wrote.

## 2.34.5

### Patch Changes

- fb192d1: Polygon import jobs: a failed job, link and sync run carry `errorCode` and `errorParams` (`PolygonImportErrorCode`) besides the English message, and a job says whether it is `retryable`; a waiting job shows its `queuePosition`; a completed job's `result.summary` lists the checker mapping, tests, cases, batches and clamped limits, and `result.attention` (code `imported_needs_attention`) a problem imported whose finishing steps failed; `GET /problems/imports?mine=1` lists the caller's jobs; an outage or a missing judge is retried once after 2 min; automatic syncs queue behind manual imports; an import or sync whose statement languages or testcase count would fail is refused before queueing.
- fb192d1: `PATCH /problems/{code}/polygon` edits the link's import options (main and mapped statement languages, tutorial language, zero-point batches and cases, main solution) besides `autoSync`, every field optional; changed options are checked against Polygon like a sync and apply from the next sync. The link response shows `options`.
- d159b01: Polygon link check: a running or failed newest package answers `polygon_package_not_ready` with its state and Polygon's comment (`newestPackage`), also on a problem's first check; the first check downloads the package once at a time (`polygon_link_checking` otherwise) under a 600 s proxy timeout; the preview lists the statement languages and their tutorials; `statementLanguages` takes `<language>=skip` to leave a statement out.
- d159b01: Polygon sync: one job per problem and package for manual syncs too (a second sync joins the one in flight, and a sync of a package another sync already applied ends as ok); every sync uses the link's testcase limit; `GET /problems/{code}/polygon` returns the running job id, which the problem's editors may poll; a package download fails after a minute without data instead of a fixed 10 minutes, and a broken-off body is `polygon_unavailable`.
- 9087a52: A Polygon sync keeps the time and memory limits, partial scoring, checker (type, arguments, source) and grader settings edited on QHHOJ since the last import instead of overwriting them; `POST /problems/{code}/polygon/sync` takes `{overwriteLocalEdits: true}` to restore the package's values (409 `polygon_sync_queued` while a sync keeping them is queued), and the job's `result.localEdits` lists the kept and updated settings. A sync also keeps `unicode`, `nobigmath`, `outputPrefix` and `outputLimit`. `imported_needs_attention` sends `{step}`, a missing problem group or type fails with `catalog_missing`, the link check hides Polygon's build comment until the link token is checked, and a sync rerun after a worker restart fails visibly instead of reporting ok.

## 2.34.4

### Patch Changes

- b42cec7: Polygon import: run every `std::*` checker except hcmp from the package's own `check.cpp` (bridged), and stage the package's headers (its `testlib.h` included) beside the interactor.
- 9d65c4e: Polygon link import treats empty authors, curators and types as not given: an update keeps the problem's catalog and a create gets the default type.
- db2961b: Free a Polygon problem for a new import when the problem linked to it is purged (the purge clears the link); a link held by a problem still in its deletion grace period answers 409 `polygon_linked_deleted` with `linkedProblemCode`. One problem per Polygon problem is now enforced by a unique index and re-checked in the import transaction, and `POST /internal/polygon/resolve` takes an optional `code` so a problem may re-check its own link.
- 82aff3a: Polygon import: emit 0-point rows after all scoring rows, count only distinct tests against the testcase limit, refuse one-sided file I/O, and refuse rescaled fractional points with a custom checker unless its points are percentages.

## 2.34.3

### Patch Changes

- ef0cb00: Add `languageKey` to contest language stats and profile PP submission rows.

## 2.34.2

### Patch Changes

- f3d23c7: Accept `red` as an appearance accent.

## 2.34.1

### Patch Changes

- 413b41e: Organization storage quota: `QuotaLedger.assertStorage(organizationId, addedBytes)` reads the organization's stored bytes itself; the api and worker call sites no longer sum usage.

## 2.34.0

### Minor Changes

- dadbd98: `GET /organizations?canCreate=problem|contest` lists the organizations the viewer may create that for (administrator, or `judge.edit_all_organization`, holding `judge.create_organization_problem` or `judge.create_private_contest`): the set the organization create routes accept. 401 when anonymous.
- f6899b7: Submission list rows (`GET /submissions`, the contest, organization and best lists) carry `contest` ({key, name, points, minute}) like the submission detail, under the same `canSee` rule; null outside a contest and for a contest the viewer may not see.

### Patch Changes

- a32de32: The rating run's warning for a board it could not purge now names the affected contest ids and the failure reason.

## 2.33.0

### Minor Changes

- 79fdad5: `POST /organizations/:slug/leave` lets an administrator leave while another administrator remains (dropping their admin rights, recorded in the history); the last administrator gets 409 with issue `last_admin`.
- cde6b4b: Contest questions: `POST/GET /contests/:key/tickets` file and list tickets tied to a contest (optionally one of its problems by code); tickets carry `contest`, the `contest` link type exists, and the contest's editors read its tickets. Problem tickets filed from inside a contest are tied to it. Announcements render `#C` as `<a class="problem-ref">`: with the problem's href once its code is public to the contest's viewers (ended, or a visible board after the start), label-only before that for the reader's page to resolve.
- cb91fbb: Signup (`POST /auth/register` and the social completion) defaults the account's language to C++17 when none is chosen.
- 2f39d2c: `GET /submissions/:id` carries `contest`: the key and name of the contest it was submitted in, the points it scores there (worked out as the scoreboard stores them, so a read right after judging is already exact), and, for the submitter's own submission made within its run, the run minute as the scoreboard counts it. It is null outside a contest and for a viewer who may not see that contest.
- 02a7955: Tickets: `POST`/`DELETE /tickets/{id}/claim` takes a ticket or hands it back (staff, editors of the linked problem and editors of the contest it was filed from; a second claimer gets 409 `ticket_claimed`, also when both click at once; a closed ticket 409 `ticket_closed`), `can.claim` on the detail, list filters `aboutMine` (tickets about the caller's own problems, and tickets filed from contests they author or curate) and `q` (title text ignoring accents, or creator username), and `aboutMineOpen` in the ticket summary.
- 9cbb531: `GET /users/:username` returns `submissionCount`: the user's submissions the viewer may see, the same total as the submission list filtered to the user.

### Patch Changes

- ac5f3df: Contests: an editor who creates contests only for organizations (no `judge.add_contest` or `judge.edit_all_contest`) can add, remove or flip only organizations they may create contests for, on edit and on clone, and cannot move a contest out of every organization (403 `organization_rights` / `site_contest_rights` on `organizations`). Opening a visible private contest to everyone needs `judge.change_contest_visibility`. A save that changes organizations holds only while the stored organizations are unchanged (409 otherwise).
- a7e4f46: Site contest creators (`judge.add_contest`) now scope a contest only to organizations they administer with `judge.create_private_contest`, on create, edit and clone (403 `organization_rights`). Before, they could scope a contest to any organization and charge that organization's credits. A contest that stays public may still list any organization. `judge.edit_all_contest` holders and superusers keep any organization.
- 56b5128: An edit of `isVisible`, `isPrivate` or `isOrganizationPrivate` saves only while the stored three flags still match what the visibility gate checked (409 otherwise). Before, two concurrent edits that the gate allowed one at a time, such as showing a private contest and clearing the privacy of a hidden one, could combine to publish it without `judge.change_contest_visibility`.
- d64f3b9: Setting or clearing a contest's `timeLimit` queues a contest rescore. When a limit is set, a live row's start moves from the contest start to its join time, so its cell times and cumulative time went stale. Changing one limit to another does not rescore.
- 77517bd: Organizations: each row of `GET /organizations/:slug/problems` (and the tag write's answer) carries `canEdit`, whether the viewer may edit that problem, so the organization's problem list can show a pencil to its editor.
- 1f92855: An edit that makes a public problem visible to everyone by leaving organization privacy (a move onto the site, or clearing `isOrganizationPrivate`) now needs `judge.change_public_visibility`, including for `judge.edit_all_problem` holders (403 `site_publish_rights`). Before, an organization admin with `judge.add_problem` could publish a members-only problem to the whole site. Without the permission, an edit of `isPublic` or `isOrganizationPrivate` saves only while both still match what its gates checked (409 otherwise).
- 2bc8ee1: A rating run also purges the cached boards of contests whose ratings it deletes (a contest that stopped being rated), and a failed purge no longer fails the job once the ratings are committed: it logs a warning and the boards expire after `scoreboardCacheTimeout`.
- 0bf8f53: Contest rating now leaves out unlisted users who are not banned (staff and test accounts). They get no rating row and no longer shift other participants' rank or rating change. Banned users are unlisted too but are still rated, so a disqualified cheater keeps the last-place penalty. Contests already rated keep their stored ratings until they are re-rated.

## 2.32.0

### Minor Changes

- 20ec361: The reason of an organization join request is optional: `POST /organizations/:slug/requests` takes a missing, blank or null `reason` as an empty one (still at most 4096 characters).
- 5226a1e: Ranking rows and the contest viewer carry `ratingChange` (`rating`, `delta` from the previous rating, null on a first rating) once a rated contest's ratings are applied; null on a frozen board. A rating run purges the cached boards of the contests it rates.

## 2.31.0

### Minor Changes

- 7772534: Submission results are public: `GET /submissions/:id` and its live stream answer visitors and viewers without source access (verdict, points, cases), with a new `sourceAccess` field. Source, raw and download keep the source rule; feedback, program output and the compile log come only with source access.

## 2.30.0

### Minor Changes

- ccc3564: Contest clone takes an optional `startTime` that shifts the copy's window; an editor's contest detail recounts participants and repairs a drifted stored count.

## 2.29.4

### Patch Changes

- 9ca5921: Worker boot empties contest summaries that hold the old site's format options as JSON (copying an option the stored format config lacks), and logs found/cleared counts and the contest keys.

## 2.29.3

### Patch Changes

- aa9f3e4: Worker boot moves the internal-error message left on submissions overridden before 2.29.2 into the override revision, and logs found/cleared/skipped counts.

## 2.29.2

### Patch Changes

- 7e33f05: Internal-error messages (they can quote jury data) reach only the problem's editors: one `shownError` gate on the submission `error`, and a score override moves the message from the row to its revision.

## 2.29.1

### Patch Changes

- 4482cc9: Moving a problem between organizations keeps its code: the organization prefix is checked only for a new code (and on create and import), not on a move, a flip to private or a reorder.

## 2.29.0

### Minor Changes

- 815ebc5: Problem editors may move a problem between organizations, and between the site and an organization, with the organization creation rights in every organization added or removed (403 `organization_rights`) and `judge.add_problem` to leave all organizations (403 `site_problem_rights`). The code is never renamed (400 `organization_code_prefix`); a move into an organization spends its problem credits and must fit its storage.

## 2.28.1

### Patch Changes

- 4ec28b5: Polygon: a package download answered with an HTTP error is 502 `polygon_package_unavailable`; unreachable Polygon and error pages are logged with their cause or status.

## 2.28.0

### Minor Changes

- 80e2299: Profile: `bitRoam` `{ on, count }` (count 1-5, default `{ on: false, count: 1 }`) stores the roaming-Bits preference; PATCH replaces it whole. Included in the user data export.

## 2.27.0

### Minor Changes

- c1db3af: Polygon: `judge.import_polygon_package` is removed and its holders get the new `judge.sync_polygon_problem` (migrated on worker boot). Imports need only the rights of the change (create or test data write access); sync, auto-sync and link changes need the new permission plus test data write access; the link state and its history need only the write access. Syncs of organization-private problems are checked against the organization's storage; turning auto-sync on makes the switcher the user it runs as.

### Patch Changes

- a8e4197: Judging: ioi16 credits batches only from fully graded (D) runs; non-partial problems in ioi16/final_submission contests are judged without short-circuit; a run's deadline is re-armed from its Started case count and kept across a judge resume; a user-aborted run hitting its deadline ends AB.
- c518225: Problem data: saving `nobigmath` or cases graded with different checkers is refused with a field error (judge-v2 answered every submission UNSUPPORTED). Bridge: SLOTS_FULL on an Assign sends that run back to QU without spending its requeue, kept off that judge until the next resync tick, instead of ending the session; a late SLOTS_FULL for a released run frees its slot.

## 2.26.0

### Minor Changes

- 7f6eb78: The one-off `problem-databytes` backfill (now `problem-databytes-backfill-v2`, runs once on the next worker boot) also measures the stored PDF statement and material of every problem, so files uploaded before 2.25.0 count against organization storage.

## 2.25.0

### Minor Changes

- cc399b7: Problem files: administrators of an organization-private problem's organizations may upload and remove its PDF statement and material without `judge.upload_file_statement` / `judge.upload_problem_material`; the files count against the organization's storage. New `DELETE /problems/{code}/statement` and `/material`, editor flags `canUploadPdfStatement` / `canUploadMaterial`, and `materialExtensions` in the problem meta.

## 2.24.0

### Minor Changes

- 2cf0e61: Problem detail: `io` (mode `stdio` or `file`, plus the input/output file names) so the statement page can show how a solution reads and writes.

## 2.23.1

### Patch Changes

- 4925821: chore: remove duplicate submission_file dir constant

## 2.23.0

### Minor Changes

- 639d840: Organization problem creators without `judge.import_polygon_package` may use the zip and Polygon imports to create problems for their organizations (`organization` required; no update, no auto-sync). A failed organization import gives its credits back once (worker); a package downloaded from Polygon is checked against the organization's storage. Imported organization problems are announced like ones created on the site. `DiscordWebhooksService` moves to `@libs/community`, the shared quota primitives to `QuotaLedger` in `@libs/problems`.

## 2.22.0

### Minor Changes

- 702808d: Polygon import (zip and link) takes an optional `organization` slug on create: the problem is private to that organization, needs its creation rights instead of `judge.add_problem`, the code prefix, and is charged to its quota (credits when queued, storage of the package).

## 2.21.1

### Patch Changes

- a4232eb: chore: remove unused devDependencies (@eslint/eslintrc, source-map-support) and share one pino level list between env validation and nestLogLevels.

## 2.21.0

### Minor Changes

- 6dd4737: Setting `organization.adminRoleId`: the role every new organization admin gets (on create and on `adminIds` edits; never removed on demotion). Empty falls back to the role named "Org Admin".

## 2.20.0

### Minor Changes

- ccca5b3: feat(problems): compile an uploaded checker or interactor on a judge (`generate.compile`, proto 1.3) and show the result as `sourceChecks` on the problem data

## 2.19.1

### Patch Changes

- 5d02b48: Remove the finished one-off comment-numbers backfill worker job.

## 2.19.0

### Minor Changes

- f5ea530: `editor.canPublishToMembers` on the problem detail: an organization creator may set `isPublic` on an organization-private problem.

## 2.18.0

### Minor Changes

- f3dff56: feat(problems): data PUT refuses checker and grader arguments the judge does not read (400 `invalid` on `checkerArgs`, `graderArgs`, `cases.N.checkerArgs`); checkers `rstripped`, `sorted`, `unordered`, `easy`, `linematches` can be chosen
- b5ebc7c: `POST /organizations/{slug}/problems` and `POST /organizations/{slug}/contests` create organization-private problems and contests for the organization's administrators who hold `judge.create_organization_problem` / `judge.create_private_contest` (no `add_problem` / `add_contest`). Organization problem codes must start with the slug prefix (`thpt-demo` → `thptdemo_`, 400 `organization_code_prefix`; superusers exempt; checked again only when the code or organizations change). Organization problem creators may set `isPublic` (members only) on their organization's private problems. The organization `viewer` gains `canCreateProblem` / `canCreateContest`; session `adminCapabilities` gains `problemCreation` / `contestCreation` (`{ site, organizations }`).

## 2.17.3

### Patch Changes

- 8f2a59f: chore: remove unused profile settings (aceTheme, mathEngine, userScript, display badge) and the never-read vnojPoints prop
- ebe0c8e: chore: remove unused exports and the stale navigation wording from the site docs and OpenAPI tag description.

## 2.17.2

### Patch Changes

- deb3319: chore: remove unused exports from worker and similarity modules

## 2.17.1

### Patch Changes

- bbc8690: chore: remove unused exports in problems

## 2.17.0

### Minor Changes

- c32c6b5: Submission lists (`/submissions`, contest and organization lists) carry `testSummary`: the first 100 case verdicts (or batch verdicts) with the problem's case count, only for viewers who could see them on the submission page.

### Patch Changes

- c88575e: chore: remove unused exports in contests (replay refusal, best submissions, final-judge queue helpers).

## 2.16.1

### Patch Changes

- 8f13df9: Bridge quadlet mounts `/srv/qhhoj/media` read-only, so judges can fetch file-only (OUTPUT zip) submissions. Host step: re-run `install-host.sh` (or install the unit), `systemctl daemon-reload`, restart `qhhoj-bridge`.

## 2.16.0

### Minor Changes

- f82f622: Judges: `POST /judges/{name}/rename` (offline judges with nothing in flight; queued and pending pins follow), `blockReason` on the judge PATCH and response (cleared on unblock), and `ipHistory` (last 20 addresses with first/last seen and connection count, written by the bridge at each Hello). Languages: `isActive` (inactive languages are hidden from a problem's `allowedLanguages`, left out of new problems' defaults and refused at submit with 400 `language_inactive`) and `order` (lists sort by order, then name), plus `GET /admin/languages/usage` (problems allowing each language, submissions over the last 30 days).

### Patch Changes

- de63a8f: Contest best submissions rank by the contest's points (the contest submission's row), so a partial result on a problem without partial scores scores 0 and is left out, as on the ranking.

## 2.15.0

### Minor Changes

- c6c8e14: Polygon: import and sync from a standard package, generating its tests on a judge with test generation (new `generating` step, `type` on the latest package, `packageType` on sync runs).

## 2.14.0

### Minor Changes

- a50bcd9: Add `GET /admin/audit`: the global change log over `revisions` and `settingRevisions`, newest first, with actor, object label and changed field names, filtered by actor, type and time range.
- 1afe3f1: Admin content: settled comment reports and bulk settle, locked comment pages list, ticket retitle/relink and `awaiting` filter, misc config history, post filter by organization slug, flatpage search.
- 61cdbcb: External judge API: settings connection test, per-problem link (get/put/delete/search/verify with language suggestions), public status, submit checks, external run on submission detail.
- bffa38d: Bridge: external judge adapter (`@external`) submits external problems' submissions to the PCD VJudge, polls them and writes results through the normal run writes.

### Patch Changes

- b9f1d0b: CI runs only the unit and static OpenAPI specs, with no MongoDB or Redis; specs that need them are `*.db.spec.ts` or `*.e2e-spec.ts` and run locally with `npm run test:db`.

## 2.13.0

### Minor Changes

- c5b4965: Contests admin: `GET /contests` gains `visible`, `mine`, `startFrom`, `startBefore` and `sort` (`newest`, `oldest`, `name`, `users`), and an `editor` block per row (`isVisible`, `lockedAfter`, FSO `pendingCount`) for contests the viewer may edit; `POST /contests/bulk/visibility` and `POST /contests/bulk/tag` apply the PATCH per key with per-key `done`/`unchanged`/`failed`; `POST /contests/{key}/participations/disqualify` disqualifies or reinstates up to 100 rows with one rescore; the participation list takes `search` (username contains, editors only); contests store `ogImage` (link previews) and `logoOverrideImage`; editors may run final judging once an FSO contest has started; contest tags carry `contestCount` among the contests the viewer may see.

## 2.12.0

### Minor Changes

- 5c00975: Blog: `GET /posts/drafts` (my drafts and scheduled posts) and `GET /posts/compose-options` (personal and organization posting rights); organization post lists hide other admins' scheduled posts.
- b33289d: External judge core: `externalJudge.*` settings (sealed token), `Problem.externalJudge`, `externalRuns` collection, PCD VJudge client and result mapping.
- d96e09f: Add `DELETE /organizations/{slug}`: a superuser-only soft delete. Problems and contests are unlinked and keep their privacy flags, posts are unlinked and hidden, members are released and pending join requests rejected. Deleted organizations disappear from every read.
- c10d1d6: Add `GET /organizations/:slug/submissions`: the listed members' submissions under the site list's visibility rules, for members, administrators and `judge.view_all_submission`.
- 4c69fb5: Public `GET /runtimes` (judges with slots, ping and uptime; languages with per-judge compiler versions; no keys, addresses or builds). `GET /submissions/:id/source/raw` (inline) and `/source/download` (attachment, `<id>.<ext>`, `Main.java` for Java) as `text/plain` with `nosniff`, under the source's existing access rules.
- 328b719: Add `PUT /submissions/{id}/score`: a manual verdict and score (`judge.change_submission` plus edit rights on the problem) on a finished submission, stored on the problem's scale so contest results (bar ioi16 batches), solved state and rescores agree; optional `lock`, logged as a revision. The submission viewer gains `canOverrideScore`.
- 5969708: Add `GET /user-suggestions?prefix=`: signed-in, rate-limited username prefix search returning up to 10 `{ id, username }` for the admin pickers.

### Patch Changes

- 35f4a02: Bridge: the judge message cap (1000/s) counts a sliding second, so a burst straddling a window edge is caught; a failed read when re-dispatching a requeued run after grace is logged instead of escaping as an unhandled rejection.
- 2fa8249: Bulk problem visibility reports an unexpected failure on one problem as `failed` (`internal_error`) instead of a 500, so the changes already applied are still reported.
- c2ac6ed: The problems-reader registry classifies the organization unlink repository.

## 2.11.0

### Minor Changes

- 0334196: Add `GET /contests/{key}/problems/{code}/best-submissions` (best submission per user on a contest problem, contest submissions only, cut at the freeze, closed when the ranking is hidden) and `canSeeFullScoreboard` / `boardFrozenAt` on the contest viewer.

### Patch Changes

- e9eda16: release tags are created through the GitHub API, not git push
- 2b77b79: Test: two superusers demoting or deactivating each other at once leave one active.

## 2.10.0

### Minor Changes

- 9dff58c: Roles and permissions admin: permission catalog, role list/create/edit, a user's access read and change (add/remove sets); superuser only.

## 2.9.0

### Minor Changes

- 3f4bb5c: Staff user administration under `/admin/users`: `GET`/`PATCH {username}/profile` (display name, full name, about, display rank, unlisted, mute, allow tagging, staff notes, leave current contest, organizations with `judge.change_profile`; e-mail and active flag also need `auth.change_user`), `POST {username}/password` (admin re-enters their own password; revokes the user's sessions and API token; 10 per admin per hour), `POST {username}/password-reset` and `POST {username}/rename` (old name still opens the profile), all `auth.change_user`; `POST /admin/users` creates up to 100 accounts per request (`auth.add_user`; generated password or invite mail, optional organization). Superusers are editable only by superusers; every action is a `user` revision without secrets.

## 2.8.0

### Minor Changes

- 2d1748d: The session user gains `adminCapabilities.organizations`; `GET /problems` and `GET /contests` take `editable`, `GET /organizations` takes `administered`, so the admin screens can open to authors and organization admins who are not staff.
- f56873c: Polygon import by link: `POST /polygon/resolve` checks a pasted problem link (its `p…` token against the `url` in the newest package's problem.xml) and previews the problem; `POST /polygon/import` takes the link in the body. `GET /polygon/problems` and `POST /polygon/problems/{polygonId}/import` are removed, with the shared-list cache. New errors `polygon_link_invalid`, `polygon_link_refused`, `polygon_no_package`; `polygon_already_linked` names the QHHOJ problem (and `linkedProblemCode`) only to its editors.

## 2.7.0

### Minor Changes

- 427836a: Admin content: `GET /admin/comments` (search every comment) and `POST /admin/comments/hidden` (bulk hide); `/admin/posts` takes `search` and the `organization` and `any` states; `visible`, `sticky` or `globalPost` sent alone by `edit_all_post` skips the post write limit; `/admin/discord-webhooks` lists masked targets, sets or removes one event and queues a test message; a `discord.webhooks` patch now merges per event (null removes one).
- be45e16: Contest admin: per-problem rejudge and rescore, contest delete, hand-edited participations (add, move start, delete, recompute), participation list filters (kind, disqualified, score sort), announcement edit and preview, pending final-submission count in the actions status.
- 3918877: Admin judging: bulk rejudge filters by contest, user, ids, date range and judge (problem optional) with a dry-run sample; bulk rescore; recent batch log; submission lock/unlock; judge queue summary; delete an offline judge.
- 304796f: Organization admin: change history (`GET /organizations/{slug}/revisions`; creates, edits with admins by username, member removals), about preview (`POST /organizations/render-preview`), staff points recalculation (`POST /organizations/{slug}/recalculate`), `search` on members and on the staff request queue, `open`/`unlisted` filters on the organization list, `decidedByUsername` on join requests, `slots` on organization list items, issue codes `admin_cap`, `admin_not_kickable`, `not_member`.
- 8664659: Problems admin: `POST /problems/bulk/visibility` publishes or unpublishes up to 100 problems through the PATCH path (optional `setDateToNow`, per-code `done`/`unchanged`/`failed`); `PATCH /problems/{code}` takes `changeMessage` as the revision comment; `GET /problems` gains `authorId` and `suggested` filters and `authors` on each item; the editor block gains `ogImage`; create and edit for problem types, groups and licenses under `/admin/problem-types`, `/admin/problem-groups`, `/admin/licenses` (`judge.add_*`/`judge.change_*` for `problemtype`, `problemgroup`, `license`).
- 4b856f8: Add `robots.txt`, cached sitemaps and link-preview tags for problem, contest, blog and user pages (`/api/internal/seo/*`, mapped by nginx); the public ranking response now carries the contest format.

### Patch Changes

- 0918cff: Classify the SEO repository in the problem-readers spec so backend CI passes again.

## 2.6.1

### Patch Changes

- 7181efa: Polygon import and sync take only full packages (with the Linux variant); a standard-only package is refused with its id, revision and state instead of failing the download with HTTP 500.

## 2.6.0

### Minor Changes

- ae7e208: Polygon follow-ups: sync history (`GET /polygon/syncs`, `GET /problems/{code}/polygon/syncs`; one `polygonSyncRuns` row per finished Polygon job with requester, package, result, failed step and error); import job status gains `failedStep`; `polygon.apiKey` is now a sealed secret (reads `{set}`, the existing plain row keeps working until the next save, old revision rows are redacted); package responses gain `createdAt`, the link gains `title` and `packageCreatedAt`.

## 2.5.3

### Patch Changes

- 17566cd: Polygon imports: statements are always rendered sanitized, a sync re-checks the linking user's rights, and the images one import re-hosts are capped at 64 MiB in total.

## 2.5.2

### Patch Changes

- 40ec7e4: Auth: login failures are counted per IP and per (account, IP), so failures from elsewhere no longer lock an account out. `POST /auth/token/regenerate` now requires `currentPassword`, and a password change or `logout-all` revokes the API token.
- 77a9c98: Submissions: the public feed's delivery queue is bounded (drops and sends `resync` when backed up), and the detail's `currentTestcase` is null unless the viewer sees every case result.

## 2.5.1

### Patch Changes

- 4d4105e: Deploy: install-host.sh creates problem-data as 2750 again so the local judge can read it through group qhhoj.
- 0f844a2: Comments: edits are limited to 20 per 5 minutes per user, and a page lists at most 100 replies per thread (`truncatedThreads` names the threads cut).
- 4af72ac: Render: the raw-HTML math scan runs in linear time, and statement iframes are always sandboxed with `allow` limited to `fullscreen`.

## 2.5.0

### Minor Changes

- 5c84fa7: Add `GET /api/internal/problems/{code}/best-submissions`: each user's best submission on a problem, ranked by points, time, memory and date.
- 119b776: Contest list rows and the contest detail now carry `organizations` (slug and name) for the organizations an organization-private contest is restricted to.
- dac4ed3: Submission stats: `verdictsToday`, today's judged submissions counted by result (one aggregate over the `judgedDate` index, cached with the other figures).

### Patch Changes

- b3af799: Test: a moderator's hide on a problem page answers the hidden comment with `hiddenBy`, and the page listing still returns it to them flagged hidden.
- 89978b2: Deploy hardening: memory caps on the api and bridge units, nginx cannot read problem/user/contest data or the PDF cache, port 80 no longer redirects to the client-supplied Host, the CSP script hash matches index.html, and qhhoj-deploy pins PATH.

## 2.4.0

### Minor Changes

- cb1885c: Comments: Markdown preview, delete (author or moderator, placeholder kept), reports with a moderator queue, hidden comments listed to moderators with who hid them, `postBlock` reason and `pageLocked` on the page listing, comment location for `#comment-<id>` links, and a stable per-page `number`.

## 2.3.1

### Patch Changes

- bd5d4de: Remove the finished old-site migration tooling: the migrator app, `qhhoj-migrate`, the worker `migration-recompute` job, the legacy fixtures and the MariaDB test dependency.

## 2.3.0

### Minor Changes

- 262ce35: Polygon integration: admin settings `polygon.apiKey`, `polygon.apiSecret` (encrypted), `polygon.accountName`; `GET /polygon/status`, `POST /polygon/test`, `GET /polygon/problems`, `POST /polygon/problems/{polygonId}/import`; `GET|PATCH|DELETE /problems/{code}/polygon` and `POST /problems/{code}/polygon/sync`; a 10-minute auto-sync worker job. Import job status gains `step` (queued, downloading, statements, tests, done, failed) and `progress`.
- cbe4f79: Every user reference (`UserSummaryResponse`), the session user, balloon teams, contest participations and the staff user list carry `rating` (null when unrated), so clients colour names by tier.
- a783f97: removed the unused navigation bar admin
- 0192eef: Submission list items carry `problem.points`, the problem's max points (the denominator of a score).

### Patch Changes

- 8a09f53: API reference: summaries and descriptions for accounts, users, site, sync, short-link, notification and home endpoints.
- dce495e: API reference: summaries and descriptions for contests, organizations, blog, comments and tickets endpoints.
- 746448e: API reference: summaries and descriptions for problems, submissions, judging, judges, similarity and tags endpoints.
- e8c244b: `GET /home` `counts.problems` counts every live problem (archive size), not only public ones.
- 5c6f092: frontend deploy keeps the last 14 days of the kept releases' hashed assets in the new release, so open tabs on an older build no longer 404 on lazy chunks
- 24ce416: Problem search matches substrings of the code and titles (every word, accent-insensitive) instead of whole words.
- 9627284: `GET /users` accepts `sort=contributionPoints` (descending, ties share a rank, same as the other boards).

## 2.2.0

### Minor Changes

- 5b7563b: `GET /api/docs`: browsable API reference (Scalar) rendering `/api/internal/openapi.json`; the bundle is served from the api itself, no third-party script or font.

### Patch Changes

- fbf7f46: security: the public submission feed and the public solved/pp-breakdown pages leave out contest submissions the anonymous submission list hides (running, frozen, hidden-board or private contests).
- 1cf9799: Backend fixes from the site review:

  - Organizations: a direct join honours `slots` (409 `organization_full`); an approval decides the request before adding the member, so a concurrent rejection never leaves a member.
  - Blog: `summary` and `ogImage` need `judge.edit_all_post` to be set or changed.
  - Contests: editors and testers joining an ended contest spectate instead of becoming virtual contestants.
  - Auth: the session offers WebAuthn only when the user has a stored key (a legacy flag alone no longer locks the user out); staff with `judge.ban_user` can `POST /users/:username/reset-two-factor` (audit-logged, signs the user out); the password-reset and activation-resend email budgets ignore surrounding spaces; password reset and activation resend answer 503 `mail_unavailable` while SMTP is not configured.
  - Judging: a run still held by a judge past a deadline (`runMarginMs` + time limit x `runCaseBudget`) is aborted and requeued once, then IE; a queued submission pinned to a judge that has been absent for `pinFallbackMs` falls back to any judge.
  - Problems: `PATCH` with `date: null` clears the publish date.

## 2.1.0

### Minor Changes

- 368727a: Continuous deployment: a release tag builds the image, pushes it to GHCR and deploys it through `qhhoj-deploy` after CI passes; the `deploy` workflow also rebuilds and deploys any ref by hand. A running contest defers the restart unless forced.
- 66061ba: Container image (`Containerfile`): api, bridge, worker and migrator in one image selected by `APP`, with Chromium, pandoc 3.1.3 and prlimit; runs as uid 987.
- 2c32656: `GET /api/internal/problems/random`: the code of one random visible problem matching the list filters (404 `no_problem` when none). `random` is now a reserved problem code.
- 67fb537: Unlimited quota promotion: organizations imported from the old site get `quotaUnlimited`, which lifts the credit and storage limits (usage is still metered); usage responses carry `unlimited` and staff can end it through `PATCH /organizations/:slug/quota`.

### Patch Changes

- 9fc1b63: Deploys defer (exit 75) while a migration or another deploy holds the lock, and only for contests ending within 24 h; a failed deploy resets systemd start limits, health-checks the restored version, and the frontend check is file-only until nginx serves v2. A resumed go-live keeps its pre-start dump, and the maintenance and preview pages keep the security headers.
- f7a02ad: Runbook: container install, CD, and the freeze-and-iterate migration week (qhhoj-migrate).
- 8e8b403: install-host.sh sets up a host for the container deploy (users, directories, units, sudoers, maintenance page); service uid/gid is 987.
- ee5f8e7: Migration tooling: `qhhoj-migrate snapshot` takes a frozen, read-only copy of the old site's database and files into the migration work dir.
- 3473f9a: Migrator no longer imports the legacy blog; comments, comment votes and locks on blog pages are skipped and reported.
- 14093f9: Statement rendering matches the old site: quotes, `...` and `--` stay as written; `##Title` without a space is a heading; a code fence right after an HTML line (`<details>`) renders as code; `$…$`/`~…~` inside raw HTML blocks (tables, lines after an `<img>`) render as math; a formula holding a lone backtick run (`~\texttt{``}~`) renders. nginx serves legacy `/martor/` image URLs from `/media/martor/`.
- 5f04366: Math in raw HTML blocks is never looked for inside a quoted attribute value (`<img alt=">$x$">`). A line starting with `#word` (`#include …`) outside a code fence is a heading, as on the old site.
- ab608eb: The base statement language is Vietnamese: `?lang=vi` (now the default) returns the base statement with `translated: true`; `?lang=en` without an English translation returns the Vietnamese base with `translated: false`. PDF cache keys of base statements move from `<code>.en.pdf` to `<code>.vi.pdf` (re-rendered on demand). The migrator drops a legacy `vi` translation identical to the problem's own text.

## 2.0.0

- Rewrite of the Django/MariaDB site as NestJS 11 on Fastify with Mongoose 8 on a MongoDB 8 replica set (UUIDv7 `_id`s), Redis and BullMQ; big-bang cutover, no dual writes.
- `apps/migrator` CLI backfills and verifies MariaDB data in MongoDB; Django permission codenames and `pbkdf2_sha256`/`pbkdf2_sha1` hashes are kept (rehashed on login).
- Auth: Redis sessions keyed by `sha256(cookie)`, `X-CSRF-Token` plus `Origin` check on unsafe methods, Bearer API tokens, Have I Been Pwned password check.
- `apps/bridge` is the judge server speaking gRPC `qhhoj.judge.v1` (contract vendored from `judge-v2` into `libs/judge-proto`) to the Rust judge `judge-v2`; the DMOJ protocol and judge-server are gone. `apps/worker` runs BullMQ jobs (PDF render, Polygon import, rescoring, ratings, code similarity, and others).
- Runtime configuration is split: env holds infrastructure and secrets, everything else is an admin setting (`/api/internal/admin/settings`); the OpenAPI document is committed as `openapi.json`.
- Removed: legacy `/api/v2`, integer-id URLs and legacy API tokens, IP auth, `atcoder` and `ecoo` contest formats, clarifications.

### Judging and bridge

- Judges connect over gRPC `qhhoj.judge.v1`: TLS unless the port is loopback, `x-judge-name`/`x-judge-key` metadata checked before any message; runs resume after a reconnect within a 30 s grace and a bridge start no longer requeues P/G rows.
- Link limits: one connection and one handshake per judge, an idle connection closes after 15 s, block, key rotation or forced disconnect ends every session of the judge, an address with 20 failed key checks a minute is refused and logged.
- An abort handled after a judge's stream died sticks: a resumed run is aborted after the Welcome, or ends AB when the grace expires; a grace expiry whose write fails is retried at the next expiry.
- A submit with `judgeId` stores the pin (`pinnedJudge`) and keeps it across accept timeouts, resyncs and restarts; a judge loss, RETRY or rejudge clears it.
- Finished submissions carry `effectsDueAt` until the graded job applied the effects; the worker's effects sweep re-applies rows still due after 2 minutes, so a bridge crash between verdict and job no longer leaves a scoreboard stale.
- Operational logs for connects and disconnects, RETRY reasons, grace holds, accept timeouts and sockets that close before authenticating; server-side failures name submission, generation and seq.
- `FetchSource` closes the file handle only after the stream closes; the shared Redis client closes last on shutdown.
- Migrator: `prune-languages --keep KEY,... [--dry-run]` removes languages no judge runs from problems and disables the row (rows are kept, past submissions keep their language; refuses a keep list with no runtime language or an unknown key); `stamp-data-versions [--root DIR] [--dry-run]` writes `<code>/.data-version` (never lowers) and lists symlinked problems; `count-data-shapes` reports bridged checkers and exits 1 when a Pascal or Java checker needs a testlib judge-v2 does not ship.
- The DMOJ dev judge (`judge:up`/`judge:down`) is removed; the local judge is judge-v2 (`judge:v2:up`).

### Problems

- Soft delete: `DELETE /problems/:code` (confirm by code; `judge.delete_problem` plus edit rights; 409 `problem_in_contest`), `POST /problems/:code/restore`, `GET /problems/deleted` (with `daysLeft`), superuser `POST /problems/:code/purge-now`. Deleted problems vanish from lists, search, detail (404) and contests; their codes stay reserved (`deleted`, `meta`, `imports` are refused as new codes). Delete and restore recompute solver counters through the `problem-solvers-recompute` job.
- Daily `problem-purge` job (03:30): after `problem.deleteGraceDays` (default 30) a problem loses its data directory, PDFs, packages, uploads, comments and revisions and becomes a tombstone; submissions are kept. A died purge is finished by the next sweep; a symlinked data directory is refused.
- Submissions of a deleted or purged problem render `problem.isDeleted` for their owner and `judge.view_all_submission` holders, without case detail; rejudge and reject answer 409 `problem_deleted`.
- Package download for editors: `POST /problems/:code/package` queues a build, `GET` serves the zip; the cache is LRU and dropped by PDF and material uploads and code renames.
- A contest save that a delete overtook is refused and undone; delete and restore drop the public feed's cached eligibility; upload deletes refuse a symlink out of `MEDIA_ROOT`.

### Contests

- Rules: `rules` (Markdown, up to 8192 characters) with `rulesHtml` and `rulesRevision` (rises only when the trimmed text changes); `acceptRules` on `register` and `join` (400 `rules_not_accepted`), stored as `rulesAcceptedAt` and `rulesAcceptedRevision`.
- Tag catalogue: `GET /contest-tags` and `POST|PATCH|DELETE` (`judge.change_contest_tag`), colours are theme token keys, at most 100 tags (409 `tag_limit`); editor tags are validated against it (400 `unknown_tag`). `grant-permissions` gives the codename to `judge.edit_all_contest` holders.
- The overview shows each problem's `timeLimit` and `memoryLimit` (null when hidden from the viewer).
- Publishing after the end: `POST /contests/:key/publish-problems` (with `editorials`, `dryRun`; 5 an hour per user, refunded on failure; skip reasons `no_permission`, `organization_private`, `not_found`, `deleted`; 409 `contest_not_ended`). The `publishAfterEnd` switch makes the worker publish for the recorded editor and keep the outcome; clone turns it off.
- Replay: the worker builds a chunked replay (real and ghost events) of an ended, settled contest; `GET /contests/:key/replay` (202 `building`), `POST .../replay/rebuild` (3 an hour, refunded when not queued); rescore rebuilds it; late verdicts queue a rebuild; Redis failures answer 404 `replay_not_ready` or 503 `replay_unavailable`; same-second events keep submission order.
- Ghosts: editors import from CSV (preview, anonymise, 1 MiB cap), list, download (UTF-8 BOM) and delete under `/contests/:key/ghosts`; refused imports list problems in `error.issues[]`.
- Balloons: `balloons` switch and `balloonStaff` fields (clone clears them), `canViewBalloons`; `GET /contests/:key/balloons` and `deliver|undeliver`, derived from live scores, hidden solve times while frozen.
- Submissions export: `GET|POST /contests/:key/export` and `/export/download` (zip of `submissions.csv` and sources, once a day after the end, editors only, formula-safe cells); the problem deleted since keeps its rows, not its sources.
- ICPC event feed: snapshot `GET /api/internal/contests/:key/feed` and stream `GET /api/internal/events/contests/:key/feed` (NDJSON, HTTP Basic feed key; live non-disqualified teams; cut at the freeze until released; 409 `feed_too_large` over 100 000 submissions; two streams per key, closed on revoke). Keys: `GET|POST|DELETE /contests/:key/feed-key` and `/release` (editors, own session, five mints an hour). A shared build failure retries on the next tick; set `TRUST_PROXY` behind nginx.
- `GET /contests/:key/actions` reports `replay`, `export`, `publish` and `autoPublish`.
- Official-contest mode: badge and organization-order changes and organization join, leave and request answer 403 `locked_in_official_contest` (superusers exempt); `GET /site` gains `officialMode` and `officialModeEndsAt`, switching off at the end time.

### Organizations and quota

- Per-organization problem tags, a problem list with tag, archive and search filters, bulk archive and tag actions, the `archived-in` notice, the quota usage dashboard, staff overview and `PATCH /organizations/:slug/quota`.
- Credits: organization-private contests (create, clone, first scoping) and organization problems (create, suggest, clone, test archive upload) spend credits, refunded on failure; uploads past the storage limit are refused; two concurrent scoping edits charge once; `dataBytes` is recorded after every data write, with a one-off `problem-databytes` backfill that enables `quota.enforce = enforce`.
- Admins get one `quota-warning` notification per month and meter at 80%; a limit of 0 reports near and over. A nightly (03:00) usage audit logs `organization.usage.drift` and never changes data.
- OpenAPI: the tag colour enumeration is one `TagColor` schema.

### Tickets and notifications

- Notifications: per-user inbox (list, unread count, mark read, mark all read) with live nudges on `GET /events/user`; contest announcements and decided join requests notify; the fan-out is idempotent and the nightly trim covers every user over the cap; default SSE caps leave 500 slots for submission and ticket streams.
- Tickets notify owner, assignees (or `change_ticket` staff) with one merged row per ticket; detail has a `timeline` (newest 200); `GET /api/internal/tickets/summary` returns `{assignedOpen, awaitingStaff}`; `lastMessageByStaff`; a muted user gets 403 `forbidden` with issue code `muted`.
- Canned replies: up to 100 shared answers at `/api/internal/ticket-canned-replies` (`judge.change_ticket`).

### Integrations

- `/api/internal/integration-clients` (session-only, `judge.manage_integration`): `qhi_` keys shown once, scopes, CIDR allow-list, acting user, optional `expiresAt`, idempotent revoke. `@ServiceOnly()` routes accept only `qhi_` keys (sha256-stored, constant-time, CIDR- and scope-bound); failed keys lock an address out for 10 minutes after 20 tries.
- Sync API v1 `/api/sync/v1/contests/:key`: `PUT` (`?dryRun=true`; `created`, `updated`, `unchanged`), `GET`, `DELETE` (409 `contest_not_deletable`), `PUT .../participants` (never creates users), `GET .../standings`. Contests are hidden and private, owned through `managedBy`; a started contest is 409 `contest_frozen`; another owner's key is 404; the acting user is re-checked on every request; 60 requests a minute per client.
- Short links: `POST/GET/DELETE /api/internal/short-links` and public `GET /s/:code` (302, hit counting); `judge.manage_short_link` holders choose code and expiry; a past expiry is 400.

### Fixes

- Every 4xx refusal carries `error.issues[]` (including auth guard, permissions and rate limiter); an oversized body answers 413 `payload_too_large`.
- A failed final-judge job removal still schedules the new job; a failing effects repair is logged once an hour.
