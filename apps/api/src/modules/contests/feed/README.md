# Event feed

One contest as an ICPC-style event feed, for resolver tools. Sign in with HTTP Basic: user `feed`, password the contest's feed
key. An editor of the contest creates the key; it is shown once and expires after 14 days, or 1 to 30 if you choose.

| Route | Answer |
| --- | --- |
| `GET /api/internal/contests/:key/feed` | NDJSON snapshot |
| `GET /api/internal/events/contests/:key/feed` | NDJSON stream: the snapshot, then new events |

Each line is `{"type", "id", "data", "token"}`. An event refers only to ids that appeared in an earlier line. Teams are the live
participants who are not disqualified, and contest times count from a team's own start.

A key in the default mode, `frozen-until-release`, hides every submission after the freeze until an editor releases it or lifts the
freeze. A key in `live` mode hides nothing.

`libs/contests/src/feed-events.ts` maps our verdicts to judgement types: `SC` is sent as `WA` and `IR` as `RTE`. An internal error or
an aborted run gets no judgement. Only `CE` does not count as a try.
