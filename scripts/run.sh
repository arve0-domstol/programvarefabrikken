#!/usr/bin/env bash
# run.sh — provisioner og start sbx-sandkassen for programvarefabrikken.
#
# Idempotent: sandkassen opprettes bare hvis mangler, og nettverkspolicyer
# legges bare til når en sjekk viser at verten er blokkert. Koden i repoet
# kopieres inn og bygges på nytt ved hver kjøring.
#
# Usage:
#   bash scripts/run.sh             # kopier koden, bygg og start serveren i forgrunnen
#   bash scripts/run.sh --bg        # ... og start serveren vedlege (nohup)
#   bash scripts/run.sh --setup     # bare provisioner — start ikkje tenesta
#   bash scripts/run.sh --stop      # stopp tenesta (og keepalive-øka)
#   bash scripts/run.sh --force     # tøm prosjektmappa i sandkassen og bygg alt heilt frå nytt
set -euo pipefail

HER=$(cd "$(dirname "$0")/.." && pwd)
SANDBOX="programvarefabrikken"
REMOTE="/home/agent/programvarefabrikken"
ENV_FILE="${SBX_ENV_FILE:-$HER/.env}"

RUN=1
STOPP=0
SETUP=0
FORCE=0
BG=0
for arg in "$@"; do
	case "$arg" in
		--bg) BG=1 ;;
		--setup) SETUP=1; RUN=0 ;;
		--stop) STOPP=1 ;;
		--force) FORCE=1 ;;
		*)
			echo "Ukjent argument: $arg (bruk --setup, --stop, --bg eller --force)" >&2
			exit 1
			;;
	esac
done
if [ "$STOPP" = 1 ] && { [ "$SETUP" = 1 ] || [ "$FORCE" = 1 ] || [ "$BG" = 1 ]; }; then
	echo "FEIL: --stop kan ikkje kombinerast med --setup, --force eller --bg" >&2
	exit 1
fi

command -v sbx >/dev/null || { echo "FEIL: sbx CLI ikkje funne på verts" >&2; exit 1; }
sbx ls >/dev/null 2>&1 || { echo "FEIL: sbx daemon svarar ikkje — er Docker oppe?" >&2; exit 1; }
[ -f "$HER/package.json" ] || { echo "FEIL: køyrer ikkje i prosjektroten?" >&2; exit 1; }

if [ "$STOPP" = 1 ]; then
	echo "== Stoppar tenesta =="
	if ! sbx ls 2>/dev/null | awk 'NR>1 {print $1}' | grep -qx "$SANDBOX"; then
		echo "ok: sandkasse $SANDBOX finst ikkje — ingenting å stoppe"
		exit 0
	fi
	# Ankra på dollar — elles dreper pkill eigne shellsidor.
	sbx exec "$SANDBOX" -- bash -c 'pkill -f "dist/index\.js$" 2>/dev/null && echo "ok: server stoppa" || echo "ok: ingen server køyrde frå før"'
	# Steng og holdalive-økene på vertsmaskina, elles held dei sandkassen opne.
	BEKEEPALIVE=$(pgrep -f "sbx exec $SANDBOX -- sleep" || true)
	if [ -n "$BEKEEPALIVE" ]; then
		# shellcheck disable=SC2086
		kill $BEKEEPALIVE 2>/dev/null || true
		echo "ok: keepalive-økt stengt — sandkassen stoppar automatisk om ~30 s"
	else
		echo "ok: ingen keepalive-økt funnen på verten"
	fi
	exit 0
fi

echo "== 1. Sandkasse =="
if sbx ls 2>/dev/null | awk 'NR>1 {print $1}' | grep -qx "$SANDBOX"; then
	echo "ok: sandkasse $SANDBOX finst frå før — tek vare på han"
else
	sbx create shell --name "$SANDBOX" --no-input
	echo "ok: sandkasse $SANDBOX oppretta"
fi

echo "== 2. Nettverkspolicy — berre det som trengst =="
# idempotent: sjekk kvart vertsnavn mot policy-authorizaren, legg berre til som manglar.
sjekk_tilgang() { # $1 = vertsnavn; true om tillate
	sbx policy check network --json --sandbox "$SANDBOX" "$1" 2>/dev/null |
		python3 -c 'import json,sys; sys.exit(0 if json.load(sys.stdin).get("allowed") else 1)'
}
LEGGE_TIL=()
for vert in \
	"api.slack.com" "wss-primary.slack.com" "files.slack.com" \
	"github.com" "api.github.com" "objects.githubusercontent.com" "codeload.github.com" \
	"api.atlassian.com" \
	"registry.npmjs.org" "mise.jdx.dev"; do
	if sjekk_tilgang "$vert"; then
		echo "ok: $vert alt tillate"
	else
		LEGGE_TIL+=("$vert")
	fi
