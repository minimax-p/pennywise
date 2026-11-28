"use server";

import {ActionResult, requireUser} from "@/lib/actionResult";
import z from "zod";
import {Category} from "@prisma/client";
import prisma from "@/lib/prisma";
import {jevEnabled} from "@/lib/categorize/jev";
import {categorizationFields, suggestCategories} from "@/lib/categorize/suggest";
import {findCategory, getSplitCategory} from "@/lib/entries";
import {categoryFits} from "@/lib/rules";
import {merchantName} from "@/lib/merchant";
import {getTransferCategory} from "@/lib/accounts";
import {remember, restore} from "@/lib/sortUndo";
import {personBalances} from "@/lib/people";
import {CENT, roundMoney} from "@/lib/ledger";
import {categoryByKey} from "@/lib/categoryKeys";
import {notesReaderEnabled} from "@/lib/categorize/noteReader";
import {readOne, readWaitingNotes} from "@/lib/categorize/people";
import {KindError, kindFields} from "@/lib/kinds";

const SortSchema = z.object({
    id: z.string().min(1),
    category: z.string().min(1).max(191),
    // The category's type when it differs from the money's direction: money back in a
    // spending category is a refund
    categoryType: z.enum(["income", "expense"]).optional(),
    // Also sort the other waiting transactions from the same merchant
    applyToMerchant: z.boolean(),
});

export async function SortTransaction(form: z.input<typeof SortSchema>): Promise<ActionResult<{ sorted: number }>> {
    const parsed = SortSchema.safeParse(form);
    if (!parsed.success) return {ok: false, error: "Invalid request"};
    const user = await requireUser();
    const {id, category, categoryType, applyToMerchant} = parsed.data;

    const transaction = await prisma.transaction.findFirst({where: {id, userId: user.id, type: {in: ["income", "expense"]}}});
    if (!transaction) return {ok: false, error: "Transaction not found"};

    const categories = await prisma.category.findMany({
        where: {name: category, type: categoryType ?? transaction.type, OR: [{userId: user.id}, {isUniversal: true}]},
    });
    const categoryRow = categories.find((c) => c.userId === user.id) ?? categories[0];
    if (!categoryRow) return {ok: false, error: "Category not found"};
    // Spending can't go in an income category
    if (transaction.type === "expense" && categoryRow.type !== "expense") return {ok: false, error: "Pick a spending category"};

    const sorted = {categoryId: categoryRow.id, categorizedBy: "you", needsReview: categoryRow.name === "Unsorted", categoryConfidence: null};
    await prisma.transaction.update({where: {id}, data: sorted});

    let others = 0;
    if (applyToMerchant && transaction.payeeKey) {
        const result = await prisma.transaction.updateMany({
            where: {userId: user.id, payeeKey: transaction.payeeKey, type: transaction.type, needsReview: true, NOT: {id}},
            data: {...sorted, categorizedBy: "history"},
        });
        others = result.count;
    }

    return {ok: true, data: {sorted: 1 + others}};
}

const AcceptSchema = z.object({ids: z.array(z.string().min(1)).max(500)});

// Keeps the suggested category of each transaction that has one
export async function AcceptSuggestions(form: z.infer<typeof AcceptSchema>): Promise<ActionResult<{ accepted: number }>> {
    const parsed = AcceptSchema.safeParse(form);
    if (!parsed.success) return {ok: false, error: "Invalid request"};
    const user = await requireUser();

    const result = await prisma.transaction.updateMany({
        where: {
            id: {in: parsed.data.ids}, userId: user.id, needsReview: true,
            type: {in: ["income", "expense"]}, NOT: {category: {name: "Unsorted"}},
        },
        data: {needsReview: false, categorizedBy: "you", categoryConfidence: null},
    });
    return {ok: true, data: {accepted: result.count}};
}

const ASK_AI_LIMIT = 300;

