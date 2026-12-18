import test from "node:test";
import assert from "node:assert/strict";
import { splitForSlack } from "../src/split.ts";

test("kort tekst returneres uendret som én del", () => {
	const deler = splitForSlack("Hei på deg!");
	assert.deepEqual(deler, ["Hei på deg!"]);
});

test("tom tekst gir én tom del", () => {
	assert.deepEqual(splitForSlack(""), [""]);
});

test("ingen del overskrider loftet", () => {
	const tekst = Array.from({ length: 500 }, (_, i) => `Linje ${i} med litt mer tekst som fyller opp.`).join("\n");
	const deler = splitForSlack(tekst, 100);
	assert.ok(deler.length > 5, "burde bli mange deler");
	for (const del of deler) {
		assert.ok(del.length <= 100, `del på ${del.length} tegn overskrider 100`);
	}
});

test("fence holdes sammen når det passer", () => {
	const tekst = "Intro\n```ts\nconst x = 1;\n```\nUt";
	assert.deepEqual(splitForSlack(tekst, 100), [tekst]);
});

test("åpen codeblock deles fence-bevisst: lukkes og gjenåpnes", () => {
	const kode = Array.from({ length: 30 }, (_, i) => `const verdi${i} = ${i};`).join("\n");
	const deler = splitForSlack("Intro\n```ts\n" + kode, 80);
	assert.ok(deler.length > 1);
	for (const del of deler) {
		assert.ok(del.length <= 80, `del på ${del.length} overskrider 80`);
	}
	// Alle deler etter første skal inneholde gjenåpnet fence med språk.
	assert.match(deler[0]!, /```ts/);
	for (const del of deler.slice(1)) {
		assert.match(del, /^```ts\n/, "gjenåpnet fence mangler språk");
	}
});

test("meget lang linje splittes på ord der mulig", () => {
	const linje = "ord ".repeat(200).trim();
	const deler = splitForSlack(linje, 50);
	for (const del of deler) {
		assert.ok(del.length <= 50, `del på ${del.length} overskrider 50`);
	}
	assert.equal(deler.join(" ").replace(/\s+/g, " ").trim(), linje);
});

test("umulig lang ord (uten mellomrom) splittes hardt", () => {
	const ord = "a".repeat(250);
	const deler = splitForSlack(ord, 50);
	for (const del of deler) {
		assert.ok(del.length <= 50);
	}
	assert.equal(deler.join(""), ord);
});

test("standardloft er under Slack-taket 4000", () => {
	const tekst = Array.from({ length: 2000 }, (_, i) => `Linje ${i} ${"x".repeat(20)}`).join("\n");
	const deler = splitForSlack(tekst);
	for (const del of deler) {
		assert.ok(del.length <= 4000, `del overskrider Slack-taket: ${del.length}`);
	}
});
