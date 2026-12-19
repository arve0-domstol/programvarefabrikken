/**
 * Tilstandsmaskin for fabrikken: éin tilstand per Slack-tråd.
 *
 * Flyt (frå den generelle instruksen):
 *   ny → planlegger → venter_kommentarer → under_implementasjon → ferdig
 *
 * - Input er ein Jira-sak; er han ikkje oppgitt, spør brukeren i tråden.
 * - Planen kommentarerast på Jira-saka og varslast på Slack.
 * - Kommentarende brukerkommentarar på Jira-saka (eller i Slack-tråden)
 *   fører til justert plan (editer av Jira-kommentaren).
 * - /start-implementasjon i tråden startar implementasjon av planen.
 * - Underveis: /git-commit for samanhengande endringar, /lag-pr,
 *   /korriger-tilbakemeldinger-i-pr ved PR-tilbakemeldingar.
 * - Til slutt: sammendrag på Jira med PR-lenke + varsel på Slack.
 */

import { readFile, writeFile, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { mkdirSync } from "node:fs";

export const Fasar = [
	"ny",
	"planlegger",
	"venter_kommentarer",
	"under_implementasjon",
	"ferdig",
] as const;
export type Fase = (typeof Fasar)[number];

export interface TrådTilstand {
	fase: Fase;
	jiraNøkkel?: string;
	/** id på Jira-kommentaren med planen (for redigering) */
	planKommentarId?: string;
	/** siste kjende plan-tekst (buffer for agenten) */
	planTekst?: string;
	/** sist sette Jira-kommentar-id vi har handsama (for poll-diff) */
	sistKommentarId?: string;
	grein?: string;
	prUrl?: string;
	oppdatert: string;
}

export const KOMMANDOER = {
	start: "/start-implementasjon",
	commit: "/git-commit",
	lagPr: "/lag-pr",
	korriger: "/korriger-tilbakemeldinger-i-pr",
} as const;

export type Kommando = (typeof KOMMANDOER)[keyof typeof KOMMANDOER];

/** Finn ein kommando einaste_steg i teksten (tolererer omgirande tekst). */
export function parseKommando(tekst: string): Kommando | null {
	for (const kommando of Object.values(KOMMANDOER)) {
		if (tekst.includes(kommando)) return kommando;
	}
	return null;
}

/** Finn ein Jira-nøkkel (t.d. DOM-123) i teksten, om nokon. */
export function finnJiraNøkkel(tekst: string): string | null {
	const m = /\b([A-Z][A-Z0-9]+-\d+)\b/.exec(tekst);
	return m ? m[1]! : null;
}

export function trådNøkkel(channel: string, threadTs: string): string {
	return `${channel}:${threadTs}`;
}

export function nyTilstand(nå: Date = new Date()): TrådTilstand {
	return { fase: "ny", oppdatert: nå.toISOString() };
}

/**
 *Gyldige overgangar. Ugyldig overgang kastar — brukarar som sender
 * kommandon i feil fase får ein forklareande feilmelding i tråden.
 */
const GYLDIGE_OVERGANGAR: Record<Fase, Fase[]> = {
	ny: ["planlegger", "ny"],
	planlegger: ["venter_kommentarer", "ny", "planlegger"],
	venter_kommentarer: ["under_implementasjon", "planlegger", "venter_kommentarer"],
	under_implementasjon: ["under_implementasjon", "ferdig", "venter_kommentarer"],
	ferdig: ["ferdig"],
};

export function kanGåTil(fra: Fase, til: Fase): boolean {
	return GYLDIGE_OVERGANGAR[fra].includes(til);
}

export interface TilstandLagringsGrensesnitt {
	les(): Promise<Record<string, TrådTilstand>>;
	lagre(data: Record<string, TrådTilstand>): Promise<void>;
}

/** Vedvarande lagring i fabrikk-state.json (atomisk skriving). */
export function lagFilTilstand(fil: string): TilstandLagringsGrensesnitt {
	return {
		async les() {
			try {
				const raw = await readFile(fil, "utf8");
				const parsed = JSON.parse(raw) as Record<string, TrådTilstand>;
				return parsed && typeof parsed === "object" ? parsed : {};
			} catch {
				return {};
			}
		},
		async lagre(data) {
			mkdirSync(dirname(fil), { recursive: true });
			const midlertidig = `${fil}.${randomUUID()}.tmp`;
			await writeFile(midlertidig, JSON.stringify(data, null, 2), "utf8");
			await rename(midlertidig, fil);
		},
	};
}

export class Fabrikktilstand {
	private data: Record<string, TrådTilstand>;
	private lagringslås: Promise<void> = Promise.resolve();
	private readonly lagring: TilstandLagringsGrensesnitt;

	constructor(lagring: TilstandLagringsGrensesnitt, initial?: Record<string, TrådTilstand>) {
		this.lagring = lagring;
		this.data = initial ?? {};
	}

	static async oprett(fil: string): Promise<Fabrikktilstand> {
		const lagring = lagFilTilstand(fil);
		return new Fabrikktilstand(lagring, await lagring.les());
	}

	hent(channel: string, threadTs: string): TrådTilstand | undefined {
		return this.data[trådNøkkel(channel, threadTs)];
	}

	async sett(channel: string, threadTs: string, oppdatering: Partial<TrådTilstand>): Promise<TrådTilstand> {
		const nøkkel = trådNøkkel(channel, threadTs);
		const eksisterande = this.data[nøkkel] ?? nyTilstand();
		const ny: TrådTilstand = { ...eksisterande, ...oppdatering, oppdatert: new Date().toISOString() };
		if (oppdatering.fase && !kanGåTil(eksisterande.fase, oppdatering.fase)) {
			throw new Error(
				`Ugyldig faseovergang ${eksisterande.fase} → ${oppdatering.fase} for tråd ${nøkkel}`,
			);
		}
		this.data[nøkkel] = ny;
		// Lagring er sekvensiell (lås) og awaited, slik at kalleren kan stole
		// på at tilstanden er vedvarande når sett() løfter.
		this.lagringslås = this.lagringslås.then(() => this.lagring.lagre(this.data)).catch(() => {});
		await this.lagringslås;
		return ny;
	}

	/** Alle tråder i ein gitt fase (brukt av Jira-pollar). */
	iFase(fase: Fase): Array<{ channel: string; threadTs: string; tilstand: TrådTilstand }> {
		return Object.entries(this.data)
			.filter(([, t]) => t.fase === fase)
			.map(([nøkkel, tilstand]) => {
				const [channel, threadTs] = nøkkel.split(":");
				return { channel: channel!, threadTs: threadTs!, tilstand };
			});
	}
}