// Fills in categories for waiting transactions from your history and Jev
export async function AskAiToSort(): Promise<ActionResult<{ sorted: number, suggested: number, left: number }>> {
    const user = await requireUser();
    if (!jevEnabled()) {
        return {ok: false, error: "AI sorting is off. Add TYPESAFE_API_KEY to the server's .env to turn it on."};
    }

    const waiting = await prisma.transaction.findMany({
        where: {userId: user.id, needsReview: true, type: {in: ["income", "expense"]}},
        include: {account: {select: {name: true, type: true}}},
        orderBy: {date: "desc"},
        take: ASK_AI_LIMIT,
    });

    const suggestions = await suggestCategories(
        user.id,
        waiting.map((t) => ({
            description: t.description,
            amount: t.type === "income" ? t.amount : -t.amount,
            date: t.date,
            bankCategory: null,
            accountName: t.account?.name ?? null,
            accountType: t.account?.type ?? null,
            personId: t.personId,
            note: t.note,
        })),
        // Jev or the notes reader already answered these once
        (i) => waiting[i].categorizedBy !== "ai" && waiting[i].categorizedBy !== "llm",
    );

    const categories = await prisma.category.findMany({
        where: {OR: [{userId: user.id}, {isUniversal: true}], type: {in: ["income", "expense"]}},
    });
    let sorted = 0;
    let suggested = 0;
    for (const [i, transaction] of waiting.entries()) {
        const suggestion = suggestions[i];
        if (suggestion.source === "none") continue;
        const category = categories.find((c) => c.type === transaction.type && c.name === suggestion.name && c.userId === user.id)
            ?? categories.find((c) => c.type === transaction.type && c.name === suggestion.name);
        if (!category) continue;
        const fields = categorizationFields(suggestion);
        await prisma.transaction.update({
            where: {id: transaction.id},
            data: {categoryId: category.id, ...fields, ...(suggestion.rename ? {merchant: suggestion.rename} : {})},
        });
        if (fields.needsReview) suggested++;
        else sorted++;
    }

    const left = await prisma.transaction.count({where: {userId: user.id, needsReview: true, type: {in: ["income", "expense"]}}});
    return {ok: true, data: {sorted, suggested, left}};
}

const IdsSchema = z.array(z.string().min(1)).min(1).max(500);

const SortGroupSchema = z.object({
    ids: IdsSchema,
    category: z.string().min(1).max(191),
    categoryType: z.enum(["income", "expense"]).optional(),
    // Also make a rule, so this merchant or person is filed like this from now on
    always: z.boolean().default(false),
    // Need, keeper or extra when it isn't what the category says; mixed for a single purchase
    kind: z.enum(["need", "keeper", "extra", "mixed"]).nullish(),
    needsAmount: z.number().positive().nullish(),
});

type Sorted = { sorted: number, undo: string, rule: string | null };

