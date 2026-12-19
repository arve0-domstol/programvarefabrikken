/**
 * Jobb-laget: koplar tilstandsmaskin (fabrikk.ts), Jira-klient, agent
 * og Slack saman. Éin funksjon per usecase fra den generelle instruksen.
 *
 *  1. Input er ein Jira-sak; ikkje → spør brukar i tråden.
 *  2. Lag plan → kommenter på Jira-saka.
 *  3. Varsla på Slack at planen er klar.
 *  4. Vent på kommentarer i Jira → juster planen (editer kommentaren).
 *  5. /start-implementasjon → implementer planen.
 *  6. /git-commit → commit samanhengande endringar.
 *  7. /lag-pr → opne PR.
 *  8. /korriger-tilbakemeldinger-i-pr → les PR-kommentarer, korriger, push.
 *  9. Sammendrag på Jira med PR-lenke.
 * 10. Varsel på Slack om ferdig, med PR-lenke.
 */

import type { Config } from "./config.js";
import type { Logger } from "./logger.js";
import type { Ko } from "./ko.js";
import { JiraKlient, type JiraSak } from "./jira.js";
import {
	Fabrikktilstand,
	KOMMANDOER,
	parseKommando,
	finnJiraNøkkel,
	type Kommando,
	type TrådTilstand,
} from "./fabrikk.js";
import { lagAgent, type AgentDeps, type Framdriftshendelse } from "./agent.js";
import { splitForSlack } from "./split.js";
import { lagMarkdownSvarPayload } from "./slack-format.js";

export interface SlackPost {
	(channel: string, threadTs: string, payload: { text: string; blocks?: unknown[] }): Promise<string>;
}

export interface JobberDeps {
	config: Config;
	logger: Logger;
	ko: Ko;
	jira: JiraKlient;
	tilstand: Fabrikktilstand;
	agent: AgentDeps;
	post: SlackPost;
	/** Hent trådhistorikk fra Slack (for plan-justering fra trådkommentarer). */
	hentTråd?: (channel: string, threadTs: string) => Promise<string>;
}

export interface TrådMelding {
	channel: string;
	threadTs: string;
	tekst: string;
	userId: string;
	onFramdrift?: (h: Framdriftshendelse) => void;
}

const PR_LENKE_MØNSTER = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/;

/** Splitt og post markdown i tråden (4000-tegn-loft). */
export async function svarITrad(deps: JobberDeps, channel: string, threadTs: string, tekst: string): Promise<void> {
	const deler = splitForSlack(tekst);
	for (const del of deler) {
		await deps.post(channel, threadTs, lagMarkdownSvarPayload(del));
		deps.logger.log("slack_post", { channel, thread_ts: threadTs, tegn: del.length });
	}
}

async function postPlan(deps: JobberDeps, sak: JiraSak, plan: string): Promise<string> {
	return deps.jira.leggTilKommentar(sak.nøkkel, `## Implementasjonsplan\n\n${plan}`);
}

