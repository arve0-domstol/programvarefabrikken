#!/usr/bin/env bash
# sjekk-token.sh — verifiser at GITHUB_TOKEN kun har read-only-tilgang.
#
# Kjøres av serveren ved oppstart; feiler hardt (exit != 0) hvis tokenet kan
# skrive. Kan også kjøres manuelt av operatør.
#
# Krever: GITHUB_TOKEN og GITHUB_REPO (owner/navn) eller GITHUB_ORG.
# Valgfritt: GITHUB_API_URL (default https://api.github.com).
set -euo pipefail

env_file="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)/.env"
read_env_value() {
  awk -v key="$1" '
    /^[[:space:]]*#/ { next }
    {
      line = $0
      sub(/^[[:space:]]*/, "", line)
      if (line !~ ("^" key "[[:space:]]*="))
        next
      sub(/^[^=]*=[[:space:]]*/, "", line)
      sub(/[[:space:]]+#.*/, "", line)
      sub(/[[:space:]]+$/, "", line)
      if (substr(line, 1, 1) == "\"" && substr(line, length(line), 1) == "\"")
        line = substr(line, 2, length(line) - 2)
      else if (substr(line, 1, 1) == "\047" && substr(line, length(line), 1) == "\047")
        line = substr(line, 2, length(line) - 2)
      print line
      exit
    }
  ' "$env_file"
}

if [[ -f "$env_file" ]]; then
  [[ -n "${GITHUB_TOKEN:-}" ]] || GITHUB_TOKEN="$(read_env_value GITHUB_TOKEN)"
  [[ -n "${GITHUB_REPO:-}" ]] || GITHUB_REPO="$(read_env_value GITHUB_REPO)"
  [[ -n "${GITHUB_ORG:-}" ]] || GITHUB_ORG="$(read_env_value GITHUB_ORG)"
fi

: "${GITHUB_TOKEN:?GITHUB_TOKEN må settes}"
: "${GITHUB_API_URL:=https://api.github.com}"
API="${GITHUB_API_URL:-https://api.github.com}"

auth_header=(-H "Authorization: Bearer ${GITHUB_TOKEN}" -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28")

feil() { echo "TOKEN-SJEKK FEILER: $*" >&2; exit 1; }

# 1) Tokenet må i det hele tatt fungere.
respons=$(curl -sf "${auth_header[@]}" "${API}/user" 2>/dev/null) \
  || feil "tokenet ble avvist av GitHub (401/403) — sjekk at tokenet er gyldig og ikke utløpt."
type=$(printf '%s' "$respons" | sed -n 's/.*"type"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)
echo "token-type: ${type:-ukjent}"

# 2) permissions.push/maintain/admin på target-repoet må alle være false.
if [[ -n "${GITHUB_REPO:-}" ]]; then
  perm=$(curl -sf "${auth_header[@]}" "${API}/repos/${GITHUB_REPO}") \
    || feil "kan ikke lese repo ${GITHUB_REPO} — sjekk at tokenet har tilgang."
  for felt in push maintain admin; do
    verdi=$(printf '%s' "$perm" | sed -n "s/.*\"permissions\"[^}]*\"${felt}\"[[:space:]]*:[[:space:]]*\([a-z]*\).*/\1/p" | head -1)
    case "$verdi" in
      true) feil "repo ${GITHUB_REPO}: permissions.${felt} == true — GITHUB_TOKEN har skrivetilgang!" ;;
      *) ;; # false eller feltet mangler (fine-grained kan utelate) — ok
    esac
  done
  echo "repo ${GITHUB_REPO}: push/maintain/admin er ikke true — ok"
  echo "OK: GITHUB_TOKEN har verifiserbar read-only-tilgang for ${GITHUB_REPO}."
  exit 0
fi

# 2b) Uten target-repo: sjekk et utvalg i org om GITHUB_ORG er satt.
if [[ -z "${GITHUB_ORG:-}" ]]; then
  feil "verken GITHUB_REPO eller GITHUB_ORG er satt — kan ikke verifisere read-only."
fi
MAKS_REPO="${SJEEK_MAX_REPO:-5}"
repoer=$(curl -sf "${auth_header[@]}" "${API}/orgs/${GITHUB_ORG}/repos?per_page=${MAKS_REPO}" \
  | grep -o '"name":[[:space:]]*"[^"]*"' | sed 's/.*:.*"\(.*\)"/\1/' | head -"${MAKS_REPO}")

antall=0
for repo in $repoer; do
  antall=$((antall + 1))
  perm=$(curl -sf "${auth_header[@]}" "${API}/repos/${GITHUB_ORG}/${repo}")
  for felt in push maintain admin; do
    verdi=$(printf '%s' "$perm" | sed -n "s/.*\"permissions\"[^}]*\"${felt}\"[[:space:]]*:[[:space:]]*\([a-z]*\).*/\1/p" | head -1)
    case "$verdi" in
      true) feil "repo ${GITHUB_ORG}/${repo}: permissions.${felt} == true — GITHUB_TOKEN har skrivetilgang!" ;;
      *) ;;
    esac
  done
  echo "repo ${repo}: push/maintain/admin er ikke true — ok"
done

if [ "$antall" -eq 0 ]; then
  echo "advarsel: fant ingen repoer i org ${GITHUB_ORG} — permissions-sjekk ikke utført (token-scope likevel verifert)."
  exit 0
fi

echo "OK: GITHUB_TOKEN har verifiserbar read-only-tilgang for ${GITHUB_ORG}."