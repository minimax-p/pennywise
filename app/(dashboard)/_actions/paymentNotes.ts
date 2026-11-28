"use server";

import z from "zod";
import {ActionResult, requireUser} from "@/lib/actionResult";
import prisma from "@/lib/prisma";
import {LlmError, readPaymentScreenshot, ScreenshotPayment} from "@/lib/categorize/noteReader";
import {readWaitingNotes} from "@/lib/categorize/people";
import {matchNotes} from "@/lib/import/paymentNotes";
import {linkZellePeople} from "@/lib/people";

const DAY = 24 * 60 * 60 * 1000;
// How far back to look for a screenshot without dates
const UNDATED_DAYS = 180;
// Dates in the app and on the statement can be a few days apart
const MARGIN_DAYS = 7;

const ScreenshotSchema = z.object({
    mediaType: z.enum(["image/jpeg", "image/png", "image/webp"]),
    // Base64, already shrunk in the browser
    data: z.string().min(100).max(6_000_000),
});

export type ScreenshotResult = {
    // Payments the model saw, and how many had a note
    found: number,
    withNotes: number,
    // Notes put on payments, and payments that already had one
    added: number,
    alreadyThere: number,
    // Of the payments that got a note and were waiting on Sort
    sorted: number,
    suggested: number,
    // Payments with a note that matched nothing imported
    unmatched: ScreenshotPayment[],
};

// Reads a screenshot of your Zelle or Venmo history and puts each note on the payment it
// belongs to, then lets the AI model sort the ones waiting on the Sort page
export async function AddNotesFromScreenshot(form: z.input<typeof ScreenshotSchema>): Promise<ActionResult<ScreenshotResult>> {
    const parsed = ScreenshotSchema.safeParse(form);
    if (!parsed.success) return {ok: false, error: "That image couldn't be read. Try a PNG or JPEG screenshot."};
    const user = await requireUser();

    let found: ScreenshotPayment[];
    try {
        found = await readPaymentScreenshot(parsed.data, new Date());
    } catch (error) {
        if (error instanceof LlmError) return {ok: false, error: error.message};
        throw error;
    }
    const withNotes = found.filter((p) => p.note);
    if (withNotes.length === 0) {
        return {ok: true, data: {found: found.length, withNotes: 0, added: 0, alreadyThere: 0, sorted: 0, suggested: 0, unmatched: []}};
    }

    await linkZellePeople(user.id);
    const days = withNotes.map((p) => p.date).filter((d): d is string => d !== null).map((d) => new Date(`${d}T00:00:00Z`).getTime());
    const undated = days.length < withNotes.length;
    const from = Math.min(...days, ...(undated ? [Date.now() - UNDATED_DAYS * DAY] : [])) - MARGIN_DAYS * DAY;
    const to = Math.max(...days, ...(undated ? [Date.now()] : [])) + MARGIN_DAYS * DAY;
    const candidates = await prisma.transaction.findMany({
        where: {
            // Zelle and Venmo payments on your statements, not what someone paid for you
            userId: user.id, personId: {not: null}, paidById: null, accountId: {not: null}, type: {in: ["income", "expense"]},
            date: {gte: new Date(from), lte: new Date(to)},
        },
        select: {id: true, date: true, amount: true, type: true, note: true, person: {select: {name: true, aliases: true}}},
    });
    const {matches, unmatched, alreadyThere} = matchNotes(withNotes, candidates.map((c) => ({
        id: c.id, date: c.date, amount: c.amount, type: c.type, note: c.note,
        names: [c.person!.name, ...c.person!.aliases],
    })));

    await prisma.$transaction(matches.map((m) => prisma.transaction.update({where: {id: m.id}, data: {note: m.note}})));
    const {sorted, suggested} = matches.length > 0
        ? await readWaitingNotes(user.id, matches.map((m) => m.id))
        : {sorted: 0, suggested: 0};

    return {
        ok: true,
        data: {found: found.length, withNotes: withNotes.length, added: matches.length, alreadyThere, sorted, suggested, unmatched},
    };
}
