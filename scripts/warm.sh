#!/usr/bin/env bash
# After a deploy or a start: request the main pages once so nobody waits for a first load. Prints each time in seconds.
#   scripts/warm.sh [projectId]
P="${1:-605fed3e-57d5-46b4-914f-0ba58d8cf91f}"
for u in /login / /projects "/projects/$P" "/projects/$P/policy" "/projects/$P/policy/review" "/projects/$P/tasks" /templates; do
  printf '%-60s %s\n' "console $u" "$(curl -s -o /dev/null -w '%{http_code} %{time_total}' "http://localhost:3100$u")"
done
for u in / /sign-in /home; do
  printf '%-60s %s\n' "sme $u" "$(curl -s -o /dev/null -w '%{http_code} %{time_total}' "http://localhost:3101$u")"
done
# The post-deploy smoke check (health, and the database client against every column).
bash "$(dirname "$0")/post-deploy-check.sh"
