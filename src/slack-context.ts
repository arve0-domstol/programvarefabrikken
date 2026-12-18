export interface SlackTradsmelding {
	ts?: string;
	text?: string;
	user?: string;
	bot_id?: string;
}

/** Fjern <@U...>-nevningen og trim. */
export function parseSporsmaal(tekst: string): string {
	return tekst.replace(/<@[A-Z0-9]+>/g, " ").replace(/\s+/g, " ").trim();
}

export function lagSporsmaalMedTradshistorikk(
	sporsmaal: string,
	meldinger: SlackTradsmelding[],
	gjeldendeTs: string,
): string {
	const historikk = meldinger
		.filter((melding) => melding.ts !== gjeldendeTs && typeof melding.text === "string")
		.map((melding) => {
			const tekst = parseSporsmaal(melding.text ?? "");
			if (!tekst) return "";
			const avsendar = melding.bot_id ? "Bot" : melding.user ? `Bruker (${melding.user})` : "Melding";
			return `${avsendar}: ${tekst}`;
		})
		.filter(Boolean);
	if (historikk.length === 0) return sporsmaal;
	return `Kontekst fra Slack-tråden (eldste først):\n${historikk.join("\n")}\n\nNytt spørsmål:\n${sporsmaal}`;
}
