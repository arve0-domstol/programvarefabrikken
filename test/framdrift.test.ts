/**
 * Testar av framdriftsformatering: detaljForVerktøy (agent.ts)
 * og framdriftTekst (slack.ts).
 */
import assert from "node:assert/strict";
import test from "node:test";

import { detaljForVerktøy, framdriftTekst, TEKST_PROSESSERER } from "../src/framdrift.ts";

test("detaljForVerktøy: read/grep/find/ls/bash", () => {
	assert.equal(detaljForVerktøy("read", { path: "src/agent.ts" }), "src/agent.ts");
	assert.equal(detaljForVerktøy("grep", { pattern: "class Foo", path: "src/" }), "class Foo i src/");
	assert.equal(detaljForVerktøy("find", { pattern: "*.ts" }), "*.ts");
	assert.equal(detaljForVerktøy("ls", { path: "/kodebase" }), "/kodebase");
	assert.equal(detaljForVerktøy("bash", { command: "codegraph query  foo\n  bar" }), "codegraph query foo bar");
});

test("detaljForVerktøy: ukjente verktøy og tomme args", () => {
	assert.equal(detaljForVerktøy("noe", {}), "");
	assert.equal(detaljForVerktøy("noe", undefined), "");
	assert.equal(detaljForVerktøy("bash", { command: "x".repeat(200) }).length, 118); // 117 + …
});

test("framdriftTekst: tool_start", () => {
	assert.equal(
		framdriftTekst({ type: "tool_start", toolName: "read", detalj: "src/agent.ts" }),
		"🔧 read — `src/agent.ts`",
	);
	assert.equal(framdriftTekst({ type: "tool_start", toolName: "bash", detalj: "" }), "🔧 bash");
});

test("TEKST_PROSESSERER er prosesseringsmeldinga i DM", () => {
	assert.match(TEKST_PROSESSERER, /Prosesserer forespørsel/);
});
