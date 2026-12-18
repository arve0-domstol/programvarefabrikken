/**
 * Hemmeligheter i prosessmiljøet.
 *
 * Serveren need Slack- og (evt.) GitHub-tokens for å starte, men barna som
 * spawnast etterpå — pi agenten sin bash-verktøy-prosess, git, codegraph —
 * arvar process.env. Etter at config er lastet og deps bygget, difor
 * fjerner vi hemmelige nøkler frå process.env slik at dei ikkje lekker til
 * underprosesser (LLM-styrte kommandoer) eller til syns i ein tilfeldig
 * `printenv`. Verdiene ligg då berre i minnet som strengfelt i config/deps.
 */

export const HemmeligeNøkler = [
	"SLACK_BOT_TOKEN",
	"SLACK_APP_TOKEN",
	"SLACK_SIGNING_SECRET",
	"GITHUB_TOKEN",
	"GH_TOKEN",
] as const;

/** Fjern hemmelige nøkler frå gjeven miljø. Returnerer namna som ble fjerna. */
export function rensHemmeligheterFraMiljø(env: NodeJS.ProcessEnv = process.env): string[] {
	const fjernet: string[] = [];
	for (const nøkkel of HemmeligeNøkler) {
		if (nøkkel in env) {
			delete env[nøkkel];
			fjernet.push(nøkkel);
		}
	}
	return fjernet;
}
