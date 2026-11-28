"use server";

import z from "zod";
import {ActionResult, requireUser} from "@/lib/actionResult";
import prisma from "@/lib/prisma";
import {EntryError, saveEntry} from "@/lib/entries";

const name = z.string().trim().min(1, "Type a name").max(80);

export async function RenamePerson(id: string, newName: string): Promise<ActionResult<null>> {
    const parsed = name.safeParse(newName);
    if (!parsed.success) return {ok: false, error: parsed.error.issues[0].message};
    const user = await requireUser();
    const person = await prisma.person.findFirst({where: {id, userId: user.id}});
    if (!person) return {ok: false, error: "Person not found"};
    const taken = await prisma.person.findFirst({
        where: {userId: user.id, name: {equals: parsed.data, mode: "insensitive"}, NOT: {id}},
    });
    if (taken) return {ok: false, error: `${taken.name} is already someone. Merge them instead.`};
    await prisma.person.update({where: {id}, data: {name: parsed.data}});
    return {ok: true, data: null};
}

// Two spellings of the same person become one; everything with them moves over
export async function MergePeople(fromId: string, intoId: string): Promise<ActionResult<null>> {
    const user = await requireUser();
    if (fromId === intoId) return {ok: false, error: "Pick someone else"};
    const [from, into] = await Promise.all([
        prisma.person.findFirst({where: {id: fromId, userId: user.id}}),
        prisma.person.findFirst({where: {id: intoId, userId: user.id}}),
    ]);
    if (!from || !into) return {ok: false, error: "Person not found"};
    await prisma.$transaction([
        prisma.transaction.updateMany({where: {personId: from.id}, data: {personId: into.id}}),
        prisma.transactionLine.updateMany({where: {personId: from.id}, data: {personId: into.id}}),
        prisma.transaction.updateMany({where: {paidById: from.id}, data: {paidById: into.id}}),
        prisma.person.update({
            where: {id: into.id},
            data: {aliases: [...new Set([...into.aliases, ...from.aliases])]},
        }),
        prisma.person.delete({where: {id: from.id}}),
    ]);
    return {ok: true, data: null};
}

// Only someone without shares in a split, or things they paid for you, can be removed; their
// payments keep their text
export async function DeletePerson(id: string): Promise<ActionResult<null>> {
    const user = await requireUser();
    const person = await prisma.person.findFirst({where: {id, userId: user.id}, include: {_count: {select: {lines: true, paidFor: true}}}});
    if (!person) return {ok: false, error: "Person not found"};
    if (person._count.lines + person._count.paidFor > 0) return {ok: false, error: "They have shares in splits or paid for you. Merge them into someone instead."};
    await prisma.person.delete({where: {id}});
    return {ok: true, data: null};
}

const categoryRef = z.object({name: z.string().min(1), type: z.literal("expense")});
const PaidForMeSchema = z.object({
    person: z.union([z.object({id: z.string().min(1)}), z.object({name})]),
    amount: z.coerce.number().positive("Type the amount").multipleOf(0.01),
    date: z.coerce.date(),
    category: categoryRef,
    description: z.string().trim().max(191).default(""),
    note: z.string().trim().max(500).nullish().transform((v) => v || null),
    spendKind: z.enum(["need", "keeper", "extra", "mixed"]).nullish(),
    needsAmount: z.coerce.number().positive().nullish(),
});

// Someone paid for something of yours, like groceries: it's your spending, it didn't come out
// of your accounts, and you owe them until you pay them back
export async function LogPaidForMe(form: z.input<typeof PaidForMeSchema>): Promise<ActionResult<{ id: string }>> {
    const parsed = PaidForMeSchema.safeParse(form);
    if (!parsed.success) return {ok: false, error: parsed.error.issues[0]?.message ?? "Check the form"};
    const user = await requireUser();
    const {person, amount, date, category, description, note, spendKind, needsAmount} = parsed.data;
    try {
        const saved = await prisma.$transaction(async (tx) => {
            const entry = await saveEntry(user.id, {
                type: "expense", amount, date, note, accountId: null, person, category, spendKind, needsAmount,
                description: description || category.name,
            }, undefined, tx);
            return tx.transaction.update({where: {id: entry.id}, data: {paidById: entry.personId}});
        });
        return {ok: true, data: {id: saved.id}};
    } catch (error) {
        if (error instanceof EntryError) return {ok: false, error: error.message};
        throw error;
    }
}
