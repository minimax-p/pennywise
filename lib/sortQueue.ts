import {Account} from "@prisma/client";
import prisma from "@/lib/prisma";
import {currencyFormatter, toTransactionRow, transactionRowInclude} from "@/lib/transactionRows";
import {jevEnabled} from "@/lib/categorize/jev";
import {TRUSTED_CATEGORY} from "@/lib/categorize/suggest";
import {cashMove, guessTransferAccount, walletMove} from "@/lib/import/plan";
import {parseSelfNames} from "@/lib/import/zelle";
import {personBalances} from "@/lib/people";
import {CENT, roundMoney} from "@/lib/ledger";
import {notesReaderEnabled} from "@/lib/categorize/noteReader";
import {categoryKind, SpendKind} from "@/lib/kinds";

// What the Sort page shows: transactions waiting for a category, one card per merchant (or
// person), with the likely categories as buttons and, where it fits, a quicker answer:
// "paid you back" for money from someone who owes you, or "a move to Cash" for an ATM line.
// A person's card lists each payment with its own suggestion, since what you paid a friend
// for is different every time.

const MAX_ITEMS = 300;
const MAX_CHOICES = 4;
const AUTO_SORTED_DAYS = 30;

// `kind` is the category's need, keeper or extra
type Choice = { name: string, type: string, icon: string, probability: number | null, kind: SpendKind | null };
// A payment's own suggestion on a person's card, and where it came from (claude, history...)
type Pick = Choice & { by: string | null };

export async function getSortQueue(userId: string) {
    const formatter = await currencyFormatter(userId);
    const where = {userId, needsReview: true, type: {in: ["income", "expense"]}};
    const [total, transactions, categories, accounts, settings, balances] = await Promise.all([
        prisma.transaction.count({where}),
        prisma.transaction.findMany({where, include: transactionRowInclude, orderBy: [{date: 'desc'}, {createdAt: 'desc'}], take: MAX_ITEMS}),
        prisma.category.findMany({where: {OR: [{userId}, {isUniversal: true}], type: {in: ["income", "expense"]}}}),
        prisma.account.findMany({where: {userId, archived: false}}),
        prisma.userSettings.findUnique({where: {userId}}),
        personBalances(userId),
    ]);
    const selfNames = parseSelfNames(settings?.selfNames);
    const categoryOf = (type: string, name: string) => categories.find((c) => c.type === type && c.name === name);

    // Your most used categories, offered when there is nothing better to suggest
    const usage = await prisma.transaction.groupBy({
        by: ["categoryId"],
        where: {userId, type: {in: ["income", "expense"]}, ...TRUSTED_CATEGORY},
        _count: {_all: true},
        orderBy: {_count: {categoryId: "desc"}},
        take: 20,
    });
    const frequent = (type: string) => usage
        .map((u) => categories.find((c) => c.id === u.categoryId))
        .filter((c): c is typeof categories[number] => Boolean(c && c.type === type && c.name !== "Unsorted" && !c.hidden));

    // A move between your own accounts that was filed as spending or income
    const transferHint = (t: typeof transactions[number]) => {
        const account = accounts.find((a) => a.id === t.accountId);
        if (!account) return null;
        const others = accounts.filter((a) => a.id !== account.id);
        const line = {description: t.description, amount: t.type === "income" ? t.amount : -t.amount};
        const other: Account | null | undefined = cashMove(line, account, others) ?? walletMove(line, others, selfNames)
            ?? guessTransferAccount(line, account, others);
        if (!other) return null;
        return {accountId: other.id, accountName: other.name, fromAccountName: account.name, into: t.type === "expense"};
    };

    const groups = new Map<string, typeof transactions>();
    for (const t of transactions) {
        const key = `${t.type}:${t.personId ? `person:${t.personId}` : t.payeeKey ? `payee:${t.payeeKey}` : `id:${t.id}`}`;
        groups.set(key, [...(groups.get(key) ?? []), t]);
    }

    // The category a transaction is in now, when it's one you could keep
    const kindOf = (category: typeof categories[number]) => {
        const kind = categoryKind(category);
        return kind === "unsorted" ? null : kind;
    };
    const currentOf = (t: typeof transactions[number]): Pick | null => {
        const category = categories.find((c) => c.id === t.categoryId);
        if (!category || category.name === "Unsorted" || category.hidden) return null;
        return {
            name: category.name, type: category.type, icon: category.icon, by: t.categorizedBy, kind: kindOf(category),
            probability: t.categorizedBy === "ai" ? t.categoryConfidence : null,
        };
    };

    // The needs share of your last mixed purchase at each merchant, for a one-tap repeat
    const keys = [...new Set(transactions.map((t) => t.payeeKey).filter((k): k is string => Boolean(k)))];
    const mixed = keys.length === 0 ? [] : await prisma.transaction.findMany({
        where: {userId, kind: "mixed", payeeKey: {in: keys}, needsAmount: {not: null}},
        orderBy: {date: "desc"},
        select: {payeeKey: true, amount: true, needsAmount: true},
    });
    const lastShare = new Map<string, number>();
    for (const t of mixed) {
        if (!lastShare.has(t.payeeKey!) && t.amount > 0) lastShare.set(t.payeeKey!, Math.round(t.needsAmount! / t.amount * 100) / 100);
    }

    const cards = [...groups.entries()].map(([key, group]) => {
        const first = group[0];
        const choices: Choice[] = [];
        const add = (choice: Choice | null | undefined) => {
            if (choice && !choices.some((c) => c.name === choice.name) && choices.length < MAX_CHOICES) {
                choices.push({name: choice.name, type: choice.type, icon: choice.icon, probability: choice.probability, kind: choice.kind});
            }
        };
        const byName = (name: string, probability: number | null) => {
            const category = categoryOf(first.type, name);
            return category && name !== "Unsorted" && !category.hidden
                ? {name, type: category.type, icon: category.icon, probability, kind: kindOf(category)} : null;
        };
        // The current guess first (a refund's is a spending category), then Jev's other likely
        // answers, then your usual categories
        const current = currentOf(first);
        add(current);
        const ai = Array.isArray(first.aiSuggestions) ? first.aiSuggestions as { name: string, probability: number }[] : [];
        for (const s of ai) add(byName(s.name, s.probability));
        for (const c of frequent(first.type)) add({name: c.name, type: c.type, icon: c.icon, probability: null, kind: kindOf(c)});

        const owes = first.person ? balances.get(first.person.id) ?? 0 : 0;
        const rows = group.map((t) => toTransactionRow(t, formatter));
        return {
            key,
            ids: group.map((t) => t.id),
            type: first.type as "income" | "expense",
            rows,
            name: rows[0].name,
            total: roundMoney(group.reduce((sum, t) => sum + t.amount, 0)),
            // The suggestion shown as the main button, when there is one
            suggested: current?.name ?? null,
            // The transactions whose category is a suggestion to keep, for "Keep all"
            suggestedIds: group.filter((t) => currentOf(t)).map((t) => t.id),
            choices,
            person: first.person ? {...first.person, owes} : null,
            // A person's card: each payment's own suggestion, in the order of `rows`
            picks: first.person ? group.map(currentOf) : null,
            // Money from someone who owes you, or to someone you owe: the payments that settle it
            paidBack: first.type === "income" && owes > 0 ? settling(group, owes)
                : first.type === "expense" && owes < 0 ? settling(group, -owes) : null,
            transfer: transferHint(first),
            // A rule can be made from the merchant or the person
            canAlways: Boolean(first.personId || first.payeeKey),
            // The needs share of your last mixed purchase here
            lastNeedsShare: first.payeeKey ? lastShare.get(first.payeeKey) ?? null : null,
        };
    });

    // For payments with people when it doesn't matter what for
    const friends = categories.find((c) => c.key === "friends" && !c.hidden);
    return {
        aiEnabled: jevEnabled(), notesAi: notesReaderEnabled(), total, cards,
        friends: friends ? {name: friends.name, icon: friends.icon} : null,
    };
}

