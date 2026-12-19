/**
 * Agent-modul: pi via SDK mot qwen4-35b.
 *
 * To moduser:
 *  - PLAN (read/grep/find/ls/bash): lagar og justerer implementasjonsplanen.
 *    Ingen write/edit — planen er eit tekstdokument, ikkje kodeendringar.
 *  - IMPLEMENTASJON (write/edit/bash + lesing): jobbar i det klonde repoet,
 *    commit-er samanhengande endringar (/git-commit), åpnar PR (/lag-pr)
 *    og korrigerer PR-tilbakemeldingar (/korriger-tilbakemeldinger-i-pr).
 *
 * Skrive tilgang er begrensa av sbx-policy og av at agenten køyrer i
 * sandkassen med eiga brukar — repoet er eit working clone, ikkje prod.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import type { Logger } from "./logger.js";
import { detaljForVerktøy, type Framdriftshendelse } from "./framdrift.js";

export { type Framdriftshendelse };

export interface AgentDeps {
	/** Arbeidsmappe — det klonde repoet agenten jobbar i (cwd) */
	arbeidsmappe: string;
	/** pi-konfig-mappe med models.json */
	piAgentDir: string;
	/** sti til prompt/systemprompt.md (bunnprompt for begge moduser) */
	systemPromptPath: string;
	/** provider-id i models.json */
	llmProvider: string;
	/** modell-id, f.eks. qwen4-35b */
	llmModel: string;
	/** maksimumsventetid per KI-kall (ms) */
	timeoutMs: number;
	logger: Logger;
}

export type Modus = "plan" | "implementasjon";

const LESEVERKTØY = ["read", "grep", "find", "ls", "bash"];
const SKRIVEVERKTØY = ["read", "grep", "find", "ls", "bash", "write", "edit"];

let cachedSystemPrompt: string | null = null;

async function lastSystemPrompt(deps: AgentDeps): Promise<string> {
	if (cachedSystemPrompt !== null) return cachedSystemPrompt;
	cachedSystemPrompt = await readFile(deps.systemPromptPath, "utf8");
	return cachedSystemPrompt;
}

export interface AgentResultat {
	svar: string;
	varighetMs: number;
}

interface Operasjon {
	modus: Modus;
	systemTillegg: string;
	forespørsel: string;
	onProgress?: (hendelse: Framdriftshendelse) => void;
}

/**
 * Éin engangs pi-session: systemprompt + modusverktøy, éin forespørsel,
 * så dispose. In-memory — ingen session-filer blir liggande på disk.
 */
export async function kjørAgent(
	deps: AgentDeps,
	opp: Operasjon,
): Promise<AgentResultat> {
	const start = Date.now();
	const modusTekst =
		opp.modus === "plan"
			? "Du er i PLAN-modus: read-only. Du endrar ingen filer — planen er tekstdokument."
			: "Du er i IMPLEMENTASJON-modus: du kan endre filer i working-repoet.";
	deps.logger.log("agent_start", {
		modus: opp.modus,
		forespørsel: opp.forespørsel.slice(0, 500),
		cwd: deps.arbeidsmappe,
	});

	const modelRuntime = await ModelRuntime.create({
		modelsPath: join(deps.piAgentDir, "models.json"),
		authPath: join(deps.piAgentDir, "auth.json"),
	});
	const model = modelRuntime.getModel(deps.llmProvider, deps.llmModel);
	if (!model) {
		throw new Error(
			`Modellen ${deps.llmProvider}/${deps.llmModel} ble ikke funnet i ${deps.piAgentDir}/models.json.`,
		);
	}

	const bunn = await lastSystemPrompt(deps);
	const systemPrompt = `${bunn}\n\n## Modus\n\n${modusTekst}\n\n${opp.systemTillegg}`;

	const resourceLoader = new DefaultResourceLoader({
		cwd: deps.arbeidsmappe,
		agentDir: deps.piAgentDir,
		systemPromptOverride: () => systemPrompt,
		// Unngå at ~/.pi/agent/APPEND_SYSTEM.md eller lign. blir med inn.
		appendSystemPromptOverride: () => [],
	});
	await resourceLoader.reload();

	// Verktøy per modus — i plan-modus eksplisitt uten write/edit.
	const verktøy = opp.modus === "plan" ? LESEVERKTØY : SKRIVEVERKTØY;

	const { session } = await createAgentSession({
		cwd: deps.arbeidsmappe,
		agentDir: deps.piAgentDir,
		modelRuntime,
		model,
		// qwen4-35b via llama.cpp avviser reasoning_effort (400), slik at
		// thinkingLevel er skrudd av.
		thinkingLevel: "off",
		tools: verktøy,
		...(opp.modus === "plan" ? { excludeTools: ["write", "edit"] } : {}),
		sessionManager: SessionManager.inMemory(),
		resourceLoader,
	});

	// framdrift: verktøykall undervegs — logga og sendt til kalldar (Slack).
	session.subscribe((e) => {
		if (e.type === "tool_execution_start") {
			const hendelse: Framdriftshendelse = {
				type: "tool_start",
				toolName: e.toolName,
				detalj: detaljForVerktøy(e.toolName, e.args),
			};
			deps.logger.log("framdrift", { fase: "tool_start", verktøy: hendelse.toolName, detalj: hendelse.detalj });
			opp.onProgress?.(hendelse);
		} else if (e.type === "tool_execution_end") {
			deps.logger.log("framdrift", {
				fase: "tool_slutt",
				verktøy: e.toolName,
				varighet_ms: e.durationMs ?? 0,
				feil: e.isError || undefined,
			});
		}
	});

	let timer: NodeJS.Timeout | undefined;
	try {
		const timeout = new Promise<never>((_, avlys) => {
			timer = setTimeout(
				() => avlys(new Error(`Timeout: agent tok lengre enn ${deps.timeoutMs} ms`)),
				deps.timeoutMs,
			);
			timer.unref?.();
		});
		await Promise.race([session.prompt(opp.forespørsel), timeout]);
		// pi kaster ikke på API-feil — feilen står som assistant-melding med
		// stopReason "error". Utan denne sjekken ville vi sett et tomt svar.
		for (let i = session.state.messages.length - 1; i >= 0; i--) {
			const m = session.state.messages[i] as
				| { role?: string; stopReason?: string; errorMessage?: string }
				| undefined;
			if (m?.role !== "assistant") continue;
			if (m.stopReason === "error" && m.errorMessage) {
				throw new Error(`LLM-feil: ${m.errorMessage.slice(0, 500)}`);
			}
			break;
		}
		const svar = session.getLastAssistantText()?.trim() ?? "";
		if (svar.length === 0) {
			throw new Error("Agenten ga tomt svar");
		}
		deps.logger.log("agent_done", { modus: opp.modus, varighet_ms: Date.now() - start, svar_tegn: svar.length });
		return { svar, varighetMs: Date.now() - start };
	} catch (e) {
		deps.logger.log("agent_feil", {
			modus: opp.modus,
			feil: e instanceof Error ? e.message : String(e),
			varighet_ms: Date.now() - start,
		});
		throw e;
	} finally {
		if (timer) clearTimeout(timer);
		session.dispose();
	}
}