/** Steg 1–3: ny tråd med Jira-nøkkel → plan → Jira-kommentar → Slack-varsel. */
export async function startTråd(deps: JobberDeps, melding: TrådMelding): Promise<void> {
	const { channel, threadTs, tekst, userId } = melding;
	const nøkkel = finnJiraNøkkel(tekst);
	if (!nøkkel) {
		await svarITrad(
			deps,
			channel,
			threadTs,
			`Hei! Oppgi Jira-saka fabrikken skal jobbe med (for eksempel \`DOM-123\`), så lagar eg ein plan og kommenterer han på saka.`,
		);
		return;
	}

	const eksisterande = deps.tilstand.hent(channel, threadTs);
	if (eksisterande && eksisterande.fase !== "ny") {
		await svarITrad(
			deps,
			channel,
			threadTs,
			`Denne tråden jobbar allerede med *${eksisterande.jiraNøkkel}* (fase: ${eksisterande.fase}).`,
		);
		return;
	}

	await deps.tilstand.sett(channel, threadTs, { fase: "planlegger", jiraNøkkel: nøkkel });
	await deps.ko.enqueue(async () => {
		try {
			const sak = await deps.jira.hentSak(nøkkel);
			const forespørsel = [
				`## Jira-sak ${sak.nøkkel}: ${sak.tittel}`,
				`Status: ${sak.status}`,
				"",
				sak.beskrivelse,
				"",
				`## Ynskje fra Slack-bruker`,
				tekst,
			].join("\n");
			const { svar: plan } = await lagAgent(deps.agent).lagPlan(forespørsel, melding.onFramdrift);
			const kommentarId = await postPlan(deps, sak, plan);
			await deps.tilstand.sett(channel, threadTs, {
				fase: "venter_kommentarer",
				planKommentarId: kommentarId,
				planTekst: plan,
			});
			// Steg 3: varsel på Slack.
			await svarITrad(
				deps,
				channel,
				threadTs,
				`📋 Plan for *${sak.nøkkel}* er klar og kommentert på [Jira-saka](${sak.url}).\n` +
					`Legg inn kommentarer på saka (eller her i tråden), så justerer eg planen.\n` +
					`Når du er fornøgd, skriv \`${KOMMANDOER.start}\` i tråden.`,
			);
		} catch (e) {
			deps.logger.log("error", { channel, thread_ts: threadTs, handling: "start_tråd_feil", feil: String(e) });
			await deps.tilstand.sett(channel, threadTs, { fase: "ny" });
			await svarITrad(
				deps,
				channel,
				threadTs,
				`🧨 Fekk ikkje til å lage plan for *${nøkkel}*: ${e instanceof Error ? e.message : String(e)}\nPrøv igjen, eller sjekk at saka finst og at eg har tilgang.`,
			);
		}
	});
}

/** Steg 4: juster plan fra nye kommentarer (Jira eller Slack-tråd). */
export async function justerPlanFra(deps: JobberDeps, melding: TrådMelding, tilbakemeldinger: string): Promise<void> {
	const { channel, threadTs } = melding;
	const tilstand = deps.tilstand.hent(channel, threadTs);
	if (!tilstand?.jiraNøkkel || !tilstand.planTekst) {
		await svarITrad(deps, channel, threadTs, "Ingen aktiv plan i denne tråden.");
		return;
	}
	const nøkkel = tilstand.jiraNøkkel;
	const planKommentarId = tilstand.planKommentarId;
	const gammalPlan = tilstand.planTekst;
	await deps.ko.enqueue(async () => {
		try {
			const { svar: nyPlan } = await lagAgent(deps.agent).justerPlan(gammalPlan, tilbakemeldinger, melding.onFramdrift);
			if (planKommentarId) {
				await deps.jira.oppdaterKommentar(nøkkel, planKommentarId, `## Implementasjonsplan\n\n${nyPlan}`);
			}
			await deps.tilstand.sett(channel, threadTs, { fase: "planlegger", planTekst: nyPlan });
			await deps.tilstand.sett(channel, threadTs, { fase: "venter_kommentarer" });
			await svarITrad(deps, channel, threadTs, `📝 Planen er justert ut frå tilbakemelding og oppdatert på Jira.`);
		} catch (e) {
			deps.logger.log("error", { channel, thread_ts: threadTs, handling: "juster_plan_feil", feil: String(e) });
			await svarITrad(
				deps,
				channel,
				threadTs,
				`🧨 Fekk ikkje til å justere planen: ${e instanceof Error ? e.message : String(e)}`,
			);
		}
	});
}

