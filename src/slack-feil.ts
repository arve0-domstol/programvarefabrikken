interface FeilSvarKlient {
	postMelding(args: { channel: string; thread_ts?: string; text: string }): Promise<void>;
}

interface FeilLogger {
	log(type: "error", felter?: Record<string, unknown>): void;
}

export async function svarFeilmelding(
	client: FeilSvarKlient,
	logger: FeilLogger,
	args: { channel: string; thread_ts?: string },
): Promise<void> {
	try {
		await client.postMelding({ ...args, text: "🧨 noe feilet 💥" });
	} catch (e) {
		logger.log("error", {
			channel: args.channel,
			handling: "error_reply",
			feil: e instanceof Error ? e.message : String(e),
		});
	}
}
