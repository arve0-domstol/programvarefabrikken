/**
 * Slack-listener: Socket Mode. Lytter på den konfigurerte kanalen etter
 * nye førespurnader (topplevelsesmeldingar og trådsvar), samt @-nevningar
 * og DM-ar. Alle hendelsar videresend til jobber-laget via håndterMelding.
 *
 * Bolt uses @slack/bolt. All I/O goes through injected deps so the
 * queue/reaction/posting logic can be unit-tested without Slack.
 */

import type { Logger } from "./logger.js";
import { lagMarkdownSvarPayload } from "./slack-format.js";
import { lagSlackAgent, lagSlackRequestInterceptor } from "./proxy.js";
import type { Ko } from "./ko.js";
import { svarFeilmelding } from "./slack-feil.js";

export const EMOJI_VENTER = "hourglass_flowing_sand"; // ⌛
export const EMOJI_ARBEIDER = "eyes"; // 👀

export interface SlackMeldingHendelse {
	channel: string;
	/** ts til tråden (root) — = ts for topplevelsesmeldingar */
	threadTs: string;
	/** ts til sjølve meldinga */
	ts: string;
	tekst: string;
	userId: string;
	/** "im" | "channel" | "group" */
	channelType: string;
	/** true dersom meldinga er eit svar i ein eksisterande tråd */
	erTrådSvar: boolean;
}

export interface SlackDeps {
	botToken: string;
	appToken: string;
	signingSecret: string;
	/** Kanal-ID fabrikken lytter etter (C…). Tom = lytt overalt (kanal-nevning/DM krever likevel bot-tilgang). */
	kanal: string;
	logger: Logger;
	/** Intern FIFO-kø (én agent-spørring om gangen). */
	ko: Ko;
	/** Håndter éin melding; returner true om hendelsen var håndtert. */
	håndterMelding: (hendelse: SlackMeldingHendelse) => Promise<boolean>;
	/** Kalles når Appen er klar — gir jobber-laget tilgang til chat.postMessage. */
	settPost?: (post: (channel: string, threadTs: string, payload: { text: string; blocks?: unknown[] }) => Promise<string>) => void;
	/** Blokkerer til LLM-serveren er ledig (GET /slots, is_processing). */
	ventPåLedigSlot?: () => Promise<void>;
}

async function startSlackMedApp(deps: SlackDeps): Promise<void> {
	const { App } = await import("@slack/bolt");

	// @slack/web-api set proxy: false internt, så vi må gi WebClient ein
	// eksplisitt proxy-agent ellers når proxyen skal bytte plasshaldarar.
	// Bolt legg òg med token i request-bodyen; plasshaldarane må fjernast frå
	// bodyen sidan proxyen berre byter dei i Authorization-headeren.
	const agent = lagSlackAgent();
	const plasshaldarar = [deps.botToken, deps.appToken].filter((v) => v.startsWith("sbx-cs-"));
	const requestInterceptor = lagSlackRequestInterceptor(plasshaldarar);
	const app = new App({
		token: deps.botToken,
		appToken: deps.appToken,
		signingSecret: deps.signingSecret,
		socketMode: true,
		clientOptions: { agent, requestInterceptor },
		installerOptions: { clientOptions: { agent, requestInterceptor } },
	});

	/** Post til Slack i tråd (markdown + fallback), returnerer ts. */
	async function post(channel: string, threadTs: string, payload: { text: string; blocks?: unknown[] }): Promise<string> {
		const response = await app.client.chat.postMessage({
			channel,
			thread_ts: threadTs,
			text: payload.text,
			...(payload.blocks ? { blocks: payload.blocks as never } : {}),
		} as never);
		if (!response.ts) throw new Error("Slack returnerte ikkje tidsstempel for meldinga");
		return response.ts;
	}

	async function reaksjon(channel: string, ts: string, name: string): Promise<void> {
		// Reaksjoner er pynt: manglende scopes eller fjernede reaksjoner
		// skal aldri stoppe selve håndteringen.
		try {
			await app.client.reactions.add({ channel, timestamp: ts, name });
		} catch (e) {
			deps.logger.log("slack_reaksjon_feil", { name, feil: e instanceof Error ? e.message : String(e) });
		}
	}

	async function håndter(e: {
		channel: string;
		ts: string;
		thread_ts?: string;
		user?: string;
		text: string;
		channel_type?: string;
	}): Promise<void> {
		if (!e.user) return;
		if (e.user.startsWith("B")) return; // ignorer bot-meldingar
		const channelType = e.channel_type ?? "channel";
		const erTrådSvar = Boolean(e.thread_ts);
		const hendelse: SlackMeldingHendelse = {
			channel: e.channel,
			threadTs: e.thread_ts ?? e.ts,
			ts: e.ts,
			tekst: e.text ?? "",
			userId: e.user,
			channelType,
			erTrådSvar,
		};

		const erOvervåketKanal = deps.kanal === "" || e.channel === deps.kanal;
		const erDm = channelType === "im";
		if (!erOvervåketKanal && !erDm) {
			// I andre kanaler: bare @-nevning (app_mention gir oss ikkje her,
			// men message-events kan likevel inneholde nevninger).
			if (!/<@/.test(hendelse.tekst)) return;
		}

		deps.logger.log("app_mention", {
			channel: e.channel,
			thread_ts: hendelse.threadTs,
			user: e.user,
			text: hendelse.tekst.slice(0, 200),
		});

		// Kø-posisjon: ⌛ hvis noe allerede kjører/venter.
		if (deps.ko.antaVenter() > 0) {
			await reaksjon(e.channel, e.ts, EMOJI_VENTER);
		}

		try {
			const håndtert = await deps.håndterMelding(hendelse);
			if (!håndtert) {
				deps.logger.log("varsel", { channel: e.channel, thread_ts: hendelse.threadTs, handling: "ikkje_håndtert" });
			}
		} catch (e2) {
			await svarFeilmelding({ postMelding: async (args) => {
				await post(args.channel, args.thread_ts ?? e.ts, { text: args.text });
			} }, deps.logger, {
				channel: e.channel,
				thread_ts: hendelse.threadTs,
			});
			throw e2;
		}
	}

	app.event("app_mention", async ({ event }) => {
		const e = event as { channel: string; ts: string; thread_ts?: string; user?: string; text: string };
		await håndter(e);
	});

	app.event("message", async ({ event }) => {
		const e = event as {
			channel: string;
			ts: string;
			thread_ts?: string;
			user?: string;
			text: string;
			channel_type?: string;
			subtype?: string;
		};
		if (e.subtype && e.subtype !== "thread_broadcast") return; // kun nye meldinger
		await håndter(e);
	});

	deps.settPost?.(post);
	await app.start();
	deps.logger.log("startup", { komponent: "slack", modus: "socket_mode" });
}

/** Starter Slack-tjeneren. Eksportert for index.ts og tester. */
export async function startSlack(deps: SlackDeps): Promise<void> {
	if (deps.ventPåLedigSlot) {
		// Grind: sjekk GET /slots før kvar agent-forespørsel. Køen i index.ts
		// får grinden via lagKo(ventPåLedigSlot); her berre logget.
		deps.logger.log("varsel", { komponent: "slack", handling: "slotvakt_aktiv" });
	}
	await startSlackMedApp(deps);
}

export { lagMarkdownSvarPayload };