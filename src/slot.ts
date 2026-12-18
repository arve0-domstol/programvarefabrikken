/**
 * Slot-vakt: oppdagar om LLM-serveren (llama.cpp) allereie prosesserer
 * førespurnader frå andre klientar via GET /slots. Brukt som «grind» i
 * køa: vi send berre førespurnad når ingen slot er is_processing.
 */

import type { Logger } from "./logger.js";

export interface SlotvaktDeps {
	llmBaseUrl: string;
	/** Modellnamn — serveren krev ?model= på /slots. */
	modell?: string;
	logger: Logger;
	/** Poll-intervall når serveren er opptatt (default 1000 ms). */
	intervallMs?: number;
	/** Injiserbar fetch for testar. */
	hent?: typeof fetch;
}

/**
 * /slots ligg på serverrota, ikkje under /v1 — difor fjernar vi
 * eventuelle /v1/-stier frå baseUrl. llama.cpp krev ?model=<namn>.
 */
export function slotsUrl(llmBaseUrl: string, modell?: string): string {
	const u = new URL(llmBaseUrl);
	u.pathname = `${u.pathname.replace(/\/+$/, "").replace(/\/v1$/, "")}/slots`;
	u.search = "";
	if (modell !== undefined && modell.length > 0) u.searchParams.set("model", modell);
	return u.toString();
}

/**
 * Tolkar GET /slots-respons: true dersom nokon slot har is_processing=true.
 * Støttar både array-format (llama.cpp) og {slots:[…]}-kapsling.
 * Ukjend/uleg format → false (fail-open).
 */
export function erSlotsOpptatt(json: unknown): boolean {
	const lister: unknown[] = [];
	if (Array.isArray(json)) {
		lister.push(...json);
	} else if (json !== null && typeof json === "object") {
		const o = json as Record<string, unknown>;
		if (Array.isArray(o["slots"])) lister.push(...(o["slots"] as unknown[]));
		else if (typeof o["is_processing"] === "boolean") return o["is_processing"] as boolean;
	}
	return lister.some((s) => {
		const slot = s as Record<string, unknown>;
		return slot !== null && typeof slot === "object" && slot["is_processing"] === true;
	});
}

export interface Slotvakt {
	/** Blokkerer til ingen slot er is_processing (eller /slots er utilgjengeleg). */
	ventTilLedig(): Promise<void>;
}

export function lagSlotvakt(deps: SlotvaktDeps): Slotvakt {
	const intervallMs = deps.intervallMs ?? 1000;
	const url = slotsUrl(deps.llmBaseUrl, deps.modell);

	return {
		async ventTilLedig(): Promise<void> {
			const start = Date.now();
			let feilRapportert = false;
			let venta = false;
			while (true) {
				let opptatt = false;
				let feil: string | undefined;
				try {
					const res = await (deps.hent ?? fetch)(url, { signal: AbortSignal.timeout(3000) });
					if (!res.ok) {
						// 404/annan feil: /slots finst ikkje på denne serveren — fail-open.
						feil = `HTTP ${res.status}`;
					} else {
						opptatt = erSlotsOpptatt(await res.json());
					}
				} catch (e) {
					feil = e instanceof Error ? e.message : String(e);
				}

				if (feil !== undefined) {
					if (!feilRapportert) {
						deps.logger.log("slot", { status: "ukjend", url, feil });
						feilRapportert = true;
					}
					return; // kan ikkje sjekke → ikkje blokker køa
				}
				feilRapportert = false;

				if (!opptatt) {
					if (venta) deps.logger.log("slot", { status: "ledig", ventet_ms: Date.now() - start });
					return;
				}

				venta = true;
				if (!feilRapportert) deps.logger.log("slot", { status: "opptatt", url });
				await new Promise((r) => setTimeout(r, intervallMs));
			}
		},
	};
}
