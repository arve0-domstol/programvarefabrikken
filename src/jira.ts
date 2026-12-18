/**
 * Jira-klient (REST v3 via api.atlassian.com).
 *
 * Autentisering: Jira Cloud API-token er Basic-auth der brukernamnet er
 * e-post og passordet er tokenet (ATATT…-prefiks). Sandkassen ser aldri
 * ekte token: vi sender ein stub der base64-en av ("epost:" + stub) er
 * deleleg på 3-tegnsgrenser, slik at
 *
 *   base64("epost:" + token) = base64("epost:" + token[:k]) + base64(token[k:])
 *
 * der base64(token[k:]) i proxyen bytter plass med den ekte secret-en.
 * Stallengden k er valgt slik at len("epost:") + k ≡ 0 (mod 3), sameTriks
 * som lib/jira.sh i sbx-yolo.
 */

export interface JiraKlientDeps {
	/** t.d. https://domstolene.atlassian.net eller berre vertsnamn */
	site: string;
	/** e-post for Basic auth */
	login: string;
	/** stub-token (ATATT… + plassheldar), tom streng=i gen-modus utan auth */
	apiTokenStub: string;
	/** fetch-injeksjon for test */
	fetchImpl?: typeof fetch;
	/** cloudId-overstyring for test */
	cloudId?: string;
}

export interface JiraSak {
	nøkkel: string;
	tittel: string;
	beskrivelse: string;
	status: string;
	url: string;
}

export interface JiraKommentar {
	id: string;
	tekst: string;
	forfatter: string;
	/** ISO-tidspunkt */
	opprettet: string;
}

const JIRA_STUB = "sbxJiraProxyToken0"; // lengde deleleg med 3
const JIRA_TOKEN_PREFIKS = "ATATT";

/**
 * Calculate k such that len("login:") + k ≡ 0 (mod 3).
 * Same algorithm as jira_prefiks_lengde() in sbx-yolo/lib/jira.sh.
 */
export function jiraPrefiksLengde(login: string): number {
	const n = Buffer.byteLength(`${login}:`, "utf8");
	return (3 - (n % 3)) % 3;
}

export function jiraApiTokenStub(login: string): string {
	const k = jiraPrefiksLengde(login);
	return `${JIRA_TOKEN_PREFIKS.slice(0, k)}${JIRA_STUB}`;
}

/** Basic auth-header with stub token (safe inside the sandbox). */
export function jiraAuthHeader(login: string, apiTokenStub: string): string {
	const raw = `${login}:${apiTokenStub}`;
	return `Basic ${Buffer.from(raw, "utf8").toString("base64")}`;
}

