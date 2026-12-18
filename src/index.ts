/**
 * Inngangspunkt: les config, sjekk tryggleiksmekanismar, sync repo,
 * start Slack-listener og Jira-pollar.
 *
 * DRY_RUN=1: ingen ekstern I/O — brukt av smoke-test.
 */

import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const kjøt = promisify(execFile);

import { loadConfig, validerConfig, manglendeNokler, type Config } from "./config.js";
import { createLogger } from "./logger.js";
import { rensHemmeligheterFraMiljø } from "./hemmeligheter.js";
import { normaliserHttpDispatcher, unntaLlmFraProxy } from "./nettverk.js";
import { lagSlotvakt } from "./slot.js";
import { lagKo } from "./ko.js";
import { JiraKlient } from "./jira.js";
import { Fabrikktilstand } from "./fabrikk.js";
import { startSlack, type SlackDeps } from "./slack.js";
import {
	håndterTrådMelding,
	pollJiraKommentarer,
	svarITrad,
	type JobberDeps,
	type TrådMelding,
} from "./jobber.js";
import { type AgentDeps, type Framdriftshendelse } from "./agent.js";

const PAKROTE = join(fileURLToPath(import.meta.url), "../..");

/** Tryggleikssjekk: GitHub-tokenet må vere read-only (skriv → hard feil). */
export async function sjekkGitHubToken(config: Config, logger: ReturnType<typeof createLogger>): Promise<void> {
	if (config.dryRun) {
		logger.log("varsel", { handling: "token_sjekk", status: "hoppet_over_dry_run" });
		return;
	}
	if (!config.githubToken) {
		// I sbx-opplegget ligg GitHub-auth som service-secret i sbx-proxyen;
		// sandkassen ser aldri tokenet, og skriving blokkerast av policy.
		logger.log("varsel", { handling: "token_sjekk", status: "hoppet_over_github_secret" });
		return;
	}
	const script = join(PAKROTE, "scripts", "sjekk-token.sh");
	try {
		const { stdout } = await kjøt("bash", [script], {
			env: { ...process.env, GITHUB_TOKEN: config.githubToken, GITHUB_REPO: config.githubRepo, GITHUB_API_URL: config.githubApiUrl },
			timeout: 60_000,
		});
		logger.log("startup", { handling: "token_sjekk", stdout: stdout.trim().slice(0, 500) });
	} catch (e) {
		logger.log("error", { handling: "token_sjekk", feil: e instanceof Error ? e.message : String(e) });
		throw new Error(`Tryggleikssjekk mislykkastes: ${e instanceof Error ? e.message : String(e)}`);
	}
}

/** Clone/pull repoet agenten jobbar i. */
export async function syncRepo(config: Config, logger: ReturnType<typeof createLogger>): Promise<void> {
	if (config.dryRun) {
		logger.log("varsel", { handling: "repo_sync", status: "hoppet_over_dry_run" });
		return;
	}
	const cloned = await kjøt("git", ["clone", `https://github.com/${config.githubRepo}.git`, config.arbeidsmappe]).then(
		() => true,
		() => false,
	);
	if (!cloned) {
		await kjøt("git", ["-C", config.arbeidsmappe, "pull", "--ff-only"]);
	}
	mkdirSync(config.arbeidsmappe, { recursive: true });
	logger.log("sync", { handling: "repo", repo: config.githubRepo, mappe: config.arbeidsmappe });
}

