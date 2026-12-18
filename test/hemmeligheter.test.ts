/** Testar av hemmelighets-scrubbing av prosessmiljøet. */
import assert from "node:assert/strict";
import test from "node:test";

import { HemmeligeNøkler, rensHemmeligheterFraMiljø } from "../src/hemmeligheter.ts";

test("rensHemmeligheterFraMiljø: fjerner alle hemmelige nøkler", () => {
	const env: NodeJS.ProcessEnv = {
		...Object.fromEntries(HemmeligeNøkler.map((k) => [k, "hemmeg"])),
		PATH: "/usr/bin",
		GITHUB_ORG: "domstolene",
	};
	const fjernet = rensHemmeligheterFraMiljø(env);
	assert.deepEqual(fjernet.sort(), [...HemmeligeNøkler].sort());
	for (const nøkkel of HemmeligeNøkler) {
		assert.equal(nøkkel in env, false, `${nøkkel} skal vere fjerna`);
	}
	assert.equal(env["PATH"], "/usr/bin");
	assert.equal(env["GITHUB_ORG"], "domstolene");
});

test("rensHemmeligheterFraMiljø: tom miljø er no-op", () => {
	const env: NodeJS.ProcessEnv = {};
	assert.deepEqual(rensHemmeligheterFraMiljø(env), []);
});
