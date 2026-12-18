/**
 * Framdrift fra agenten til Slack: reine formateringsfunksjoner,
 * uten I/O — lette å enhetsteste.
 */

/** framdriftshendelse fra agenten — brukt for «jobber…»-oppdateringer i Slack. */
export type Framdriftshendelse = { type: "tool_start"; toolName: string; detalj: string };

/** Kort, én-linjes detalj om kva eit verktøy gjer (til Slack + logg). */
export function detaljForVerktøy(toolName: string, args: unknown): string {
	const a = (args ?? {}) as Record<string, unknown>;
	const streng = (v: unknown): string => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "");
	let detalj = "";
	switch (toolName) {
		case "read":
		case "ls":
		case "find":
			detalj = streng(a["path"]) || streng(a["pattern"]) || streng(a["glob"]);
			break;
		case "grep":
			detalj = [streng(a["pattern"]), streng(a["path"])].filter(Boolean).join(" i ");
			break;
		case "bash":
			detalj = streng(a["command"]);
			break;
		default:
			detalj = streng(a["path"]) || streng(a["command"]);
	}
	return detalj.length > 120 ? `${detalj.slice(0, 117)}…` : detalj;
}

/** Meldingstraad i DM naar agenten byrjar aa jobbe. */
export const TEKST_PROSESSERER = "Prosesserer forespørsel … ⏳";

/** Én-linjars Slack-tekst for ei framdriftshendelse. */
export function framdriftTekst(h: Framdriftshendelse): string {
	const detalj = h.detalj.length > 0 ? ` — \`${h.detalj}\`` : "";
	return `🔧 ${h.toolName}${detalj}`;
}
