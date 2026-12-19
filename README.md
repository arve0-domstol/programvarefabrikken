# programvarefabrikken

Slack-dreven programvarefabrikk for Domstolene: ein Jira-sak blir til ein
plan, planen blir kommentert på saka og godkjent i Slack-tråden, og deretter
implementerer ein agent endringane i repoet og opnar ei pull request.

Alt køyrer inne i ei [sbx](https://github.com/arve0/domstolene)-sandkasse på
vertsmaskina. Sandkassen ser aldri ekte token: hemmeligheter ligg berre på
verts (`.env`, chmod 600), og sbx-proxyen byter plasshaldarar mot ekte token
i utgåande kall. GitHub-tokenet er read-only og verifiserast ved oppstart
(`scripts/sjekk-token.sh`).

## Flyt

Én Slack-tråd svarer til éin Jira-sak (statmaskin i `src/fabrikk.ts`,
vedvarande i `fabrikk-state.json`):

1. Ny melding i den overvåkede kanalen med ein Jira-nøkkel (t.d. `DOM-123`)
   → agenten les saka og lagar ein implementasjonsplan.
2. Planen kommenterast på Jira-saka, og Slack-tråden får beskjed.
3. Kommentarar på Jira-saka (polla) eller i Slack-tråden → planen justerast
   av agenten og Jira-kommentaren vert oppdatert.
4. `/start-implementasjon` i tråden → agenten implementerer planen, committar
   undervegs (`/git-commit`), pushar greina og opnar PR (`/lag-pr`).
5. `/korriger-tilbakemeldinger-i-pr` → agenten les PR-kommenterar, korrigerer
   og pushar.
6. Ferdig: Jira-kommentar med sammendrag og PR-lenke, og varsel i Slack.

Berre éin agent-spørring serverast om gongen — ei FIFO-kø mot llama.cpp-serveren
med slot-vakt (`src/ko.ts`, `src/slot.ts`).

## Tryggleik

- **Ingen ekte token i sandkassen.** `.env` med token ligg berre på verts;
  `scripts/run.sh` fjernar token-rader frå `.env` inne i sandkassen og
  eksporterar plasshaldarar (`sbx-cs-…`) som proxyen byter ut.
- **GitHub-token er read-only.** `scripts/sjekk-token.sh` verifiserer dette
  mot GitHub API ved kvar oppstart og feilar hardt ved skrivetilgang.
- **Policy-hvitelister** (`policy/*.txt`) avgrensar kva fabrikken kan gjere:
  Jira-kommentar POST/PUT (v3), PR-oppretting og git-receive-pack for
  feature-branchar. Ingen PUT på selve Jira-saka; main vernast av branch
  protection på GitHub.
- **Agenten** (`prompt/systemprompt.md`) skriv all produksjonstekst på norsk,
  committer små og samanhangande endringar, og pushar aldri til main.

## Oppsett (berre éin gong)

1. Opprett ein Slack-app med Socket Mode og token-scopane `chat:write`,
   `reactions:write`, `channels:history`, `groups:history`, `im:history`.
   Installer i kanalen fabrikken skal lytte i.
2. Lag ein read-only GitHub-token (fine-grained, read-only permissions) med
   tilgang til repoet.
3. Lag ein Jira API-token: https://id.atlassian.com/manage-profile/security/api-tokens
4. Fyll ut `.env` (sjå `.env.example`) på verts.
5. Køyr `bash scripts/run.sh --setup` for å provisionere sandkassen
   (nettverkspolicy, secrets, kode, node/mise, bygg).

## Drift

```bash
bash scripts/run.sh          # forgrunn (utvikling)
bash scripts/run.sh --bg     # bakgrunn i sandkassen
bash scripts/run.sh --stop   # steng tenesta i sandkassen
bash scripts/run.sh --force  # tøm og kopier koda på nytt
```

`scripts/run.sh` er idempotent: sandkasse, policy-reglar og secrets vert ikkje
dupliserte, og berre koda vert oppdatert med `sbx cp`.

## Utvikling

```bash
npm install
npm run typecheck   # tsc --noEmit
npm test            # node --test (type stripping, ingen bygg)
npm run verify      # typecheck + test + smoke-test + bygg
bash scripts/smoke-test.sh   # typecheck, testar, skript-sintaks, bygg, DRY_RUN-start
```

Smoke-testen treng ikkje Slack/GitHub/Jira/llama.cpp — ho køyrar heile
tenesta i `DRY_RUN=1` med dummy-verdiar og verifiserer at ingen token lekker
til logg.

## Struktur

| Fil | Innhald |
| --- | --- |
| `src/index.ts` | Oppstart: config, logg, nettverk, slot-vakt, Jira, tilstand, Slack |
| `src/slack.ts` | Socket Mode-lyttar (ren transport, veit ikkje om fabrikk-fasar) |
| `src/jobber.ts` | Orkestrering: trådstart, plan-justering, kommandoar, Jira-poll |
| `src/fabrikk.ts` | Statmaskin per Slack-tråd + vedvarande lagring |
| `src/agent.ts` | pi-coding-agent-kall: plan-modus (leseverktøy) og implementasjonsmodus (skriveverktøy) |
| `src/jira.ts` | Jira REST v3-klient via api.atlassian.com (ADF ↔ markdown) |
| `src/config.ts` | Miljøvariabel-lesing og validering |
| `src/ko.ts`, `src/slot.ts` | Én om gangen: FIFO-kø + slot-vakt mot llama.cpp |
| `scripts/run.sh` | Provisionering og drift av sbx-sandkassen på verts |
| `scripts/sjekk-token.sh` | Read-only-verifikasjon av GitHub-token |
| `prompt/systemprompt.md` | Systemprompt for agenten (norsk produksjonstekst) |
| `policy/*.txt` | Hvitelister for sbx-nettverkspolicy |