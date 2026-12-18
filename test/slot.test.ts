/** Testar av slot-vakta: GET /slots-parsing, URL-utleiing og poll-atferd. */
import assert from "node:assert/strict";
import test from "node:test";

import { erSlotsOpptatt, slotsUrl, lagSlotvakt } from "../src/slot.ts";
import type { Logger } from "../src/logger.ts";

function samlLogger(): { logger: Logger; linjer: { type: string; felter: Record<string, unknown> }[] } {
	const linjer: { type: string; felter: Record<string, unknown> }[] = [];
	return {
		linjer,
		logger: {
			log: (type, felter) => linjer.push({ type, felter: (felter ?? {}) as Record<string, unknown> }),
			lukk: () => {},
		},
	};
}

test("slotsUrl: fjernar /v1, legg til /slots og ?model=", () => {
	assert.equal(slotsUrl("http://100.90.19.108:8080/v1"), "http://100.90.19.108:8080/slots");
	assert.equal(slotsUrl("http://host:8080"), "http://host:8080/slots");
	assert.equal(slotsUrl("http://host:8080/v1", "qwen4-35b"), "http://host:8080/slots?model=qwen4-35b");
	assert.equal(slotsUrl("http://host:8080/v1", ""), "http://host:8080/slots");
});

test("erSlotsOpptatt: array- og objektformat", () => {
	assert.equal(erSlotsOpptatt([{ is_processing: false }, { is_processing: false }]), false);
	assert.equal(erSlotsOpptatt([{ is_processing: false }, { is_processing: true }]), true);
	assert.equal(erSlotsOpptatt({ slots: [{ is_processing: true }] }), true);
	assert.equal(erSlotsOpptatt({ is_processing: true }), true);
	assert.equal(erSlotsOpptatt(null), false);
	assert.equal(erSlotsOpptatt("drit"), false);
});

test("slotvakt: pollar til is_processing er false", async () => {
	const { logger, linjer } = samlLogger();
	let kall = 0;
	const fetchFake = (async () => {
		kall += 1;
		return new Response(JSON.stringify([{ is_processing: kall < 4 }]));
	}) as unknown as typeof fetch;

	await lagSlotvakt({ llmBaseUrl: "http://host:8080/v1", logger: logger, intervallMs: 1, hent: fetchFake })
		.ventTilLedig();

	assert.equal(kall, 4); // 3 opptatt + 1 ledig
	assert.ok(linjer.some((l) => l.felter["status"] === "opptatt"));
	assert.ok(linjer.some((l) => l.felter["status"] === "ledig"));
});

test("slotvakt: fail-open når /slots ikkje finst (404)", async () => {
	const { logger, linjer } = samlLogger();
	let kall = 0;
	const fetchFake = (async () => {
		kall += 1;
		return new Response("nope", { status: 404 });
	}) as unknown as typeof fetch;

	const start = Date.now();
	await lagSlotvakt({ llmBaseUrl: "http://host:8080/v1", logger: logger, intervallMs: 1, hent: fetchFake })
		.ventTilLedig();
	assert.ok(Date.now() - start < 1000, "skal ikkje blokkere lenge");
	assert.equal(kall, 1);
	assert.ok(linjer.some((l) => l.type === "slot" && l.felter["status"] === "ukjend"));
});

test("slotvakt: loggar ikkje når serveren alt er ledig", async () => {
	const { logger, linjer } = samlLogger();
	const fetchFake = (async () => new Response(JSON.stringify([{ is_processing: false }]))) as unknown as typeof fetch;
	await lagSlotvakt({ llmBaseUrl: "http://host:8080/v1", logger: logger, intervallMs: 1, hent: fetchFake })
		.ventTilLedig();
	assert.equal(linjer.length, 0);
});
