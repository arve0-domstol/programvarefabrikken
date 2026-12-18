import test from "node:test";
import assert from "node:assert/strict";
import { lagKo } from "../src/ko.ts";

test("kjører oppgaver i FIFO-rekkefølge, én om gangen", async () => {
	const ko = lagKo();
	const rekkefølge: string[] = [];
	let samtidig = 0;
	let maksSamtidig = 0;

	const lagOppgave = (navn: string, forsinkelse: number) => async () => {
		samtidig += 1;
		maksSamtidig = Math.max(maksSamtidig, samtidig);
		await new Promise((r) => setTimeout(r, forsinkelse));
		rekkefølge.push(navn);
		samtidig -= 1;
	};

	const p1 = ko.enqueue(lagOppgave("a", 30));
	const p2 = ko.enqueue(lagOppgave("b", 5));
	const p3 = ko.enqueue(lagOppgave("c", 5));

	await Promise.all([p1, p2, p3]);
	assert.deepEqual(rekkefølge, ["a", "b", "c"]);
	assert.equal(maksSamtidig, 1, "aldri mer enn én samtidig");
});

test("størrelse og kø-status reflekterer køen", async () => {
	const ko = lagKo();
	assert.equal(ko.størrelse(), 0);
	assert.equal(ko.antaVenter(), 0);

	let frigjør!: () => void;
	const blokkert = new Promise<void>((r) => {
		frigjør = r;
	});

	const første = ko.enqueue(() => blokkert);
	assert.equal(ko.størrelse(), 1, "den kjørende teller med");
	assert.equal(ko.antaVenter(), 0);

	const andre = ko.enqueue(async () => "senere");
	const tredje = ko.enqueue(async () => "verst" );
	assert.equal(ko.størrelse(), 3);
	assert.equal(ko.antaVenter(), 2);

	frigjør();
	assert.equal(await andre, "senere");
	assert.equal(await første, undefined);
	assert.equal(await tredje, "verst");
	assert.equal(ko.størrelse(), 0);
	assert.equal(ko.antaVenter(), 0);
});

test("feil i en oppgave kastes til riktig innkaller uten å låse køen", async () => {
	const ko = lagKo();
	const feil = ko.enqueue(async () => {
		throw new Error("bra");
	});
	const senere = ko.enqueue(async () => "ok");
	await assert.rejects(feil, /bra/);
	assert.equal(await senere, "ok");
	assert.equal(ko.størrelse(), 0);
});

test("varsler om køposisjon når oppgaver legges til og køen minker", async () => {
	const ko = lagKo();
	let frigjør!: () => void;
	const blokkert = new Promise<void>((r) => {
		frigjør = r;
	});
	const posisjonerA: number[] = [];
	const posisjonerB: number[] = [];

	const første = ko.enqueue(() => blokkert);
	const andre = ko.enqueue(async () => undefined, (posisjon) => posisjonerA.push(posisjon));
	const tredje = ko.enqueue(async () => undefined, (posisjon) => posisjonerB.push(posisjon));

	assert.deepEqual(posisjonerA, [1]);
	assert.deepEqual(posisjonerB, [2]);
	frigjør();
	await Promise.all([første, andre, tredje]);

	assert.deepEqual(posisjonerA, [1]);
	assert.deepEqual(posisjonerB, [2, 1]);
});

test("grind blokkerer før oppgåve tekast ut, men ikkje for hoppOverSlot", async () => {
	let slippGrind: () => void = () => {};
	const grind = new Promise<void>((r) => {
		slippGrind = r;
	});
	let grindKalt = 0;
	const ko = lagKo(async () => {
		grindKalt += 1;
		await grind;
	});

	const rekkefølge: string[] = [];
	const a = ko.enqueue(async () => {
		rekkefølge.push("a");
	});
	const b = ko.enqueue(async () => {
		rekkefølge.push("b");
	}, undefined, { hoppOverSlot: true });

	// a er først i køen — grind blokkerer heile draineren.
	await new Promise((r) => setTimeout(r, 20));
	assert.deepEqual(rekkefølge, [], "ingenting skal køyre før grinda slepp");

	slippGrind();
	await a;
	// b ligg bak a, men grind er alt løyst (samme promise) — køyrer.
	await b;
	assert.deepEqual(rekkefølge, ["a", "b"]);
	assert.ok(grindKalt >= 1);
});