/** Steg 5–8: kommando i tråden som styrer implementasjonen. */
export async function håndterKommando(deps: JobberDeps, melding: TrådMelding, kommando: Kommando): Promise<void> {
	const { channel, threadTs } = melding;
	const tilstand = deps.tilstand.hent(channel, threadTs);
	if (!tilstand?.jiraNøkkel || !tilstand.planTekst) {
		await svarITrad(
			deps,
			channel,
			threadTs,
			`Ingen aktiv plan i denne tråden. Start ein ny tråd med ein Jira-nøkkel (t.d. \`DOM-123\`) først.`,
		);
		return;
	}

	const sak = tilstand.jiraNøkkel;
	switch (kommando) {
		case KOMMANDOER.start: {
			if (tilstand.fase !== "venter_kommentarer") {
				await svarITrad(
					deps,
					channel,
					threadTs,
					`Planen er ikkje klar ennå (fase: ${tilstand.fase}). Vent på varselet om at planen er godkjenINGSklar.`,
				);
				return;
			}
			await deps.tilstand.sett(channel, threadTs, { fase: "under_implementasjon" });
			await kjørImplementasjon(deps, melding, {
				beskjed: [
					`## Oppdrag: implementer planen for ${sak}`,
					`Arbeid på ei ny branch (fram med gyldig namn, t.d. \`feature/${sak.toLowerCase()}\`).`,
					`Commit undervegs for kvar samanhengande endring (/git-commit-betydinga: konsise, komplett commit per delmål).`,
					`Når planen er implementert og testa: ferdig — rapport med status per punkt i planen.`,
					"",
					`## Plan`,
					tilstand.planTekst,
				].join("\n"),
				etter: "under_implementasjon",
			});
			return;
		}
		case KOMMANDOER.commit: {
			await kjørImplementasjon(deps, melding, {
				beskjed: [
					`## Oppdrag: /git-commit`,
					`Sur ucommittede endringar i working-repoet, grupper dei i samanhengande commit-er`,
					`og commit med beskrivande meldingar på norsk. Ikkje push.`,
				].join("\n"),
				etter: tilstand.fase,
			});
			return;
		}
		case KOMMANDOER.lagPr: {
			const resultat = await kjørImplementasjon(deps, melding, {
				beskjed: [
					`## Oppdrag: /lag-pr`,
					`1. Push branchen til origin (aldri main).`,
					`2. Opne PR mot main med \`gh pr create\` — tittel og beskrivelse på norsk, referer ${sak}.`,
					`3. Svar med PR-URLen på egen linje, merka \`PR_URL:\`, og eit kort sammendrag av kva som er gjort.`,
				].join("\n"),
				etter: "under_implementasjon",
			});
			const lenke = PR_LENKE_MØNSTER.exec(resultat.svar)?.[0];
			if (lenke) {
				await deps.tilstand.sett(channel, threadTs, { fase: "under_implementasjon", prUrl: lenke });
				// Steg 9: sammendrag på Jira med PR-lenke.
				await deps.jira.leggTilKommentar(
					sak,
					[
						`## Implementasjon ferdig`,
						`PR: ${lenke}`,
						"",
						resultat.svar,
					].join("\n"),
				);
				await deps.tilstand.sett(channel, threadTs, { fase: "ferdig" });
				// Steg 10: varsel på Slack med PR-lenke.
				await svarITrad(deps, channel, threadTs, `✅ Implementasjon ferdig for *${sak}*.\nPR: ${lenke}\n${resultat.svar}`);
			} else {
				await deps.tilstand.sett(channel, threadTs, { fase: "under_implementasjon" });
				await svarITrad(
					deps,
					channel,
					threadTs,
					`⚠️ Fann ikkje PR-URL i agenten sitt svar. Sjekk repoet, og svar igjen med \`${KOMMANDOER.lagPr}\` om trengs.`,
				);
			}
			return;
		}
		case KOMMANDOER.korriger: {
			await kjørImplementasjon(deps, melding, {
				beskjed: [
					`## Oppdrag: /korriger-tilbakemeldinger-i-pr`,
					`Les alle kommentarer på PR-en (${tilstand.prUrl ?? "finn den med gh pr view"}),`,
					`korriger koden, commit og push. Oppsummer kva du endra.`,
				].join("\n"),
				etter: tilstand.fase,
			});
			return;
		}
	}
}

