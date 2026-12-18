/**
 * Nettverksoppsett inne i sbx-sandkassen.
 *
 * Sandkassen tvinger utgående trafikk gjennom en gateway-proxy
 * (HTTP_PROXY/HTTPS_PROXY + egen MITM-CA). pi SDK kaller
 * configureHttpDispatcher() ved import, som setter en global
 * EnvHttpProxyAgent med alternativer som gatewayen ikke godtar — deretter
 * ryker alle fetch-kall med "Client network socket disconnected before
 * secure TLS connection was established".
 *
 * En «vanlig» EnvHttpProxyAgent fungerer (verifisert mot gatewayen), så vi
 * nullstiller den globale dispatcheren etter at pi er importert. LLM-tjeneren
 * (llama.cpp, ren http) nås også direkte, derfor puttes dens vertsadresse i
 * NO_PROXY slik at agentkall mot modellen aldri går via proxyen.
 */

import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";

/**
 * Bruk etter at pi SDK er importert: erstatt pi sin konfigurerte globale
 * dispatcher med en vanlig EnvHttpProxyAgent som gatewayen tolererer.
 */
export function normaliserHttpDispatcher(): void {
	setGlobalDispatcher(new EnvHttpProxyAgent());
}

/**
 * Legg vertsadressen til LLM_BASE_URL inn i NO_PROXY (deduplisert), slik at
 * kall til modellen går direkte ut av sandkassen i stedet for via proxyen.
 */
export function unntaLlmFraProxy(llmBaseUrl: string): void {
	let vertsnavn: string;
	try {
		vertsnavn = new URL(llmBaseUrl).hostname;
	} catch {
		return; // Ugyldig URL — la config-validering ta det.
	}
	const noProxy = process.env["NO_PROXY"] ?? process.env["no_proxy"] ?? "";
	const delte = noProxy.split(",").map((s) => s.trim()).filter(Boolean);
	if (delte.includes(vertsnavn)) return;
	delte.push(vertsnavn);
	const verdt = `${delte.join(",")}`;
	process.env["NO_PROXY"] = verdt;
	process.env["no_proxy"] = verdt;
}