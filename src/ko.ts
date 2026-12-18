/**
 * Intern FIFO-kø (kap. 5): kun én agent-spørring om gangen —
 * llama.cpp-serveren tåler sannsynligvis bare én tung forespørsel om gangen.
 *
 * Kø-posisjon signaliseres til Slack via ⌛-reaksjon.
 */

export interface Ko {
	/** Legg til oppgave; returneres når oppgaven er utført (eller feilet). */
	enqueue<T>(
		oppgave: () => Promise<T>,
		vedKøposisjon?: (posisjon: number) => void,
		alternativ?: { hoppOverSlot?: boolean },
	): Promise<T>;
	/** Antall opptatte + køende oppgaver (den som kjører teller med). */
	størrelse(): number;
	/** Antall som venter (eksklusive den som kjører). 0 = ingen kø. */
	antaVenter(): number;
	/** Position of the given enqueued task (1-based), 0 if not queued/running. */
	posisjon(handle: symbol): number;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
interface innvendigOppgave {
	handle: symbol;
	kjør: () => Promise<unknown>;
	vedKøposisjon?: (posisjon: number) => void;
	hoppOverSlot?: boolean;
	løfter: (v: any) => void;
	kast: (e: unknown) => void;
}

/**
 * @param ventPåGate blokkerer før kvar oppgavetek frå køen vert teken ut
 *        (t.d. slot-vakta mot LLM-serveren). Oppgåver med hoppOverSlot
 *        (til dømes /synk) køyrer utan grind.
 */
export function lagKo(ventPåGate?: () => Promise<void>): Ko {
	const kø: innvendigOppgave[] = [];
	// Sandhet: maks én kjørende oppgave om gangen.
	let kjører = false;

	async function drener(): Promise<void> {
		if (kjører) return;
		kjører = true;
		try {
			while (kø.length > 0) {
				// Grind: sjekk før vi tek neste oppgåve. Blokkerer oppgåva
				// ligg på førsteplass, så kø-posisjonane haldast heile venta.
				if (ventPåGate && kø[0]?.hoppOverSlot !== true) {
					// hoppOverSlot gjeld berre dersom leiar-oppgåva ikkje treng grinda;
					// elles ventar ho på at dei bak skal få køyre — det er rettferdig nok.
					await ventPåGate();
				}
				const oppgave = kø.shift()!;
				kø.forEach((ventende, indeks) => ventende.vedKøposisjon?.(indeks + 1));
				try {
					oppgave.løfter(await oppgave.kjør());
				} catch (e) {
					oppgave.kast(e);
				}
			}
		} finally {
			kjører = false;
		}
	}

	return {
		enqueue<T>(
			oppgave: () => Promise<T>,
			vedKøposisjon?: (posisjon: number) => void,
			alternativ?: { hoppOverSlot?: boolean },
		): Promise<T> {
			return new Promise<T>((løfter, kast) => {
				const internOppgave = {
					handle: Symbol("ko-oppgave"),
					kjør: oppgave,
					vedKøposisjon,
					hoppOverSlot: alternativ?.hoppOverSlot ?? false,
					løfter,
					kast,
				};
				kø.push(internOppgave);
				if (kjører) vedKøposisjon?.(kø.length);
				void drener();
			});
		},
		størrelse() {
			return kø.length + (kjører ? 1 : 0);
		},
		antaVenter() {
			return kø.length;
		},
		posisjon(handle: symbol) {
			return kø.findIndex((o) => o.handle === handle) + 1;
		},
	};
}
