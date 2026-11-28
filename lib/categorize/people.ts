import prisma from "@/lib/prisma";
import {categoryByKey} from "@/lib/categoryKeys";
import {notesReaderEnabled, PaymentReading, PaymentToRead, ReadContext, readPayments} from "@/lib/categorize/noteReader";

// Payments with people (Zelle, Venmo) read by your AI model: what each one was for, from its note.
// What it gets: the date, amount, direction, the person's name and the note of each payment,
// your category names, and up to 20 payments with people you filed yourself, as examples.

const EXAMPLES = 20;
const ASK_LIMIT = 300;

export async function loadReadContext(userId: string): Promise<ReadContext> {
    const [categories, friends, filed] = await Promise.all([
        prisma.category.findMany({
            where: {OR: [{userId}, {isUniversal: true}], type: {in: ["income", "expense"]}, hidden: false, NOT: {name: "Unsorted"}},
            orderBy: [{sortOrder: "asc"}, {name: "asc"}],
        }),
        categoryByKey("friends"),
        prisma.transaction.findMany({
            where: {
                userId, personId: {not: null}, type: {in: ["income", "expense"]}, needsReview: false,
                note: {not: null}, OR: [{categorizedBy: null}, {categorizedBy: {in: ["you", "rule"]}}],
                category: {type: {in: ["income", "expense"]}},
            },
            orderBy: {date: "desc"},
            take: EXAMPLES,
            select: {type: true, amount: true, note: true, person: {select: {name: true}}, category: {select: {name: true}}},
        }),
    ]);
    const options = (type: string) => categories.filter((c) => c.type === type).map((c) => ({name: c.name, group: c.group}));
    return {
        categories: {income: options("income"), expense: options("expense")},
        friends: friends.hidden ? null : friends.name,
        examples: filed.map((t) => ({
            person: t.person!.name,
            direction: t.type === "income" ? "received" as const : "sent" as const,
            amount: t.amount,
            note: t.note!,
            category: t.category.name,
        })),
    };
}

type Waiting = {
    id: string, type: string, amount: number, date: Date, note: string | null,
    person: { name: string } | null, categoryName: string,
};

const toRead = (t: Waiting): PaymentToRead => ({
    date: t.date, amount: t.amount, direction: t.type === "income" ? "received" : "sent",
    person: t.person?.name ?? "someone", note: t.note,
});

// Puts the model's answer on each payment. With `file`, a payment whose note says plainly what it
// was for is filed; everything else stays on the Sort page with the answer as the suggestion.
async function applyReadings(userId: string, payments: Waiting[], readings: (PaymentReading | null)[], file: boolean) {
    const categories = await prisma.category.findMany({where: {OR: [{userId}, {isUniversal: true}], type: {in: ["income", "expense"]}}});
    const find = (type: string, name: string) => {
        const types = type === "income" ? ["income", "expense"] : ["expense"];
        for (const t of types) {
            const match = categories.find((c) => c.type === t && c.name === name && c.userId === userId)
                ?? categories.find((c) => c.type === t && c.name === name);
            if (match) return match;
        }
        return null;
    };
    let sorted = 0, suggested = 0;
    for (const [i, payment] of payments.entries()) {
        const reading = readings[i];
        if (!reading?.category) continue;
        const category = find(payment.type, reading.category);
        if (!category) continue;
        const filed = file && reading.sure;
        await prisma.transaction.update({
            where: {id: payment.id},
            data: {categoryId: category.id, categorizedBy: "llm", needsReview: !filed, categoryConfidence: null},
        });
        if (filed) sorted++;
        else suggested++;
    }
    return {sorted, suggested};
}

const waitingSelect = {
    id: true, type: true, amount: true, date: true, note: true,
    person: {select: {name: true}}, category: {select: {name: true}},
} as const;

// Reads every payment with a person waiting on the Sort page
export async function readWaitingNotes(userId: string, ids?: string[]) {
    const waiting = await prisma.transaction.findMany({
        where: {
            userId, needsReview: true, personId: {not: null}, type: {in: ["income", "expense"]},
            // Splits keep their parts
            lines: {none: {}},
            ...(ids ? {id: {in: ids}} : {}),
        },
        select: waitingSelect,
        orderBy: {date: "desc"},
        take: ASK_LIMIT,
    });
    if (waiting.length === 0 || !notesReaderEnabled()) return {sorted: 0, suggested: 0, read: 0};
    const payments = waiting.map((t) => ({...t, categoryName: t.category.name}));
    const readings = await readPayments(payments.map(toRead), await loadReadContext(userId));
    const result = await applyReadings(userId, payments, readings, true);
    return {...result, read: readings.filter(Boolean).length};
}

// After you type a note on the Sort page: the model's pick for it, left for you to keep
export async function readOne(userId: string, id: string) {
    if (!notesReaderEnabled()) return;
    const payment = await prisma.transaction.findFirst({
        where: {id, userId, needsReview: true, personId: {not: null}, lines: {none: {}}},
        select: waitingSelect,
    });
    if (!payment?.note) return;
    const waiting = {...payment, categoryName: payment.category.name};
    const readings = await readPayments([toRead(waiting)], await loadReadContext(userId));
    await applyReadings(userId, [waiting], readings, false);
}
