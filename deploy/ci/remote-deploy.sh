#!/usr/bin/env bash
# remote-deploy.sh <qhhoj-deploy args...>: runs qhhoj-deploy on the production host, as the user `deploy`.
# Exit 75 means "not now": a contest, a migration or another deploy is running. The script then tries again, RETRY_MAX
# times. REGISTRY_TOKEN goes over the standard input of ssh, because arguments are visible in the process list.
set -uo pipefail
interval="${RETRY_INTERVAL:-600}" max="${RETRY_MAX:-36}" slack=30
out="$(mktemp)"; trap 'rm -f "$out"' EXIT
# Keepalives: the helper's index build can print nothing for many minutes, and an idle link must not drop it.
ssh_opts=(-o ServerAliveInterval=60 -o ServerAliveCountMax=10)
run_once() { # <qhhoj-deploy args...>
  if [ -n "${REGISTRY_TOKEN:-}" ]; then
    printf '%s\n' "$REGISTRY_TOKEN" | ssh "${ssh_opts[@]}" "deploy@${DEPLOY_HOST:?DEPLOY_HOST}" sudo /usr/local/sbin/qhhoj-deploy "$@" --token-stdin
  else
    ssh "${ssh_opts[@]}" "deploy@${DEPLOY_HOST:?DEPLOY_HOST}" sudo /usr/local/sbin/qhhoj-deploy "$@"
  fi
}
retry_delay() { # seconds to wait: until the contest named in the last output ends (+slack), within [slack, interval]
  local end delay
  end="$(sed -n 's/.*retry after \([0-9T:.Z-]*\).*/\1/p' "$out" | tail -1)"
  if [ -z "$end" ] || ! delay="$(date -d "$end" +%s 2>/dev/null)"; then echo "$interval"; return; fi
  delay=$(( delay - $(date +%s) + slack ))
  [ "$delay" -ge "$slack" ] || delay=$slack
  [ "$delay" -le "$interval" ] || delay=$interval
  echo "$delay"
}
for attempt in $(seq "$max"); do
  run_once "$@" | tee "$out"
  code=${PIPESTATUS[0]}
  [ "$code" = 75 ] || exit "$code"
  delay="$(retry_delay)"
  echo "deferred (attempt $attempt/$max); retrying in ${delay}s"
  sleep "$delay"
done
echo "still deferred after $max attempts" >&2
exit 75
