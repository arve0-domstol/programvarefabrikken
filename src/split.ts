/**
 * Splitting av Slack-meldinger (kap. 5, punkt 6).
 *
 * Slack maxer på 4000 tegn. Vi splitter ```-bevisst: en åpen kodeblokk holdes
 * sammen som mulig, og brytes likevel ved loftet — da lukkes gjeldende fence
 * på slutten av forrige del og gjenåpnes med samme språk i neste del, slik at
 * begge deler forblir gyldig markdown.
 */

const STANDARD_LOFT = 3900; // litt under 4000 for sikkerhetsmargin

interface Tilstand {
	/** Sandt når vi står inne i en codeblock. */
	pen: boolean;
	/** Språkkodedelen fra åpnings-fencen (kan være tom). */
	sprak: string;
}

/** Hard splitting av én linje som er lengre enn loftet, preferably på ordgrenser. */
function splitLinje(linje: string, loft: number): string[] {
	const deler: string[] = [];
	let rest = linje;
	while (rest.length > loft) {
		let bryt = loft;
		const rom = rest.lastIndexOf(" ", loft);
		if (rom > loft * 0.5) bryt = rom;
		deler.push(rest.slice(0, bryt));
		rest = rest.slice(bryt).replace(/^\s+/, "");
	}
	if (rest.length > 0) deler.push(rest);
	return deler;
}

/**
 * Del tekst opp i deler som alle er <= loft tegn, med fence-bevisst splitting.
 */
export function splitForSlack(tekst: string, loft: number = STANDARD_LOFT): string[] {
	const linjer = tekst.split("\n");
	const deler: string[] = [];
	let nåv = "";
	const tilstand: Tilstand = { pen: false, sprak: "" };

	function flush(): void {
		const ut = nåv.replace(/\n+$/, "");
		if (ut.length > 0) deler.push(ut);
		nåv = "";
	}

	/** Avslutt nåværende del; lukk fence hvis åpen, og start ny del med gjenåpnet fence. */
	function brytOgGjenapne(): void {
		if (nåv.length > 0) {
			// Lukk fence på slutten av delen hvis det passer; ellers blir
			// delen bevisst åpen (Slack-renderer den som codeblokk likevel).
			deler.push(tilstand.pen && nåv.length + 4 <= loft ? nåv + "\n```" : nåv);
			nåv = "";
		}
		if (tilstand.pen) {
			nåv = "```" + tilstand.sprak;
		}
	}

	function leggTilLinje(linje: string): void {
		const bitene = linje.length > loft ? splitLinje(linje, loft) : [linje];
		for (const bit of bitene) {
			const kandidat = nåv + (nåv ? "\n" : "") + bit;
			if (kandidat.length <= loft) {
				nåv = kandidat;
				continue;
			}
			brytOgGjenapne();
			nåv = nåv + (nåv ? "\n" : "") + bit;
		}
	}

	for (const linje of linjer) {
		const fenceMatch = /^```(.*)$/.exec(linje);
		if (fenceMatch) {
			const info = fenceMatch[1]!.trim();
			if (info.length === 0) {
				if (tilstand.pen) {
					// Lukkende fence.
					tilstand.pen = false;
					tilstand.sprak = "";
					leggTilLinje(linje);
					continue;
				}
				// Tom ```-linje vi ikke står i: behandles som normal tekst.
			} else if (!tilstand.pen) {
				// Åpnende fence med språk/kode.
				tilstand.pen = true;
				tilstand.sprak = info;
			}
			// Ellers: linje inne i åpen codeblock — normal tekst.
		}
		leggTilLinje(linje);
	}

	// Ubrutt fence på slutten: lukk.
	if (tilstand.pen) {
		const kandidat = nåv + (nåv ? "\n" : "") + "```";
		if (kandidat.length <= loft) {
			nåv = kandidat;
		} else {
			if (nåv.length > 0) deler.push(nåv);
			nåv = "```";
		}
		tilstand.pen = false;
	}

	flush();
	return deler.length > 0 ? deler : [""];
}