async function kjørImplementasjon(
	deps: JobberDeps,
	melding: TrådMelding,
	opp: { beskjed: string; etter: TrådTilstand["fase"] },
): Promise<{ svar: string }> {
	const { channel, threadTs } = melding;
	await svarITrad(deps, channel, threadTs, `🚀 Køyrer … (fase: ${opp.etter})`);
	return deps.ko.enqueue(async () => {
		try {
			const { svar } = await lagAgent(deps.agent).kjørImplementasjon(opp.beskjed, melding.onFramdrift);
			return { svar };
		} catch (e) {
			deps.logger.log("error", { channel, thread_ts: threadTs, handling: "implementasjon_feil", feil: String(e) });
			await svarITrad(
				deps,
				channel,
				threadTs,
				`🧨 Implementasjonen feila: ${e instanceof Error ? e.message : String(e)}`,
			);
			return { svar: "" };
		}
	});
}

/**
 * Hovud-dispatch: ein melding i ein kjend tråd.
 * Returnerer true om meldinga vart handsama som ein tråd-melding.
 */
export async function håndterTrådMelding(deps: JobberDeps, melding: TrådMelding): Promise<boolean> {
	const { channel, threadTs } = melding;
	const tilstand = deps.tilstand.hent(channel, threadTs);

	// Ukjend tråd: kan vere ein ny førespurnad (startTråd handterer Jira-nøkkel-mangel).
	if (!tilstand || tilstand.fase === "ny") {
		if (finnJiraNøkkel(melding.tekst)) {
			await startTråd(deps, melding);
			return true;
		}
		// I ein tråd utan tilstand: vent — tråden kan vere oppretta for noko anna.
		if (!tilstand) return false;
	}

	const kommando = parseKommando(melding.tekst);
	if (kommando) {
		await håndterKommando(deps, melding, kommando);
		return true;
	}

	// Vanleg tekst i tråd i plan-fase: Behandle som tilbakemelding på planen.
	if (tilstand && (tilstand.fase === "venter_kommentarer" || tilstand.fase === "planlegger")) {
		await justerPlanFra(deps, melding, melding.tekst);
		return true;
	}
	return false;
}

/**
 * Steg 4 (Jira-poll): for kvar tråd i venter_kommentarer, sjekk nye
 * Jira-kommentarer sidan sist sette id. Nye → juster planen.
 */
export async function pollJiraKommentarer(deps: JobberDeps): Promise<void> {
	for (const { channel, threadTs, tilstand } of deps.tilstand.iFase("venter_kommentarer")) {
		if (!tilstand.jiraNøkkel) continue;
		try {
			const kommentarer = await deps.jira.listKommentarer(tilstand.jiraNøkkel);
			// Ekskluder plan-kommentaren sjølv og alt vi har sett før.
			const nye = kommentarer.filter(
				(k) => k.id !== tilstand.planKommentarId && (!tilstand.sistKommentarId || k.id > tilstand.sistKommentarId),
			);
			if (nye.length === 0) continue;
			const sistId = kommentarer.at(-1)?.id ?? tilstand.sistKommentarId;
			await deps.tilstand.sett(channel, threadTs, { sistKommentarId: sistId });
			const tilbakemeldinger = nye.map((k) => `**${k.forfatter}** (${k.opprettet}):\n${k.tekst}`).join("\n\n");
			await justerPlanFra(deps, { channel, threadTs, tekst: "", userId: "jira-poll" }, tilbakemeldinger);
		} catch (e) {
			deps.logger.log("error", {
				handling: "jira_poll_feil",
				jira_nøkkel: tilstand.jiraNøkkel,
				feil: String(e),
			});
		}
	}
}