done
if [ "${#LEGGE_TIL[@]}" -gt 0 ]; then
	# Merk: denne sbx-versjonen tek berre éin ressurs per call.
	for vert in "${LEGGE_TIL[@]}"; do
		sbx policy allow network "$vert" --sandbox "$SANDBOX" >/dev/null
		echo "ok: adderte policy for $vert"
	done
else
	echo "ok: ingen policyendarer å legge til"
fi
# Wildcard-reglar for subdomene (slack/github/atlassian) — kan ikkje sjekkast
# direkte, men er trygge å ha: dei dekker berre domena vi uansett treng.
for glob in "*.slack.com" "*.github.com" "*.atlassian.com"; do
	sbx policy allow network --sandbox "$SANDBOX" "$glob" >/dev/null 2>&1 && echo "ok: policy $glob" || echo "ok: $glob finst frå før"
done

echo "== 2b. GitHub-secret (proxyen står for auth mot github.com) =="
if sbx secret ls 2>/dev/null | awk -v s="$SANDBOX" '$1 == s && $2 == "service" && $3 == "github" { f = 1 } END { exit !f }'; then
	echo "ok: github-secret er allereie sett for $SANDBOX"
else
	# Les token frå .env på vert (eller GH_TOKEN) — aldri fra kommandolinja til
	# sandkassen. Merk: -t gjer verdien synleg i vertsens prosessliste ei kort
	# stund; vertsmaskinen er fortrolig her — hemmelegheita er utanfor sandkassen.
	GHTOKEN=""
	if [ -f "$ENV_FILE" ]; then
		GHTOKEN="$(sed -n 's/^GITHUB_TOKEN=//p' "$ENV_FILE" | head -1)"
	fi
	[ -n "$GHTOKEN" ] || GHTOKEN="${GH_TOKEN:-}"
	[ -n "$GHTOKEN" ] || {
		echo "FEIL: ingen github-secret for $SANDBOX, og ingen GITHUB_TOKEN i $ENV_FILE eller GH_TOKEN-miljø." >&2
		echo "      Sett token med: sbx secret set github --sandbox $SANDBOX (interaktiv)" >&2
		exit 1
	}
	sbx secret set github --sandbox "$SANDBOX" -t "$GHTOKEN" >/dev/null 2>&1 && \
		echo "ok: github-secret sett og skåret til $SANDBOX (lagra i verts sin nøkkelring)" || {
		echo "FEIL: klarte ikkje å setje github-secret" >&2; exit 1;
	}
fi

echo "== 2c. Slack-secrets (custom secrets: proxyen byter plasshaldarar mot ekte token) =="
SLACK_OK=1
for navn in SLACK_BOT_TOKEN SLACK_APP_TOKEN; do
	sbx secret ls 2>/dev/null | grep -q "$navn" || SLACK_OK=0
done
if [ "$SLACK_OK" != 1 ]; then
	for navn in SLACK_BOT_TOKEN SLACK_APP_TOKEN; do
		VERDI=""
		if [ -f "$ENV_FILE" ]; then
			VERDI="$(sed -n "s/^$navn=//p" "$ENV_FILE" | head -1)"
		fi
		[ -n "$VERDI" ] || {
			echo "FEIL: ingen $navn-secret for $SANDBOX, og ingen $navn i $ENV_FILE." >&2
			echo "      Sett med: sbx secret set-custom --sandbox $SANDBOX --host slack.com --host '*.slack.com' --env $navn --value-stdin" >&2
			exit 1
		}
		printf '%s' "$VERDI" | sbx secret set-custom --sandbox "$SANDBOX" \
			--host slack.com --host "*.slack.com" --env "$navn" --value-stdin >/dev/null 2>&1 && \
			echo "ok: $navn lagd som custom-secret (plasshaldar i sandkassen)" || {
			echo "FEIL: klarte ikkje å setje $navn custom-secret" >&2; exit 1;
		}
	done
else
	echo "ok: Slack-custom-secrets er allereie sett for $SANDBOX"
fi

