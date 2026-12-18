/**
 * Config via miljøvariabler.
 *
 * Hemmeligheter leses kun fra miljø (injisert i sandkassen frå .env-fila
 * som scripts/run.sh kopierer inn), aldri frå repoet eller prompter.
 * Sandkassen ser aldri ekte token — proxyen byter plassheldarar mot
 * ekte token i utgåande kall.
 */

export interface Config {
	/** Slack Bot User OAuth Token (xoxb-...) */
	slackBotToken: string;
	/** Slack App-Level Token for Socket Mode (xapp-...) */
	slackAppToken: string;
	/** Slack signing secret (validerer events; tom i Socket Mode) */
	slackSigningSecret: string;
	/** Kanalen fabrikken lytter etter førespurnader (kanal-ID, C...) */
	slackKanal: string;
	/** GitHub-token; tom i sbx-opplegget (auth som service-secret i proxyen) */
	githubToken: string;
	/** GitHub API base (kan overstyres i test/mirror) */
	githubApiUrl: string;
	/** Repo fabrikken jobbar i (owner/navn), klona inn i arbeidsmappe */
	githubRepo: string;
	/** Arbeidsmappe for agenten (klonaet repo) */
	arbeidsmappe: string;
	/** Jira-site, t.d. domstolene.atlassian.net */
	jiraSite: string;
	/** Jira-brukar (epost) for Basic auth stub */
	jiraLogin: string;
	/** Jira API-tokenstub (ATATT…-prefiks + plassheldar) */
	jiraApiTokenStub: string;
	/** pi-konfig-mappe (models.json) */
	piAgentDir: string;
	/** OpenAI-kompatibel endpoint for LLM-en */
	llmBaseUrl: string;
	/** Modell-id i pi (provider "llama.cpp") */
	llmModel: string;
	/** Timeout per KI-kall (ms) */
	agentTimeoutMs: number;
	/** Intervall for polling av Jira-kommentarer på planen (ms) */
	jiraPollMs: number;
	/** ndjson-loggfil */
	logFile: string;
	/** Dry-run: ingen ekstern I/O, bare logg (brukt av smoke-test) */
	dryRun: boolean;
}

const PAKROTE_MAPPE = new URL("..", import.meta.url).pathname;

function required(env: NodeJS.ProcessEnv, key: string): string {
	const value = env[key]?.trim();
	if (!value) {
		throw new Error(`Mangla miljøvariabel: ${key}`);
	}
	return value;
}

function optional(env: NodeJS.ProcessEnv, key: string, fallback: string): string {
	const value = env[key]?.trim();
	return value && value.length > 0 ? value : fallback;
}

function optionalInt(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
	const value = env[key]?.trim();
	if (!value) return fallback;
	const n = Number.parseInt(value, 10);
	if (!Number.isFinite(n) || n <= 0) {
		throw new Error(`Miljøvariabel ${key} må vere eit positivt heiltal, fekk: ${value}`);
	}
	return n;
}

/**
 * Påkrevde nøkler for full drift.
 *
 * GITHUB_TOKEN er bevisst IKKE på lista: i sbx-opplegget ligg GitHub-auth
 * som service-secret i sbx ('sbx secret set github --sandbox …'), som
 * proxyen bruker på vegne av sandkassen.
 *
 * SLACK_SIGNING_SECRET trengst ikkje i Socket Mode.
 */
export const PAKREVDE_NOKLER = [
	"SLACK_BOT_TOKEN",
	"SLACK_APP_TOKEN",
	"SLACK_KANAL",
	"JIRA_SITE",
	"JIRA_LOGIN",
] as const;

export function manglendeNokler(env: NodeJS.ProcessEnv = process.env): string[] {
	return PAKREVDE_NOKLER.filter(
		(key: (typeof PAKREVDE_NOKLER)[number]) => !env[key]?.trim(),
	);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
	return {
		slackBotToken: required(env, "SLACK_BOT_TOKEN"),
		slackAppToken: required(env, "SLACK_APP_TOKEN"),
		slackSigningSecret: optional(env, "SLACK_SIGNING_SECRET", ""),
		slackKanal: required(env, "SLACK_KANAL"),
		githubToken: optional(env, "GITHUB_TOKEN", ""),
		githubApiUrl: optional(env, "GITHUB_API_URL", "https://api.github.com"),
		githubRepo: required(env, "GITHUB_REPO"),
		arbeidsmappe: optional(env, "ARBEIDSMAPPE", "/home/agent/fabrikk/repo"),
		jiraSite: required(env, "JIRA_SITE"),
		jiraLogin: required(env, "JIRA_LOGIN"),
		jiraApiTokenStub: optional(env, "JIRA_API_TOKEN_STUB", ""),
		piAgentDir: optional(env, "PI_AGENT_DIR", `${PAKROTE_MAPPE}pi-config`),
		llmBaseUrl: optional(env, "LLM_BASE_URL", "http://localhost:8080/v1"),
		llmModel: optional(env, "LLM_MODEL", "qwen4-35b"),
		agentTimeoutMs: optionalInt(env, "AGENT_TIMEOUT_MS", 900_000),
		jiraPollMs: optionalInt(env, "JIRA_POLL_MS", 60_000),
		logFile: optional(env, "LOG_FILE", `${PAKROTE_MAPPE}server.log`),
		dryRun: env["DRY_RUN"] === "1",
	};
}

export function validerConfig(config: Config): string[] {
	const feil: string[] = [];
	if (!/^(https?:\/\/)?[\w.-]+\.[a-z]{2,}(\/|$)/i.test(config.jiraSite)) {
		feil.push(`JIRA_SITE må vere ein URL eller vert, fekk: ${config.jiraSite}`);
	}
	if (!/^[\w.-]+\/[\w.-]+$/.test(config.githubRepo)) {
		feil.push(`GITHUB_REPO må vere owner/navn, fekk: ${config.githubRepo}`);
	}
	return feil;
}