// Which payments settle what's owed: one for exactly that much, or else the oldest that fit.
// Never more than is owed, so the rest stays to sort.
function settling(payments: { id: string, amount: number, date: Date }[], owes: number) {
    const exact = payments.find((p) => Math.abs(p.amount - owes) < CENT);
    const ids: string[] = [];
    let amount = 0;
    if (exact) {
        ids.push(exact.id);
        amount = exact.amount;
    } else {
        for (const p of [...payments].sort((a, b) => a.date.getTime() - b.date.getTime())) {
            if (amount + p.amount > owes + CENT) continue;
            ids.push(p.id);
            amount += p.amount;
        }
    }
    return ids.length > 0 ? {ids, amount: roundMoney(amount)} : null;
}

export type SortQueue = Awaited<ReturnType<typeof getSortQueue>>;
export type SortCard = SortQueue["cards"][number];

// What Pennywise filed by itself lately, to spot-check
export async function getAutoSorted(userId: string) {
    const formatter = await currencyFormatter(userId);
    const transactions = await prisma.transaction.findMany({
        where: {
            userId, needsReview: false, type: {in: ["income", "expense"]},
            categorizedBy: {in: ["rule", "history", "keyword", "bank", "ai", "llm"]},
            createdAt: {gte: new Date(Date.now() - AUTO_SORTED_DAYS * 24 * 60 * 60 * 1000)},
        },
        include: transactionRowInclude,
        orderBy: [{createdAt: "desc"}, {date: "desc"}],
        take: 150,
    });
    return transactions.map((t) => ({...toTransactionRow(t, formatter), categorizedBy: t.categorizedBy}));
}

export type AutoSortedRow = Awaited<ReturnType<typeof getAutoSorted>>[number];
