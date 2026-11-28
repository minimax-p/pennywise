import type {ScreenshotPayment} from "@/lib/categorize/noteReader";
import {CENT} from "@/lib/ledger";

// Bank statements leave out the note you wrote on a Zelle payment. Your Zelle or Venmo history
// shows it, so a screenshot of it can put each note on the payment it belongs to: same amount,
// same direction, a name that matches the person, and a date close to the bank's.

export type NoteCandidate = {
    id: string;
    date: Date;
    amount: number;
    type: string;
    note: string | null;
    // The person's name and how banks print it
    names: string[];
};

export type NoteMatch = { id: string, note: string };

// Days between the date in the app and the bank's date: Zelle posts the same or the next
// business day, Venmo transfers can take longer
const NAMED_DAYS = 5;
// Without a matching name, only a payment on the same days with the same amount
const UNNAMED_DAYS = 2;

const tokens = (name: string) => name.toUpperCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ")
    // Initials like "D." say little
    .filter((t) => t.length > 1);

// The app shows the name you saved ("Sang"), the bank the registered one ("SANG DAO")
export function namesMatch(shown: string, names: string[]) {
    const wanted = tokens(shown);
    if (wanted.length === 0) return false;
    return names.some((name) => {
        const have = new Set(tokens(name));
        return wanted.some((t) => have.has(t));
    });
}

const dayOf = (date: Date) => Math.floor(date.getTime() / 86_400_000);

// Which waiting payment each screenshot payment with a note belongs to. A payment that could
// be one of several equally close ones is left alone, and so is one that already has a note.
export function matchNotes(found: ScreenshotPayment[], candidates: NoteCandidate[]) {
    const used = new Set<string>();
    const matches: NoteMatch[] = [];
    const unmatched: ScreenshotPayment[] = [];
    let alreadyThere = 0;

    for (const payment of found) {
        if (!payment.note) continue;
        const day = payment.date ? dayOf(new Date(`${payment.date}T00:00:00Z`)) : null;
        const scored = candidates
            .filter((c) => !used.has(c.id) && Math.abs(c.amount - payment.amount) < CENT)
            .filter((c) => !payment.direction || (payment.direction === "sent") === (c.type === "expense"))
            .map((c) => {
                const named = namesMatch(payment.name, c.names);
                const distance = day === null ? null : Math.abs(dayOf(c.date) - day);
                return {candidate: c, named, distance};
            })
            .filter(({named, distance}) => distance === null
                // Without a date, the name has to match
                ? named
                : distance <= (named ? NAMED_DAYS : UNNAMED_DAYS))
            // Named first, then the closest date
            .sort((a, b) => Number(b.named) - Number(a.named) || (a.distance ?? 0) - (b.distance ?? 0));

        const best = scored[0];
        const tie = scored[1] && scored[1].named === best?.named && scored[1].distance === best?.distance;
        // Unnamed guesses only when there's exactly one
        if (!best || tie || (!best.named && scored.length > 1)) {
            unmatched.push(payment);
            continue;
        }
        used.add(best.candidate.id);
        // A note you typed, or the same one from an earlier screenshot, stays
        if (best.candidate.note?.trim()) {
            alreadyThere++;
            continue;
        }
        matches.push({id: best.candidate.id, note: payment.note.slice(0, 500)});
    }
    return {matches, unmatched, alreadyThere};
}
