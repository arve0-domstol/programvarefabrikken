/**
 * Proxyhjelparar for Slack API-kall.
 *
 * @slack/web-api set `proxy: false` internt i axiosen sin og forventar at
 * kalldet i staden sender med ein `agent`. I sbx-sandkassa byter proxyen
 * plasshaldar-token mot ekte token i Authorization-headeren — då må Slack-
 * kalla gå gjennom proxy-agenten, elles når plasshaldaren rett fram til
 * Slack og gir invalid_auth.
 *
 * I tillegg legg @slack/bolt med token direkte i request-bodyen (t.d. i
 * `auth.test({ token })`), og proxyen byter berre headeren. Difor må vi
 * fjerne plasshaldarar frå bodyen og stole på headeren einaste staden.
 */

import { HttpsProxyAgent } from "https-proxy-agent";
import type { WebClientOptions } from "@slack/web-api";
import type { Agent } from "node:http";

type SlackRequestInterceptor = NonNullable<WebClientOptions["requestInterceptor"]>;

/** Hentar proxy-URL frå miljøet (små bokstavar har prioritet, som axios). */
export function proxyUrlMiljø(env: NodeJS.ProcessEnv = process.env): string | undefined {
	return env["https_proxy"] ?? env["HTTPS_PROXY"];
}

/** Returnerer proxy-agent dersom det er sett opp ein proxy, elles undefined. */
export function lagSlackAgent(env: NodeJS.ProcessEnv = process.env): Agent | undefined {
	const url = proxyUrlMiljø(env);
	if (!url) return undefined;
	return new HttpsProxyAgent(url);
}

/**
 * Fjernar alle form-parameter der verdien er ein plasshaldar (t.d.
 * `token=sbx-cs-…`) frå ein urlencoded streng. Returnerer strengoa uendra
 * dersom ingen plasshaldarar er oppgjevne.
 */
export function fjernPlasshaldarFråStreng(daten: string, plasshaldarar: readonly string[]): string {
	if (plasshaldarar.length === 0) return daten;
	const delar = daten.split("&").filter((del) => {
		const indeks = del.indexOf("=");
		const namn = indeks === -1 ? "" : del.slice(0, indeks);
		const verdi = indeks === -1 ? "" : decodeURIComponent(del.slice(indeks + 1));
		return !(namn === "token" && plasshaldarar.includes(verdi));
	});
	return delar.join("&");
}

/**
 * Lagar ein axios-request-interceptor som fjernjar plasshaldar-token frå
 * request-bodyen. Interceptor-en køyrer etter serialiseringa, så bodyen er
 * ein urlencoded streng; object-form blir handsama som reserve.
 */
export function lagSlackRequestInterceptor(plasshaldarar: readonly string[]): SlackRequestInterceptor {
	return (config) => {
		if (typeof config.data === "string") {
			config.data = fjernPlasshaldarFråStreng(config.data, plasshaldarar);
			return config;
		}
		const data = config.data as Record<string, unknown> | undefined | null;
		if (data !== null && data !== undefined && typeof data === "object" && typeof data["append"] !== "function") {
			for (const [nokkel, verdi] of Object.entries(data)) {
				if (nokkel === "token" && typeof verdi === "string" && plasshaldarar.includes(verdi)) delete data[nokkel];
			}
		}
		return config;
	};
}