echo "== 2d. Jira-secret (custom secret for api.atlassian.com) =="
# Ekte Jira-token (ATATT…, Basic auth) lagras på verten og byttes inn av
# proxyen. Sandkassen ser berre plasshaldaren sbxJiraProxyToken0 (base64).
JIRA_OK=1
sbx secret ls 2>/dev/null | grep -q "JIRA_API_TOKEN_STUB" || JIRA_OK=0
if [ "$JIRA_OK" != 1 ]; then
	[ -f "$ENV_FILE" ] || {
		echo "FEIL: manglar $ENV_FILE — kopier .env.example og fyll inn tokens" >&2; exit 1;
	}
	JIRA_TOKEN="$(sed -n 's/^JIRA_API_TOKEN=//p' "$ENV_FILE" | head -1)"
	[ -n "$JIRA_TOKEN" ] || {
		echo "FEIL: JIRA_API_TOKEN ikkje sett i $ENV_FILE (finn token på https://id.atlassian.com/manage-profile/security/api-tokens)" >&2
		exit 1
	}
	# Plasshaldaren: ATATT-prefiks + stub slik at base64(epost:token) kan
	# delast i base64(epost:) + base64(stub-delen). Sjå src/jira.ts.
	printf '%s' "$JIRA_TOKEN" | sbx secret set-custom --sandbox "$SANDBOX" \
		--host api.atlassian.com --env JIRA_API_TOKEN_STUB --value-stdin >/dev/null 2>&1 && \
		echo "ok: Jira-token lagd som custom-secret (plasshaldar i sandkassen)" || {
		echo "FEIL: klarte ikkje å setje Jira custom-secret" >&2; exit 1;
	}
else
	echo "ok: Jira-custom-secret er allereie sett for $SANDBOX"
fi

echo "== 3. Kopier kode inn i sandkassen =="
if [ "$FORCE" = 1 ]; then
	# Heilt frå nytt: òg node_modules, dist, loggar og .env.
	sbx exec -u root "$SANDBOX" -- rm -rf "$REMOTE"
	echo "ok: $REMOTE tømt"
fi
sbx exec "$SANDBOX" -- mkdir -p "$REMOTE"
# sbx cp overskriv ikkje eksisterande filer og bevarer vertens UID/GID.
sbx exec -u root "$SANDBOX" -- rm -rf \
	"$REMOTE/mise.toml" "$REMOTE/package.json" "$REMOTE/package-lock.json" \
	"$REMOTE/tsconfig.json" "$REMOTE/src" "$REMOTE/dist" "$REMOTE/prompt" \
	"$REMOTE/pi-config" "$REMOTE/scripts" "$REMOTE/policy" "$REMOTE/.env"
for fil in mise.toml package.json package-lock.json tsconfig.json src prompt pi-config scripts policy; do
	sbx cp "$HER/$fil" "$SANDBOX:$REMOTE/$fil"
done
echo "ok: kode frå repoet kopiert til $REMOTE"
if [ -f "$ENV_FILE" ]; then
	sbx cp "$ENV_FILE" "$SANDBOX:$REMOTE/.env"
	echo "ok: $ENV_FILE kopiert til $REMOTE/.env"
	# Tryggleik i djupna: tokens skal Aldri ligge i sandkassen sin .env
	# (GitHub-auth står i proxyen via service-secret; Slack/Jira via custom
	# secrets med plasshaldarar). Fjern radene om dei finst.
	sbx exec "$SANDBOX" -- bash -c "grep -qE '^(GITHUB_TOKEN|SLACK_BOT_TOKEN|SLACK_APP_TOKEN|SLACK_SIGNING_SECRET|JIRA_API_TOKEN)=' '$REMOTE/.env' 2>/dev/null && sed -i -E '/^(GITHUB_TOKEN|SLACK_BOT_TOKEN|SLACK_APP_TOKEN|SLACK_SIGNING_SECRET|JIRA_API_TOKEN)=/d' '$REMOTE/.env' && echo 'ok: tokens fjerna frå sandkassen sin .env' || true"
	# Berre agenten treng å lese den token-rensa fila; ho skal ikkje vere skrivbar.
	sbx exec -u root "$SANDBOX" -- chown root:agent "$REMOTE/.env" 2>/dev/null || true
	sbx exec -u root "$SANDBOX" -- chmod 640 "$REMOTE/.env"
else
	echo "ADVARSEL: ingen $ENV_FILE — server kan ikkje starte før secrets er på plass"
fi

echo "== 4. Provisioner verktøy og bygg (mise + npm ci + tsc) =="
sbx exec "$SANDBOX" -- bash -c "
	set -euo pipefail
	export PATH=\"\$HOME/.local/bin:\$HOME/.local/share/mise/shims:\$PATH\"
	command -v mise >/dev/null || curl -sf https://mise.jdx.dev/install.sh | sh
	cd '$REMOTE'
	mise trust -y >/dev/null 2>&1 || true
	mise use -g node@22 >/dev/null
	mise install
	npm ci --no-audit --no-fund
	npm run build
"
# sbx cp bevarer vertens UID/GID; agenten må eie pi-config for å lese
# models.json og opprette auth.json.
sbx exec -u root "$SANDBOX" -- chown -R agent:agent "$REMOTE/pi-config"
echo "ok: verktøy og bygg på plass"

