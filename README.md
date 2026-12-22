# QHHOJ backend

The API, the background jobs and the judge bridge of [qhhoj.com](https://qhhoj.com), an online judge: people solve
programming problems and join contests, and separate judge machines run and grade their code.

The web interface is [frontend-v2](https://github.com/qhhoj/frontend-v2). The grader is
[judge-v2](https://github.com/qhhoj/judge-v2).

## How it fits together

```mermaid
flowchart LR
  browser[Browser] -->|HTTP and live events| api
  api & worker & bridge --- mongo[(MongoDB)]
  api & worker & bridge --- redis[(Redis)]
  bridge ---|gRPC| judge[Judge machines]
```

| Process | Code | What it does |
| --- | --- | --- |
| api | `apps/api` | Answers HTTP requests and streams live events. One folder per feature in `src/modules` |
| worker | `apps/worker` | Runs background jobs. One folder per job in `src/jobs`; one-off data changes in `src/migrations` |
| bridge | `apps/bridge` | Hands submissions to the judges and stores their results. Exactly one instance runs |

MongoDB holds the truth. Redis holds sessions, caches, job queues and the messages between the processes. Repeated "sweep"
jobs repair from MongoDB what a lost message left undone.

**One submission:**

1. The api stores it with status `QU` and tells the bridge through the Redis stream `bridge:commands`.
2. The bridge claims it (`QU` to `P`), picks a judge that can grade it and sends the work over gRPC.
3. The bridge writes each result and publishes the progress. The api passes it on to the browser.
4. After the final verdict, the worker recomputes points, statistics and scoreboards.

Code that two processes share lives in `libs/`:

| Library | Holds |
| --- | --- |
| `common` | Environment, Redis, queues, storage, errors, rate limits |
| `database` | Mongoose schemas and indexes |
| `auth` | Sessions, passwords, permissions, users |
| `problems`, `contests`, `community` | The rules of each area: access, scoring formats, ratings, points |
| `judging`, `judge-proto` | The path of a submission, and the protocol shared with judge-v2 |
| `render` | Markdown and math to safe HTML |
| `settings` | Settings that an admin changes while the site runs (`registry.ts` lists them) |

## Run it locally

You need Node 22 with npm 10, Docker for the services, and `python3`, `make` and `g++` for one native package.

```sh
npm ci
docker compose up -d mongo redis mailpit
cp .env.example .env                      # fill the three secrets: openssl rand -hex 32
set -a; . ./.env; set +a                  # the apps read the environment, not the file
npm run migrate
NODE_ENV=development npm run seed:e2e     # demo users, problems and contests
npm run start:dev                         # api on :3000; also start:worker and start:bridge
```

The API reference is at `http://localhost:3000/api/docs`. The worker also needs pandoc 3 (the official static build) and
Chromium to make PDFs.

`npm run stack:up` starts everything at once, with a fake judge and the frontend from `../frontend-v2`.

## Test

| Command | Runs | Needs |
| --- | --- | --- |
| `npm run test:unit` | `*.spec.ts` | nothing |
| `npm run test:db` | `*.db.spec.ts` and `*.e2e-spec.ts` | Redis at `TEST_REDIS_URL`; MongoDB starts by itself |
| `npm run test:openapi` | `openapi.json` against the code | nothing |
| `npm run prepush` | quick checks: changeset, lint of the changed files, `openapi.json` | nothing |

A pull request runs the checks that need no services. The database tests run on `main`, before each deploy.

## Release

Every pull request adds a changeset (`npm run changeset`). Merging to `main` deploys nothing: it updates a "version packages"
pull request, and merging that one tags a version and deploys it. Production is described in
[deploy/RUNBOOK.md](deploy/RUNBOOK.md).

## License

See [LICENSE](LICENSE) and [NOTICE](NOTICE).
