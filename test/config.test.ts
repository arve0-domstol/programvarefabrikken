/**
 * Testar for config.ts — miljølesing, defaultverdiar og validering.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, manglendeNokler, validerConfig, PAKREVDE_NOKLER } from "../src/config.ts";

const GRUNNENV: NodeJS.ProcessEnv = {
	SLACK_BOT_TOKEN: "xoxb-test",
	SLACK_APP_TOKEN: "xapp-test",
	SLACK_KANAL: "C0123456789",
	GITHUB_REPO: "test-org/test-repo",
	JIRA_SITE: "domstolene.atlassian.net",
	JIRA_LOGIN: "tester@example.com",
};

describe("loadConfig", () => {
	it("leser påkrevde verdiar med default for resten", () => {
		const config = loadConfig({ ...GRUNNENV });
		assert.equal(config.slackKanal, "C0123456789");
		assert.equal(config.githubRepo, "test-org/test-repo");
		assert.equal(config.llmBaseUrl, "http://localhost:8080/v1");
		assert.equal(config.llmModel, "qwen4-35b");
		assert.equal(config.agentTimeoutMs, 900_000);
		assert.equal(config.jiraPollMs, 60_000);
		assert.equal(config.dryRun, false);
		// GitHub-token er valfritt (service-secret i sbx-proxyen).
		assert.equal(config.githubToken, "");
	});

	it("kastar på mangla påkravd nøkkel", () => {
		const env = { ...GRUNNENV } as NodeJS.ProcessEnv;
		delete env["SLACK_APP_TOKEN"];
		assert.throws(() => loadConfig(env), /SLACK_APP_TOKEN/);
	});

	it("validerer positive heiltal", () => {
		assert.throws(() => loadConfig({ ...GRUNNENV, AGENT_TIMEOUT_MS: "-5" }), /positivt heiltal/);
		assert.throws(() => loadConfig({ ...GRUNNENV, AGENT_TIMEOUT_MS: "abc" }), /positivt heiltal/);
	});

	it("DRY_RUN=1 skru av ekstern I/O", () => {
		assert.equal(loadConfig({ ...GRUNNENV, DRY_RUN: "1" }).dryRun, true);
	});
});

describe("manglendeNokler", () => {
	it("listar manglande påkrevde nøkler", () => {
		assert.deepEqual(manglendeNokler({ ...GRUNNENV }), []);
		const env = { ...GRUNNENV } as NodeJS.ProcessEnv;
		delete env["JIRA_LOGIN"];
		assert.deepEqual(manglendeNokler(env), ["JIRA_LOGIN"]);
	});

	it("GITHUB_TOKEN er ikkje på krava", () => {
		assert.ok(!PAKREVDE_NOKLER.includes("GITHUB_TOKEN"));
	});
});

describe("validerConfig", () => {
	it("godtar gyldig konfig", () => {
		assert.deepEqual(validerConfig(loadConfig({ ...GRUNNENV })), []);
	});

	it("avvisar dårleg JIRA_SITE", () => {
		const config = { ...loadConfig({ ...GRUNNENV }), jiraSite: "ikkje ein vert !!" };
		const feil = validerConfig(config);
		assert.ok(feil.some((f) => f.includes("JIRA_SITE")));
	});

	it("avviser dårleg GITHUB_REPO", () => {
		const config = { ...loadConfig({ ...GRUNNENV }), githubRepo: "berre-eit-namn" };
		const feil = validerConfig(config);
		assert.ok(feil.some((f) => f.includes("GITHUB_REPO")));
	});
});