echo "== 5. Verifiser inne i sandkassen =="
sbx exec "$SANDBOX" -- bash -c '
	export PATH="$HOME/.local/share/mise/shims:$PATH"
	cd "'"$REMOTE"'"
	echo "node: $(node --version)"
	test -f "'"$REMOTE"'/dist/index.js" && echo "bygg:  ok"
	for url in https://api.slack.com https://api.github.com https://api.atlassian.com; do
		kode=$(curl -s -o /dev/null -w "%{http_code}" --max-time 8 "$url" || echo "FEIL")
		echo "$url -> $kode"
	done
'

if [ "$RUN" = 1 ]; then
	[ -f "$ENV_FILE" ] || { echo "FEIL: start av tenest krev $ENV_FILE (kopier .env.example og fyll inn tokens)" >&2; exit 1; }
	if [ "$BG" = 1 ]; then
		echo "== 6. Startar server vedlege i sandkassen (nohup) =="
	else
		echo "== 6. Startar server (Ctrl-C stoppar) =="
	fi
	# .env blir IKKJE sourcet i shellet: node les sjølv fila med --env-file.
	# Sandkassen held ikkje ekte tokens: GitHub-auth står i proxyen (steg 2b),
	# Slack og Jira via custom secrets med plasshaldarar (steg 2c/2d) som
	# eksporterast her — dei er ikkje hemmelege.
	PASS_BOT="$(sbx secret ls 2>/dev/null | awk '/SLACK_BOT_TOKEN/ { for (i=1; i<=NF; i++) if ($i ~ /^sbx-cs-/) { print $i; exit } }')"
	PASS_APP="$(sbx secret ls 2>/dev/null | awk '/SLACK_APP_TOKEN/ { for (i=1; i<=NF; i++) if ($i ~ /^sbx-cs-/) { print $i; exit } }')"
	PASS_JIRA="$(sbx secret ls 2>/dev/null | awk '/JIRA_API_TOKEN_STUB/ { for (i=1; i<=NF; i++) if ($i ~ /^sbx-cs-/) { print $i; exit } }')"
	[ -n "$PASS_BOT" ] && [ -n "$PASS_APP" ] || {
		echo "FEIL: fann ikkje plasshaldarar for Slack i 'sbx secret ls' — køyr steg 2c først." >&2
		exit 1; }
	[ -n "$PASS_JIRA" ] || {
		echo "FEIL: fann ikkje plasshaldar for Jira i 'sbx secret ls' — køyr steg 2d først." >&2
		exit 1; }
	if [ "$BG" = 1 ]; then
		# sbx auto-stoppar sandkassen 30 s etter at siste økt er fråkopla, og
		# exec-økti kan ikkje koplast frå. Difor held vi ei keepalive-økt open
		# i bakgrunnen på vertsmaskina slik at runtime ikkje stenger sandkassen.
		nohup sbx exec "$SANDBOX" -- sleep 2592000 >/dev/null 2>&1 &
		KEEPALIVE_PID=$!
		sleep 2
		sbx exec "$SANDBOX" -- bash -c "
			set -euo pipefail
			export PATH=\"\$HOME/.local/share/mise/shims:\$PATH\"
			cd '$REMOTE'
			# Plasshaldarar (ikkje hemmelege): proxyen byter dei mot ekte token.
			export SLACK_BOT_TOKEN='$PASS_BOT'
			export SLACK_APP_TOKEN='$PASS_APP'
			export JIRA_API_TOKEN_STUB='$PASS_JIRA'
			# Ankra på dollar — elles dreper pkill eigne shellsidor, sidan
			# kommandolinja deira inneheld same nohup-teksten.
			pkill -f 'dist/index\.js\$' 2>/dev/null || true
			nohup node --env-file=.env dist/index.js >> server.stdout.log 2>&1 &
			echo \"ok: server køyrer med pid \$! — logg: server.stdout.log / server.log\"
		"
		echo "ok: keepalive-økt opne (host-pid $KEEPALIVE_PID) — dreper du ho, stoppar sandkassen etter 30 s"
	else
		sbx exec "$SANDBOX" -- bash -c "
			set -euo pipefail
			export PATH=\"\$HOME/.local/share/mise/shims:\$PATH\"
			cd '$REMOTE'
			export SLACK_BOT_TOKEN='$PASS_BOT'
			export SLACK_APP_TOKEN='$PASS_APP'
			export JIRA_API_TOKEN_STUB='$PASS_JIRA'
			exec node --env-file=.env dist/index.js
		"
	fi
elif [ "$SETUP" = 1 ]; then
	echo ""
	echo "ok: provisionering ferdig (ingen tenest starta). Start med:  bash scripts/run.sh"
fi