export async function main(env: NodeJS.ProcessEnv = process.env): Promise<void> {
	const logger = createLogger({ file: env["LOG_FILE"]?.trim() || join(PAKROTE, "server.log") });

	// 1. Les config — manglar nøklar: logg og (utanfor dry-run) fortel brukaren.
	let config: Config | null = null;
	let konfigFeil: string[] = [];
	try {
		config = loadConfig(env);
		konfigFeil = validerConfig(config);
		if (konfigFeil.length > 0) {
			throw new Error(konfigFeil.join("; "));
		}
	} catch (e) {
		const melding = e instanceof Error ? e.message : String(e);
		logger.log("error", { handling: "oppsett", feil: melding });
		if (!env["DRY_RUN"]) {
			// Spør brukeren om det som mangler, i staden for å krasje tapt.
			const mangel = manglendeNokler(env);
			const tekst =
				`🏭 Programvarefabrikken.starten feiler: ${melding}\n` +
				(mangel.length > 0 ? `Manglar miljøvariablar: ${mangel.join(", ")}.\n` : "") +
				`Set dei i .env på verts (sjå .env.example) og start på nytt med scripts/run.sh.`;
			// Best efort: logg + best innsats-varsel til kanalen (krev berre bot-token).
			try {
				if (env["SLACK_BOT_TOKEN"] && env["SLACK_KANAL"]) {
					const { WebClient } = await import("@slack/web-api");
					const client = new WebClient(env["SLACK_BOT_TOKEN"]);
					await client.chat.postMessage({ channel: env["SLACK_KANAL"], text: tekst });
				}
			} catch (e2) {
				logger.log("error", { handling: "oppsett_varsel", feil: e2 instanceof Error ? e2.message : String(e2) });
			}
			console.error(tekst);
			process.exitCode = 1;
			return;
		}
		throw new Error(melding);
	}
	const aktivConfig = config;

	logger.log("startup", { komponent: "fabrikk", repo: aktivConfig.githubRepo, dry_run: aktivConfig.dryRun });

	// 2. Tryggleiksmekanismar: read-only GitHub-token, LLM utanom proxy.
	await sjekkGitHubToken(aktivConfig, logger);
	normaliserHttpDispatcher();
	unntaLlmFraProxy(aktivConfig.llmBaseUrl);
	if (!aktivConfig.dryRun) {
		// Rydd hemmelege nøklar fra barneprosess-miljøet (git/gh/arbitrary tools).
		const fjerna = rensHemmeligheterFraMiljø();
		if (fjerna.length > 0) logger.log("varsel", { handling: "hemmeligheter_rensa", nøkler: fjerna });
	}

	// 3. Repo-sync: clone/pull av target-repoet.
	await syncRepo(aktivConfig, logger);

	// 4. Kø + slotvakt + Jira-klient + tilstand.
	const slotvakt = aktivConfig.dryRun ? undefined : lagSlotvakt({
		llmBaseUrl: aktivConfig.llmBaseUrl,
		modell: aktivConfig.llmModel,
		logger,
	});
	const ko = lagKo(slotvakt?.ventTilLedig);
	const jira = new JiraKlient({
		site: aktivConfig.jiraSite,
		login: aktivConfig.jiraLogin,
		apiTokenStub: aktivConfig.jiraApiTokenStub,
	});
	const tilstand = await Fabrikktilstand.oprett(join(PAKROTE, "fabrikk-state.json"));

	// Slack-post-funksjon: fyllast inn av startSlack via closure — men
	// jobber-laget treng post før Slack er oppe? Nei: meldingar kjem berre
	// frå Slack, så post kan wireast her mot ein seinbunden klient.
	let postSlack: JobberDeps["post"] = async () => {
		throw new Error("Slack er ikkje starta ennå");
	};

	const agent: AgentDeps = {
		arbeidsmappe: aktivConfig.arbeidsmappe,
		piAgentDir: aktivConfig.piAgentDir,
		systemPromptPath: join(PAKROTE, "prompt", "systemprompt.md"),
		llmProvider: "llama.cpp",
		llmModel: aktivConfig.llmModel,
		timeoutMs: aktivConfig.agentTimeoutMs,
		logger,
	};

	const deps: JobberDeps = {
		config: aktivConfig,
		logger,
		ko,
		jira,
		tilstand,
		agent,
		post: (channel, threadTs, payload) => postSlack(channel, threadTs, payload),
	};

	const slackDeps: SlackDeps = {
		botToken: aktivConfig.slackBotToken,
		appToken: aktivConfig.slackAppToken,
		signingSecret: aktivConfig.slackSigningSecret,
		kanal: aktivConfig.slackKanal,
		logger,
		ko,
		ventPåLedigSlot: slotvakt?.ventTilLedig,
		settPost: (post) => {
			postSlack = post;
		},
		håndterMelding: async (hendelse) => {
			if (aktivConfig.dryRun) {
				logger.log("varsel", { handling: "dry_run_hendelse", channel: hendelse.channel, user: hendelse.userId });
				return false;
			}
			const melding: TrådMelding = {
				channel: hendelse.channel,
				threadTs: hendelse.threadTs,
				tekst: hendelse.tekst,
				userId: hendelse.userId,
				onFramdrift: (h: Framdriftshendelse) => {
					void svarITrad(deps, hendelse.channel, hendelse.threadTs, h.detalj).catch(() => {});
				},
			};
			return håndterTrådMelding(deps, melding);
		},
	};

	if (aktivConfig.dryRun) {
		logger.log("startup", { komponent: "fabrikk", status: "dry_run_ok" });
		return;
	}

	// 5. Jira-poll: nye kommentarer på plan-saker → juster plan.
	const pollTimer = setInterval(() => {
		void pollJiraKommentarer(deps).catch((e) =>
			logger.log("error", { handling: "jira_poll", feil: e instanceof Error ? e.message : String(e) }),
		);
	}, aktivConfig.jiraPollMs);
	pollTimer.unref?.();

	// 6. Start Slack.
	await startSlack(slackDeps);
	logger.log("startup", { komponent: "fabrikk", status: "klar" });
}

// Direct-run: `node dist/index.js`
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
	main().catch((e) => {
		console.error("Fabrikken starta ikkje:", e instanceof Error ? e.message : String(e));
		process.exit(1);
	});
}