/**
 * Testar for jira.ts — Basic-auth-stub-trikset og ADF-konvertering.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
	adfFraTekst,
	adfTilTekst,
	jiraApiTokenStub,
	jiraAuthHeader,
	jiraBasisUrl,
	jiraPrefiksLengde,
	JiraKlient,
} from "../src/jira.ts";

describe("jiraPrefiksLengde / jiraApiTokenStub", () => {
	it("prefikslengd gjer at len(login: + stub) er deleleg med 3", () => {
		for (const login of ["a@b.no", "navn@example.com", "a", "ab", "abc", "tester@domstolene.no"]) {
			const k = jiraPrefiksLengde(login);
			const stub = jiraApiTokenStub(login);
			const total = Buffer.byteLength(`${login}:${stub}`, "utf8");
			assert.equal(total % 3, 0, `for ${login}: ${total} % 3 !== 0`);
			assert.ok(stub.startsWith("ATATT".slice(0, k)));
			assert.ok(stub.includes("sbxJiraProxyToken0"));
		}
	});

	it("auth-headeren er base64 av login:stub", () => {
		const login = "tester@example.com";
		const stub = jiraApiTokenStub(login);
		const ventet = `Basic ${Buffer.from(`${login}:${stub}`).toString("base64")}`;
		assert.equal(jiraAuthHeader(login, stub), ventet);
	});
});

describe("jiraBasisUrl", () => {
	it("pekler mot api.atlassian.com med cloudId og v3", () => {
		const url = jiraBasisUrl({ site: "domstolene.atlassian.net", login: "a@b.no", apiTokenStub: "" }, "abc-123");
		assert.equal(url, "https://api.atlassian.com/ex/jira/abc-123/rest/api/3");
	});
});

describe("adfTilTekst", () => {
	it("konverterer avsnitt, lister og kode", () => {
		const adf = {
			type: "doc",
			content: [
				{ type: "paragraph", content: [{ type: "text", text: "Hei" }] },
				{
					type: "bulletList",
					content: [
						{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "punkt" }] }] },
					],
				},
				{ type: "codeBlock", content: [{ type: "text", text: "npm test" }] },
			],
		};
		const tekst = adfTilTekst(adf);
		assert.ok(tekst.includes("Hei"));
		assert.ok(tekst.includes("- punkt"));
		assert.ok(tekst.includes("```\nnpm test\n```"));
	});

	it("tom node gir tom tekst", () => {
		assert.equal(adfTilTekst(null), "");
		assert.equal(adfTilTekst(undefined), "");
	});
});

describe("adfFraTekst", () => {
	it("markdown blir til ADF med avsnitt, lister og kode", () => {
		const adf = adfFraTekst("# Tittel\n\n- eitt\n- to\ntekst\n\n```bash\nls\n```");
		assert.equal(adf.type, "doc");
		const typar = adf.content.map((n: { type: string }) => n.type);
		assert.ok(typar.includes("heading"));
		assert.ok(typar.includes("bulletList"));
		assert.ok(typar.includes("paragraph"));
		assert.ok(typar.includes("codeBlock"));
	});

	it("tom tekst gir ikkje-tomt content", () => {
		const adf = adfFraTekst("");
		assert.ok(Array.isArray(adf.content));
		assert.ok(adf.content.length > 0);
	});

	it("roundtrip: tekst → ADF → tekst bevarer innhald", () => {
		const original = "Hei på deg\n- punkt eitt\n- punkt to";
		assert.equal(adfTilTekst(adfFraTekst(original)).trim(), original);
	});
});

describe("JiraKlient (med fetch-injeksjon)", () => {
	const deps = {
		site: "test.atlassian.net",
		login: "tester@example.com",
		apiTokenStub: "",
		cloudId: "11111111-2222-3333-4444-555555555555",
	};

	function fakeFetch(responses: Record<string, { body: unknown; ok?: boolean }>) {
		const kalla: Array<{ url: string; init?: RequestInit }> = [];
		const fn = (async (url: string | URL | Request, init?: RequestInit) => {
			const urlStreng = String(url);
			kalla.push({ url: urlStreng, init });
			for (const [mønster, svar] of Object.entries(responses)) {
				if (urlStreng.includes(mønster)) {
					return {
						ok: svar.ok ?? true,
						json: async () => svar.body,
						text: async () => JSON.stringify(svar.body),
					};
				}
			}
			return { ok: false, status: 404, json: async () => ({}), text: async () => "ikke funnet" };
		}) as unknown as typeof fetch;
		return { fn, kalla };
	}

	it("hentSak hentar felt og byggjer browse-URL", async () => {
		const { fn, kalla } = fakeFetch({
			"/issue/DOM-1": {
				body: {
					fields: {
						summary: "Test-sak",
						description: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Beskrivelse" }] }] },
						status: { name: "Til utføring" },
					},
				},
			},
		});
		const klient = new JiraKlient({ ...deps, fetchImpl: fn });
		const sak = await klient.hentSak("DOM-1");
		assert.equal(sak.nøkkel, "DOM-1");
		assert.equal(sak.tittel, "Test-sak");
		assert.ok(sak.beskrivelse.includes("Beskrivelse"));
		assert.equal(sak.status, "Til utføring");
		assert.equal(sak.url, "https://test.atlassian.net/browse/DOM-1");
		assert.ok(kalla[0]!.url.includes("/ex/jira/"));
	});

	it("listKommentarer konverterer ADF-kropp", async () => {
		const { fn } = fakeFetch({
			"/comment": {
				body: {
					comments: [
						{
							id: "10001",
							created: "2026-01-01T10:00:00.000+0000",
							author: { displayName: "Åge" },
							body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hei" }] }] },
						},
					],
				},
			},
		});
		const klient = new JiraKlient({ ...deps, fetchImpl: fn });
		const kommenterar = await klient.listKommentarer("DOM-2");
		assert.equal(kommenterar.length, 1);
		assert.equal(kommenterar[0]!.id, "10001");
		assert.equal(kommenterar[0]!.forfatter, "Åge");
		assert.ok(kommenterar[0]!.tekst.includes("Hei"));
	});

	it("kastar på feilstatus", async () => {
		const { fn } = fakeFetch({});
		const klient = new JiraKlient({ ...deps, fetchImpl: fn });
		await assert.rejects(() => klient.hentSak("DOM-9"), /Jira-feil 404/);
	});
});