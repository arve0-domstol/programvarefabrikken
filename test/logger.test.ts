import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger, renderLinje } from "../src/logger.ts";

test("renderLinje formaterer key=value med anførsel ved whitespace", () => {
	const linje = renderLinje("2026-02-14T10:23:45.123Z", "app_mention", {
		channel: "C123",
		text: "to ord",
		tall: 5,
	});
	assert.equal(linje, '10:23:45 app_mention channel=C123 text="to ord" tall=5');
});

test("loger til både stdout og ndjson-fil, med samme objekt", () => {
	const dir = mkdtempSync(join(tmpdir(), "logg-test-"));
	const fil = join(dir, "server.log");
	const linjer: string[] = [];
	const logger = createLogger({
		file: fil,
		write: (l) => linjer.push(l),
		now: () => new Date("2026-02-14T10:23:45.123Z"),
	});

	logger.log("app_mention", { channel: "C123", text: "hvem eier auth?" });
	logger.log("agent_done", { varighet_ms: 42 });
	logger.lukk();

	// Terminal: to linjer, lettleste.
	assert.equal(linjer.length, 2);
	assert.match(linjer[0]!, /^10:23:45 app_mention channel=C123 text="hvem eier auth\?"$/);

	// Ndjson: to gyldige JSON-objekter, like felt som terminalformatet.
	const ndjson = readFileSync(fil, "utf8").trim().split("\n").map((l) => JSON.parse(l));
	assert.equal(ndjson.length, 2);
	assert.equal(ndjson[0]!.type, "app_mention");
	assert.equal(ndjson[0]!.channel, "C123");
	assert.equal(ndjson[0]!.text, "hvem eier auth?");
	assert.equal(ndjson[1]!.varighet_ms, 42);
});