// Files a Sort card (a merchant's or person's waiting transactions) under one category
export async function SortGroup(form: z.input<typeof SortGroupSchema>): Promise<ActionResult<Sorted>> {
    const parsed = SortGroupSchema.safeParse(form);
    if (!parsed.success) return {ok: false, error: "Invalid request"};
    const user = await requireUser();
    const {ids, category, categoryType, always, kind, needsAmount} = parsed.data;

    const transactions = await prisma.transaction.findMany({
        where: {id: {in: ids}, userId: user.id, type: {in: ["income", "expense"]}},
        include: {person: true},
    });
    if (transactions.length === 0) return {ok: false, error: "Transaction not found"};
    const type = transactions[0].type;
    const categoryRow = await findCategory(prisma, user.id, category, categoryType ?? type);
    if (!categoryRow) return {ok: false, error: "Category not found"};
    if (transactions.some((t) => !categoryFits(t.type, categoryRow.type))) return {ok: false, error: "Pick a spending category"};
    let kinds;
    try {
        if (kind === "mixed" && (transactions.length > 1 || transactions[0].type !== "expense")) {
            return {ok: false, error: "Only a single purchase can be part need, part extra"};
        }
        kinds = kindFields(kind, categoryRow, transactions[0].amount, needsAmount);
    } catch (error) {
        if (error instanceof KindError) return {ok: false, error: error.message};
        throw error;
    }

    return prisma.$transaction(async (tx) => {
        const undo = await remember(tx, user.id, transactions.map((t) => t.id));
        await tx.transactionLine.deleteMany({where: {transactionId: {in: transactions.map((t) => t.id)}}});
        await tx.transaction.updateMany({
            where: {id: {in: transactions.map((t) => t.id)}},
            data: {categoryId: categoryRow.id, categorizedBy: "you", needsReview: categoryRow.name === "Unsorted", categoryConfidence: null, ...kinds},
        });
        let rule: string | null = null;
        const first = transactions[0];
        if (always && (first.personId || first.payeeKey)) {
            const match = first.personId
                ? {kind: "person", personId: first.personId, direction: type}
                : {kind: "merchant", pattern: first.payeeKey, direction: type};
            // A merchant or person already with a rule gets the new category
            const existing = await tx.rule.findFirst({where: {userId: user.id, ...match}});
            if (existing) {
                rule = (await tx.rule.update({where: {id: existing.id}, data: {categoryId: categoryRow.id}})).label;
            } else {
                const created = await tx.rule.create({
                    data: {...match, userId: user.id, categoryId: categoryRow.id, label: first.person?.name ?? merchantName(first)},
                });
                undo.withRule(created.id);
                rule = created.label;
            }
        }
        return {ok: true as const, data: {sorted: transactions.length, undo: undo.token, rule}};
    });
}

// Money from someone who owes you, or to someone you owe: it settles up instead of counting
// as income or spending. Never more than is owed: payments past that are left to sort.
export async function MarkPaidBack(form: { ids: string[] }): Promise<ActionResult<Sorted>> {
    const parsed = IdsSchema.safeParse(form.ids);
    if (!parsed.success) return {ok: false, error: "Invalid request"};
    const user = await requireUser();
    const transactions = await prisma.transaction.findMany({
        // What someone paid for you is the debt, not a payment that settles it
        where: {id: {in: parsed.data}, userId: user.id, type: {in: ["income", "expense"]}, personId: {not: null}, paidById: null},
        orderBy: {date: "asc"},
    });
    if (transactions.length === 0) return {ok: false, error: "Only money with a person can be paid back"};
    return prisma.$transaction(async (tx) => {
        const balances = await personBalances(user.id, tx);
        const settled = [];
        for (const t of transactions) {
            // What they owe you, or for money you sent, what you owe them
            const owed = (balances.get(t.personId!) ?? 0) * (t.type === "income" ? 1 : -1);
            if (t.amount > owed + CENT) continue;
            balances.set(t.personId!, roundMoney((balances.get(t.personId!) ?? 0) + (t.type === "income" ? -t.amount : t.amount)));
            settled.push(t);
        }
        if (settled.length === 0) {
            return {ok: false as const, error: transactions[0].type === "income"
                ? "That's more than they owe you. Use Split or edit to settle part of it."
                : "That's more than you owe them. Use Split or edit to settle part of it."};
        }
        const undo = await remember(tx, user.id, settled.map((t) => t.id));
        const split = await getSplitCategory(tx);
        for (const t of settled) {
            await tx.transactionLine.deleteMany({where: {transactionId: t.id}});
            await tx.transactionLine.create({data: {transactionId: t.id, amount: t.amount, personId: t.personId}});
            await tx.transaction.update({
                where: {id: t.id},
                data: {categoryId: split.id, categorizedBy: "you", needsReview: false, categoryConfidence: null},
            });
        }
        return {ok: true as const, data: {sorted: settled.length, undo: undo.token, rule: null}};
    });
}

const SortRowsSchema = z.object({
    rows: z.array(z.object({
        id: z.string().min(1),
        // Null files it as Friends: paid back for something, it doesn't matter what
        category: z.string().min(1).max(191).nullable(),
        categoryType: z.enum(["income", "expense"]).optional(),
        // Money from someone who owes you, settling their share
        paidBack: z.boolean().optional(),
    })).min(1).max(500),
    // A rule for the person, when every payment went to the same category
    always: z.boolean().default(false),
});

