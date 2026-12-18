/**
 * Logger (kap. 5.1): alle hendelser til to destinasjoner.
 *
 * - terminal (stdout): ren tekst, én linje per hendelse, lettlest
 * - server.log: ndjson — ett JSON-objekt per linje (etterpørgsel/audit)
 *
 * Begge destinasjonene viser samme objekt: terminalformatet er en
 * prettifyet visning av ndjson-objektet.
 */

import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { dirname } from "node:path";

export type HendelseType =
	| "app_mention"
	| "message_im"
	| "agent_start"
	| "agent_done"
	| "agent_feil"
	| "slack_post"
	| "slack_reaksjon_feil"
	| "reaksjon"
	| "ko"
	| "sync"
	| "sync_feil"
	| "error"
	| "framdrift"
	| "slot"
	| "startup"
	| "varsel"
	| "revisjon";

export interface Loggfelt {
	channel?: string;
	text?: string;
	thread_ts?: string;
	user?: string;
	[n: string]: unknown;
}

export interface Logger {
	log(type: HendelseType, felter?: Loggfelt): void;
	lukk(): void;
}

function formatVerdi(value: unknown): string {
	const s = typeof value === "string" ? value : JSON.stringify(value);
	if (s === undefined) return "null";
	return /\s/.test(s) ? JSON.stringify(s) : s;
}

/** Rendér et loggfelt som `hh:mm:ss type key=value ...` (terminalformat). */
export function renderLinje(iso: string, type: string, felter: Loggfelt): string {
	const deler = [iso.slice(11, 19), type];
	for (const [key, value] of Object.entries(felter)) {
		if (value === undefined) continue;
		deler.push(`${key}=${formatVerdi(value)}`);
	}
	return deler.join(" ");
}

export interface CreateLoggerOptions {
	/** sti til ndjson-fil; utelat for kun terminal */
	file?: string;
	/** klokke (for tester) */
	now?: () => Date;
	/** linjeskriver (for tester) */
	write?: (line: string) => void;
}

export function createLogger(opts: CreateLoggerOptions = {}): Logger {
	const now = opts.now ?? (() => new Date());
	const write = opts.write ?? ((line: string) => process.stdout.write(line + "\n"));

	let fd: number | null = null;
	if (opts.file) {
		try {
			mkdirSync(dirname(opts.file), { recursive: true });
			fd = openSync(opts.file, "a");
		} catch {
			fd = null; // Aldri la loggingsperring drepe oppstart.
		}
	}

	return {
		log(type: HendelseType, felter: Loggfelt = {}) {
			const iso = now().toISOString();
			const objekt: Record<string, unknown> = { ts: iso, type, ...felter };
			write(renderLinje(iso, type, felter));
			if (fd !== null) {
				try {
					writeSync(fd, `${JSON.stringify(objekt)}\n`);
				} catch {
					// Aldri la logging drepe prosessen.
				}
			}
		},
		lukk() {
			if (fd !== null) {
				try {
					closeSync(fd);
				} catch {
					// ignorer
				}
				fd = null;
			}
		},
	};
}