function normaliserSite(site: string): string {
	return site.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

export function jiraBasisUrl(deps: JiraKlientDeps, cloudId: string): string {
	return `https://api.atlassian.com/ex/jira/${cloudId}/rest/api/3`;
}

export class JiraKlient {
	private readonly deps: JiraKlientDeps;
	private cachedCloudId: string | undefined;

	constructor(deps: JiraKlientDeps) {
		this.deps = deps;
	}

	private async fetchJson(url: string, init: RequestInit = {}): Promise<any> {
		const fetchFn = this.deps.fetchImpl ?? fetch;
		const headers: Record<string, string> = {
			Accept: "application/json",
			"Content-Type": "application/json",
			...((init.headers as Record<string, string>) ?? {}),
		};
		if (this.deps.apiTokenStub) {
			headers["Authorization"] = jiraAuthHeader(this.deps.login, this.deps.apiTokenStub);
		}
		const res = await fetchFn(url, { ...init, headers });
		if (!res.ok) {
			const tekst = await res.text().catch(() => "");
			throw new Error(`Jira-feil ${res.status} mot ${url}: ${tekst.slice(0, 300)}`);
		}
		return res.json();
	}

	/** Resolve cloudId via tenant_info (cached). */
	async cloudId(): Promise<string> {
		if (this.deps.cloudId) return this.deps.cloudId;
		if (this.cachedCloudId) return this.cachedCloudId;
		const fetchFn = this.deps.fetchImpl ?? fetch;
		const url = `https://${normaliserSite(this.deps.site)}/_edge/tenant_info`;
		const res = await fetchFn(url, { headers: { Accept: "application/json" } });
		if (!res.ok) {
			throw new Error(`Jira-feil ${res.status} under cloudId-oppslag mot ${url}`);
		}
		const json = (await res.json()) as { cloudId?: string };
		if (!json.cloudId || !/^[0-9a-f-]{36}$/i.test(json.cloudId)) {
			throw new Error(`Ugyldig cloudId i svar fra ${url}`);
		}
		this.cachedCloudId = json.cloudId;
		return this.cachedCloudId;
	}

	/** Hent en sak (issue). */
	async hentSak(nøkkel: string): Promise<JiraSak> {
		const cid = await this.cloudId();
		const url = `${jiraBasisUrl(this.deps, cid)}/issue/${encodeURIComponent(nøkkel)}?fields=summary,description,status`;
		const json = await this.fetchJson(url);
		const beskrivelse =
			typeof json.fields?.description === "string"
				? json.fields.description
				: adfTilTekst(json.fields?.description);
		return {
			nøkkel,
			tittel: json.fields?.summary ?? "",
			beskrivelse,
			status: json.fields?.status?.name ?? "",
			url: `https://${normaliserSite(this.deps.site)}/browse/${nøkkel}`,
		};
	}

	/** List comments (eldste først). */
	async listKommentarer(nøkkel: string): Promise<JiraKommentar[]> {
		const cid = await this.cloudId();
		const url = `${jiraBasisUrl(this.deps, cid)}/issue/${encodeURIComponent(nøkkel)}/comment`;
		const json = await this.fetchJson(url);
		const comments = Array.isArray(json.comments) ? json.comments : [];
		return comments.map((c: any) => ({
			id: String(c.id),
			tekst: adfTilTekst(c.body),
			forfatter: c.author?.displayName ?? c.author?.accountId ?? "ukjent",
			opprettet: c.created ?? "",
		}));
	}

	/** Legg til en kommentar; returnerer comment-id. */
	async leggTilKommentar(nøkkel: string, tekst: string): Promise<string> {
		const cid = await this.cloudId();
		const url = `${jiraBasisUrl(this.deps, cid)}/issue/${encodeURIComponent(nøkkel)}/comment`;
		const json = await this.fetchJson(url, {
			method: "POST",
			body: JSON.stringify({ body: adfFraTekst(tekst) }),
		});
		return String(json.id);
	}

	/** Oppdater (rediger) en kommentar. */
	async oppdaterKommentar(nøkkel: string, id: string, tekst: string): Promise<void> {
		const cid = await this.cloudId();
		const url = `${jiraBasisUrl(this.deps, cid)}/issue/${encodeURIComponent(nøkkel)}/comment/${encodeURIComponent(id)}`;
		await this.fetchJson(url, {
			method: "PUT",
			body: JSON.stringify({ body: adfFraTekst(tekst) }),
		});
	}
}

/** Minimal ADF → markdown-tekst (beskrivelser og kommentarer). */
export function adfTilTekst(node: any): string {
	if (node == null) return "";
	if (typeof node === "string") return node;
	if (Array.isArray(node)) return node.map(adfTilTekst).join("");
	if (typeof node !== "object") return String(node);
	const type = node.type as string | undefined;
	switch (type) {
		case "text":
			return String(node.text ?? "");
		case "hardBreak":
			return "\n";
		case "paragraph":
			return `${adfBarn(node)}\n`;
		case "heading": {
			const level = Number(node.attrs?.level ?? 1);
			return `${"#".repeat(Math.min(level, 6))} ${adfBarn(node)}\n`;
		}
		case "bulletList":
		case "orderedList":
			return `${adfBarn(node)}\n`;
		case "listItem":
			return `- ${adfBarn(node).replace(/\n+$/, "")}\n`;
		case "codeBlock":
			return "```\n" + adfBarn(node) + "\n```\n";
		case "blockquote":
			return adfBarn(node);
		default:
			return adfBarn(node);
	}
}

function adfBarn(node: any): string {
	return Array.isArray(node.content) ? node.content.map(adfTilTekst).join("") : "";
}

/** Enkel markdown → ADF (avsnitt + lister + code blocks). */
export function adfFraTekst(tekst: string): any {
	const content: any[] = [];
	const linjer = tekst.split("\n");
	let i = 0;
	let listItem: any[] = [];

	function flushListe(): void {
		if (listItem.length > 0) {
			content.push({ type: "bulletList", content: listItem });
			listItem = [];
		}
	}

	while (i < linjer.length) {
		const linje = linjer[i]!;
		if (linje.startsWith("```")) {
		flushListe();
			const kodeLinjer: string[] = [];
			i++;
			while (i < linjer.length && !linjer[i]!.startsWith("```")) {
				kodeLinjer.push(linjer[i]!);
				i++;
			}
			content.push({
				type: "codeBlock",
				content: [{ type: "text", text: kodeLinjer.join("\n") }],
			});
		} else if (/^\s*[-*]\s+/.test(linje)) {
			listItem.push({
				type: "listItem",
				content: [{ type: "paragraph", content: [{ type: "text", text: linje.replace(/^\s*[-*]\s+/, "") }] }],
			});
		} else if (/^#{1,6}\s+/.test(linje)) {
		flushListe();
			const m = /^(#{1,6})\s+(.*)$/.exec(linje)!;
			content.push({
				type: "heading",
				attrs: { level: m[1]!.length },
				content: [{ type: "text", text: m[2]! }],
			});
		} else if (linje.trim() === "") {
			flushListe();
		} else {
			flushListe();
			content.push({ type: "paragraph", content: [{ type: "text", text: linje }] });
		}
		i++;
	}
	flushListe();
	if (content.length === 0) {
		content.push({ type: "paragraph", content: [{ type: "text", text: "" }] });
	}
	return { type: "doc", version: 1, content };
}