// Files a person's card: each payment under its own category
export async function SortRows(form: z.input<typeof SortRowsSchema>): Promise<ActionResult<Sorted>> {
    const parsed = SortRowsSchema.safeParse(form);
    if (!parsed.success) return {ok: false, error: "Invalid request"};
    const user = await requireUser();
    const {rows, always} = parsed.data;

    const transactions = await prisma.transaction.findMany({
        where: {id: {in: rows.map((r) => r.id)}, userId: user.id, type: {in: ["income", "expense"]}},
        include: {person: true},
        orderBy: {date: "asc"},
    });
    if (transactions.length === 0) return {ok: false, error: "Transaction not found"};
    const friends = await categoryByKey("friends");
    const balances = rows.some((r) => r.paidBack) ? await personBalances(user.id) : new Map<string, number>();
    const plan: { t: typeof transactions[number], category: Category | null, paidBack: boolean }[] = [];
    for (const row of rows) {
        const t = transactions.find((x) => x.id === row.id);
        if (!t) continue;
        if (row.paidBack) {
            if (!t.personId) return {ok: false, error: "Only money with a person can be paid back"};
            if (t.paidById) return {ok: false, error: `${t.person?.name ?? "They"} paid for this, so it isn't a payment to settle up with`};
            // Never more than is owed, in either direction
            const balance = balances.get(t.personId) ?? 0;
            const owed = t.type === "income" ? balance : -balance;
            if (t.amount > owed + CENT) {
                const name = t.person?.name ?? "them";
                return {ok: false, error: t.type === "income"
                    ? `That's more than ${name} owes you. Use Split or edit to settle part of it.`
                    : `That's more than you owe ${name}. Use Split or edit to settle part of it.`};
            }
            balances.set(t.personId, roundMoney(balance + (t.type === "income" ? -t.amount : t.amount)));
            plan.push({t, category: null, paidBack: true});
            continue;
        }
        // Friends is where the ones you don't remember go, unless you hid it
        if (!row.category && friends.hidden) return {ok: false, error: "Pick a category for each payment"};
        const category = row.category ? await findCategory(prisma, user.id, row.category, row.categoryType ?? t.type) : friends;
        if (!category) return {ok: false, error: `There is no category called ${row.category}`};
        if (!categoryFits(t.type, category.type)) return {ok: false, error: "Pick a spending category"};
        plan.push({t, category, paidBack: false});
    }

    return prisma.$transaction(async (tx) => {
        const undo = await remember(tx, user.id, plan.map((p) => p.t.id));
        const split = await getSplitCategory(tx);
        for (const {t, category, paidBack} of plan) {
            await tx.transactionLine.deleteMany({where: {transactionId: t.id}});
            if (paidBack) await tx.transactionLine.create({data: {transactionId: t.id, amount: t.amount, personId: t.personId}});
            await tx.transaction.update({
                where: {id: t.id},
                data: {
                    categoryId: paidBack ? split.id : category!.id, categorizedBy: "you",
                    needsReview: !paidBack && category!.name === "Unsorted", categoryConfidence: null,
                },
            });
        }
        let rule: string | null = null;
        const first = plan[0]?.t;
        const same = plan.every((p) => !p.paidBack && p.category?.id === plan[0].category?.id && p.t.type === first.type);
        if (always && same && first?.personId && plan[0].category) {
            const match = {kind: "person", personId: first.personId, direction: first.type};
            const existing = await tx.rule.findFirst({where: {userId: user.id, ...match}});
            if (existing) {
                rule = (await tx.rule.update({where: {id: existing.id}, data: {categoryId: plan[0].category.id}})).label;
            } else {
                const created = await tx.rule.create({
                    data: {...match, userId: user.id, categoryId: plan[0].category.id, label: first.person?.name ?? merchantName(first)},
                });
                undo.withRule(created.id);
                rule = created.label;
            }
        }
        return {ok: true as const, data: {sorted: plan.length, undo: undo.token, rule}};
    });
}

