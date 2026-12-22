# Working in this repository

Read `README.md` for the parts and how a submission travels. This file holds what the code does not show.

## Checks

```sh
npm run typecheck && npm run lint && npm run test:unit && npm run test:openapi
TEST_REDIS_URL=redis://127.0.0.1:6379/15 npm run test:db -- --runTestsByPath <spec>...   # flushes that database
npm run openapi:emit                      # after any change to a route, DTO or enum; commit openapi.json
```

- A pull request does not run the database tests (`*.db.spec.ts`, `*.e2e-spec.ts`). Run the ones that your change touches.
- Every pull request adds a `.changeset/*.md`. For CI or docs only: `npx changeset --empty`.
- This repository is public. Describe a security fix by its behaviour, not by how to abuse the old code.

## Rules that a test will not catch

**Deploys and jobs**
- A deploy builds indexes and runs migrations while the old release still serves. Schema and data changes must stay readable
  by the old code. A unique index over duplicate rows fails the deploy.
- A queued job outlives a restart. Never change its queue, name, id or payload shape; add a new one.
- A release ships only the image. Changes under `deploy/` reach the host by hand (`deploy/RUNBOOK.md`).
- A new required environment variable must be on the host before the deploy.

**Judging**
- Exactly one bridge runs. Its queue lives in memory and MongoDB is the truth.
- Every write that finishes a submission also sets `effectsDue()`. Without it, a lost job never updates points and boards.
- Change test data only inside `withDataWrite`. Judges cache data by the stamp that it writes last.
- A new `init.yml` key needs a feature in `requiredJudgeFeatures`, or an old judge gets a problem that it cannot grade.
- `libs/judge-proto/proto` is a copy from judge-v2 (`npm run judge-proto:sync`). judge-v2 holds a copy of
  `libs/problems/src/judge-contract/fixtures`. Change the owner first, then copy.

**Access**
- A new list, count or source view of submissions applies `hiddenSubmissionContests` and `problemRowsOf`, or it leaks contest
  work.
- Methods of `ProblemsRepository` that take an id also find deleted problems. Resolve the problem through a finder first.
- To revoke access, use `revokeCredentials` and clear `apiTokenHash`. Ban only through `AccountBans`.
- A route accepts API tokens unless it is `@SessionOnly()`. Mark routes for credentials, personal data and bulk or destructive
  work.
- A setting that holds a secret or an outgoing address belongs in `superuser-only.ts`.
- A route with a secret in its path belongs in `CREDENTIAL_ROUTES`, or the activity log stores the secret.
- `MEDIA_ROOT` is public. No other data folder may be inside it.

**Contests and problems**
- A contest field that changes scores joins `SCORING_CONTEST_FIELDS`. One that needs a permission joins `GATED_FIELDS`.
- Read official mode only through `official-mode.ts`, because the mode has an end date.
- Writes that bypass `save` and `updateOne` by `_id` must run `SETUP_REFRESH_PIPELINE`.

**Traps**
- `.map()` over a hydrated UUID array gives raw buffers. Pass each one through `uuidStr`.
- The formula limits call an internal function of KaTeX. Check `libs/render/src/math.ts` before you update it.
- After a change to `deploy/nginx/qhhoj.conf`, run `make-staging.sh`. The hash in its `script-src` belongs to the frontend.

## Style

- Controllers speak HTTP, services hold the rules, repositories hold every database query. A large feature is split into
  folders by job (`contests/ranking`, `contests/editing`), each with its own three.
- A module uses another one only through that module's `exports`.
- What two processes need goes into `libs/`. Everything else stays in its app.
- When two writes belong together, use a transaction, or order them so that a crash between them is repaired later. Say which
  in one line.
- A comment gives the reason that the code cannot show, in two short lines at most. No history, no issue numbers, no links to
  docs.
- Test behaviour, next to the code. A bug fix comes with the test that failed before it.

## Words

- **Claim:** the bridge moves a submission from `QU` to `P` and raises its generation.
- **Generation:** the number of one judging of a submission. Building tests on a judge is "test generation", which is unrelated.
- **Requeue:** back to `QU` after a judge failure. A **rejudge** is started by staff.
- **Effects:** points, statistics and rankings, always recomputed, never added up.
- **Sweep:** a repeated job that repairs lost work.
- **`PD`:** a submission that waits, unjudged, until a "final submission" contest ends.
- **`code`** is the public id of a problem, **`key`** of a contest.