/** Agenter med én gang — én per tråd, ikke gjenbrukt. */
export function lagAgent(deps: AgentDeps): {
	/** Lager en implementasjonsplan fra en Jira-sak + eventuelle kommentarer. */
	lagPlan(forespørsel: string, onProgress?: (h: Framdriftshendelse) => void): Promise<AgentResultat>;
	/** Justerer en eksisterende plan basert på nye kommentarer. */
	justerPlan(plan: string, tilbakemeldinger: string, onProgress?: (h: Framdriftshendelse) => void): Promise<AgentResultat>;
	/** Kjører en operasjon i implementasjonsmodus (commit/PR/korrigering). */
	kjørImplementasjon(forespørsel: string, onProgress?: (h: Framdriftshendelse) => void): Promise<AgentResultat>;
} {
	return {
		async lagPlan(forespørsel, onProgress) {
			return kjørAgent(
				deps,
				{
					modus: "plan",
					systemTillegg: [
						"Lag ein konkret implementasjonsplan for Jira-saka basert på førespurnaden.",
						"Undersøk kodebasen med lesetilgang (read/grep/find/ls/bash) for å gjøre planen konkret:",
						"hvilke filer som endres, hvilke steg som trengs, og hvordan testen kjøres.",
						"Planen skrives som Markdown med overskrifter og punktliste — den blir",
						"kommentert rett på Jira-saken, slik at den skal være lettlest der.",
					].join(" "),
					forespørsel,
					onProgress,
				},
			);
		},
		async justerPlan(plan, tilbakemeldinger, onProgress) {
			return kjørAgent(
				deps,
				{
					modus: "plan",
					systemTillegg: [
						"Du har en eksisterende implementasjonsplan og nye tilbakemeldinger som skal innarbeides.",
						"Returner den HELE, oppdaterte planen som Markdown — ikke bare endringene.",
					].join(" "),
					forespørsel: `## Eksisterende plan\n\n${plan}\n\n## Nye tilbakemeldinger\n\n${tilbakemeldinger}`,
					onProgress,
				},
			);
		},
		async kjørImplementasjon(forespørsel, onProgress) {
			return kjørAgent(
				deps,
				{
					modus: "implementasjon",
					systemTillegg: [
						"Du implementerer ein godkjent plan i working-repoet.",
						"Lag små, samanhangande commit-er etter kvart delmål: selektiv staging og",
						"commit med beskrivande melding på norsk. Aldri push til main — jobb på",
						"eiga feature-grein.",
						"Når beskjeda seier /lag-pr: push greina og opne PR mot main med gh pr create.",
						"Når beskjeda seier /korriger-tilbakemeldinger-i-pr: les PR-kommenterar med",
						"`gh pr view --comments`, korriger, commit og push.",
					].join(" "),
					forespørsel,
					onProgress,
				},
			);
		},
	};
}