// The AI model reads the notes on every payment with a person waiting here
export async function ReadPeopleNotes(): Promise<ActionResult<{ sorted: number, suggested: number, left: number }>> {
    const user = await requireUser();
    if (!notesReaderEnabled()) return {ok: false, error: "Set up an AI model in the server's .env to read your notes. See the README."};
    const {sorted, suggested, read} = await readWaitingNotes(user.id);
    if (read === 0 && sorted + suggested === 0) {
        const waiting = await prisma.transaction.count({where: {userId: user.id, needsReview: true, personId: {not: null}}});
        if (waiting > 0) return {ok: false, error: "The AI model couldn't be reached. Try again in a minute, or see the server's log."};
    }
    const left = await prisma.transaction.count({where: {userId: user.id, needsReview: true, type: {in: ["income", "expense"]}}});
    return {ok: true, data: {sorted, suggested, left}};
}

const NoteSchema = z.object({id: z.string().min(1), note: z.string().max(500)});

// A note typed on the Sort page; the AI model, when there is one, reads it for a suggestion
export async function SaveNote(form: z.input<typeof NoteSchema>): Promise<ActionResult<null>> {
    const parsed = NoteSchema.safeParse(form);
    if (!parsed.success) return {ok: false, error: "Invalid request"};
    const user = await requireUser();
    const note = parsed.data.note.trim() || null;
    const result = await prisma.transaction.updateMany({where: {id: parsed.data.id, userId: user.id}, data: {note}});
    if (result.count === 0) return {ok: false, error: "Transaction not found"};
    if (note) await readOne(user.id, parsed.data.id);
    return {ok: true, data: null};
}

// An ATM withdrawal, card payment or the like that was filed as spending or income becomes a
// move between your accounts
export async function MakeTransfer(form: { ids: string[], accountId: string }): Promise<ActionResult<Sorted>> {
    const parsed = z.object({ids: IdsSchema, accountId: z.string().min(1)}).safeParse(form);
    if (!parsed.success) return {ok: false, error: "Invalid request"};
    const user = await requireUser();
    const other = await prisma.account.findFirst({where: {id: parsed.data.accountId, userId: user.id}});
    if (!other) return {ok: false, error: "Account not found"};
    const transactions = await prisma.transaction.findMany({
        where: {id: {in: parsed.data.ids}, userId: user.id, type: {in: ["income", "expense"]}, accountId: {not: null}},
    });
    if (transactions.length === 0 || transactions.some((t) => t.accountId === other.id)) return {ok: false, error: "Pick another account"};
    return prisma.$transaction(async (tx) => {
        const undo = await remember(tx, user.id, transactions.map((t) => t.id));
        const transfer = await getTransferCategory(tx);
        for (const t of transactions) {
            await tx.transactionLine.deleteMany({where: {transactionId: t.id}});
            await tx.transaction.update({
                where: {id: t.id},
                data: {
                    type: "transfer", categoryId: transfer.id, payeeKey: null, personId: null, kind: null, needsAmount: null, paidById: null,
                    accountId: t.type === "expense" ? t.accountId : other.id,
                    toAccountId: t.type === "expense" ? other.id : t.accountId,
                    needsReview: false, categorizedBy: null, categoryConfidence: null,
                },
            });
        }
        return {ok: true as const, data: {sorted: transactions.length, undo: undo.token, rule: null}};
    });
}

export async function UndoSort(token: string): Promise<ActionResult<null>> {
    const user = await requireUser();
    const restored = await prisma.$transaction((tx) => restore(tx, user.id, token));
    return restored ? {ok: true, data: null} : {ok: false, error: "Too late to undo that one"};
}

// Something Pennywise filed by itself was wrong: back to the Sort page
export async function ReturnToSort(id: string): Promise<ActionResult<null>> {
    const user = await requireUser();
    const result = await prisma.transaction.updateMany({
        where: {id, userId: user.id, type: {in: ["income", "expense"]}},
        data: {needsReview: true},
    });
    return result.count ? {ok: true, data: null} : {ok: false, error: "Transaction not found"};
}
