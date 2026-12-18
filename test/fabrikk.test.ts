/**
 * Testar for fabrikk.ts — statmaskin, kommandoparsing og vedvarande lagring.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	KOMMANDOER,
	Fabrikktilstand,
	finnJiraNøkkel,
	kanGåTil,
	lagFilTilstand,
	parseKommando,
	trådNøkkel,
} from "../src/fabrikk.ts";

describe("parseKommando", () => {
	it("kjenner kommandoar med omgjevande tekst", () => {
		assert.equal(parseKommando(`okay, kjør ${KOMMANDOER.start} no`), KOMMANDOER.start);
		assert.equal(parseKommando(KOMMANDOER.commit), KOMMANDOER.commit);
	});

	it("returnerer null for vanleg tekst", () => {
		assert.equal(parseKommando("denne saka ser bra ut, takk!"), null);
	});

	it("start-implementasjon vinn framfor delstrengar", () => {
		// /start-implementasjon inneheld ikkje /git-commit, men sjekk rekkjefølgje
		assert.equal(parseKommando(`${KOMMANDOER.start}`), KOMMANDOER.start);
	});
});

describe("finnJiraNøkkel", () => {
	it("finner nøkkel i fritekst", () => {
		assert.equal(finnJiraNøkkel("jobb med DOM-123 takk"), "DOM-123");
		assert.equal(finnJiraNøkkel("PLAT-42"), "PLAT-42");
	});

	it("forvekslar ikkje små bokstavar eller tal utan prefiks", () => {
		assert.equal(finnJiraNøkkel("issue-123 og api-9"), null);
	});
});

describe("kanGåTil (statmaskin)", () => {
	it("løyve overgangar langs happy path", () => {
		assert.ok(kanGåTil("ny", "planlegger"));
		assert.ok(kanGåTil("planlegger", "venter_kommentarer"));
		assert.ok(kanGåTil("venter_kommentarer", "under_implementasjon"));
		assert.ok(kanGåTil("under_implementasjon", "ferdig"));
		assert.ok(kanGåTil("venter_kommentarer", "planlegger")); // plan-justering
	});

	it("stengjer av etter ferdig", () => {
		assert.ok(kanGåTil("ferdig", "ferdig"));
		assert.ok(!kanGåTil("ferdig", "ny"));
		assert.ok(!kanGåTil("ferdig", "planlegger"));
	});

	it("avvisar snarvegar", () => {
		assert.ok(!kanGåTil("ny", "under_implementasjon"));
		assert.ok(!kanGåTil("planlegger", "ferdig"));
	});
});

describe("Fabrikktilstand", () => {
	it("set og hentar per tråd", async () => {
		const dir = await mkdtemp(join(tmpdir(), "fabrikk-test-"));
		try {
			const fil = join(dir, "fabrikk-state.json");
			const tilstand = await Fabrikktilstand.oprett(fil);
			assert.equal(tilstand.hent("C1", "t1"), undefined);
			const ny = await tilstand.sett("C1", "t1", { fase: "planlegger", jiraNøkkel: "DOM-1" });
			assert.equal(ny.fase, "planlegger");
			assert.equal(ny.jiraNøkkel, "DOM-1");
			assert.equal(tilstand.hent("C1", "t1")?.jiraNøkkel, "DOM-1");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("kastar på ugyldig faseovergang", async () => {
		const dir = await mkdtemp(join(tmpdir(), "fabrikk-test-"));
		try {
			const tilstand = await Fabrikktilstand.oprett(join(dir, "state.json"));
			await tilstand.sett("C1", "t1", { fase: "ny", jiraNøkkel: "DOM-2" });
			await assert.rejects(
				() => tilstand.sett("C1", "t1", { fase: "ferdig" }),
				/Ugyldig faseovergang/,
			);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("iFase grupperer per tråd", async () => {
		const dir = await mkdtemp(join(tmpdir(), "fabrikk-test-"));
		try {
			const tilstand = await Fabrikktilstand.oprett(join(dir, "state.json"));
			await tilstand.sett("C1", "t1", { fase: "planlegger", jiraNøkkel: "DOM-3" });
			await tilstand.sett("C1", "t1", { fase: "venter_kommentarer" });
			await tilstand.sett("C1", "t2", { fase: "ny" });
			const iFase = tilstand.iFase("venter_kommentarer");
			assert.equal(iFase.length, 1);
			assert.equal(iFase[0]?.channel, "C1");
			assert.equal(iFase[0]?.threadTs, "t1");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("tilstand overlever ein ny instans (fil-lagring)", async () => {
		const dir = await mkdtemp(join(tmpdir(), "fabrikk-test-"));
		try {
			const fil = join(dir, "state.json");
			const første = await Fabrikktilstand.oprett(fil);
			await første.sett("C9", "t9", { fase: "planlegger", jiraNøkkel: "DOM-4" });
			// Vent på den sekvensielle lagringslåsa.
			await første.sett("C9", "t9", {});
			const andre = await Fabrikktilstand.oprett(fil);
			assert.equal(andre.hent("C9", "t9")?.jiraNøkkel, "DOM-4");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe("lagFilTilstand", () => {
	it("les() gir tom objekt ved manglande/korrupt fil", async () => {
		const dir = await mkdtemp(join(tmpdir(), "fabrikk-lagring-"));
		try {
			const lagring = lagFilTilstand(join(dir, "finnes-ikkje.json"));
			assert.deepEqual(await lagring.les(), {});
			await lagring.lagre({ "C1:t1": { fase: "ny", oppdatert: "nå" } });
			const data = await lagFilTilstand(join(dir, "finnes-ikkje.json")).les();
			assert.equal((data["C1:t1"] as { fase: string }).fase, "ny");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe("trådNøkkel", () => {
	it("er stabil og entydig", () => {
		assert.equal(trådNøkkel("C1", "t1"), "C1:t1");
		assert.notEqual(trådNøkkel("C1", "t1"), trådNøkkel("C1", "t2"));
	});
});