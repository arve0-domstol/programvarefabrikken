#!/usr/bin/env bash
# smoke-test.sh — verifikasjon utan Slack/GitHub/Jira/llama.cpp.
#
# 1. typecheck + einings testar
# 2. shell-syntaxsjekk av alle skript
# 3. DRY_RUN-start av serveren: config, logger og wiring initieres utan
#    ekstern I/O.
set -euo pipefail

HER=$(cd "$(dirname "$0")/.." && pwd)
cd "$HER"

echo "== 1. Typecheck =="
npm run typecheck

echo "== 2. Einings testar =="
npm test

echo "== 3. Skript-syntaxsjekk =="
for f in scripts/*.sh; do
  bash -n "$f" && echo "ok: $f"
done

echo "== 4. Bygg =="
npm run build

echo "== 5. DRY_RUN-start (integrasjon utan ekstern I/O) =="
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
DRY_RUN=1 \
  LOG_FILE="$TMP/server.log" \
  SLACK_BOT_TOKEN=dummy-bot \
  SLACK_APP_TOKEN=dummy-app \
  SLACK_KANAL=C0123456789 \
  GITHUB_REPO=test-org/test-repo \
  JIRA_SITE=test.atlassian.net \
  JIRA_LOGIN=test@example.com \
  node dist/index.js
grep -q '"type":"startup"' "$TMP/server.log" && echo "ok: startup-hendelse logget til ndjson"
! grep -q 'dummy' "$TMP/server.log" && echo "ok: token ikkje lekket til logg"

echo "== Smoke-test OK =="