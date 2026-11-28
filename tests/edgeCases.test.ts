import {afterAll, afterEach, beforeEach, describe, expect, it, vi} from "vitest";

// What happens when you change things at different stages: a category ("tag") after
// transactions are in it, one transaction after it was sorted, a payment someone made for you
// after it was logged, a Sort card after it was filed. Each test says what should happen.
// Runs against TEST_DATABASE_URL.
const {testDatabaseUrl, userId} = vi.hoisted(() => {
    const {randomUUID} = require("node:crypto");
    const url = process.env.TEST_DATABASE_URL;
    if (url) process.env.DATABASE_URL = url;
    return {testDatabaseUrl: url, userId: `test-${randomUUID()}`};
});

vi.mock("@/lib/auth", () => ({currentUser: vi.fn(async () => ({id: userId, firstName: null}))}));
vi.mock("next/navigation", () => ({
    redirect: vi.fn(() => {
        throw new Error("redirected");
    }),
}));

import {execFileSync} from "node:child_process";
import {Account} from "@prisma/client";
import prisma from "@/lib/prisma";
import {getKindReport} from "@/lib/reports";
import {getSortQueue} from "@/lib/sortQueue";
import {personBalances} from "@/lib/people";
import {StatementRow} from "@/lib/import/parse";
import {commitImport, planImport} from "@/lib/import/plan";
import {DeleteTransaction, EditTransaction, SaveEntry} from "@/app/(dashboard)/_actions/transactions";
import {MakeTransfer, MarkPaidBack, SortGroup, SortRows, UndoSort} from "@/app/(dashboard)/_actions/review";
import {LogPaidForMe} from "@/app/(dashboard)/_actions/people";
import {CreateCategory, MergeCategory, UpdateCategory} from "@/app/(dashboard)/_actions/categories";
import {SaveRule} from "@/app/(dashboard)/_actions/rules";
import {StartOver} from "@/app/(dashboard)/_actions/startOver";
import {AddNotesFromScreenshot} from "@/app/(dashboard)/_actions/paymentNotes";
import {startFakeOpenAI} from "./fakeOpenAI";

const day = (d: number) => new Date(Date.UTC(2026, 10, d));
const november = [day(1), new Date(Date.UTC(2026, 11, 1) - 1)] as const;
const line = (description: string, amount: number, d: number): StatementRow =>
    ({date: day(d), amount, description, externalId: null, bankCategory: null, skipReason: null});

describe.skipIf(!testDatabaseUrl)("changing things after the fact", () => {
    let chase: Account;
    // Built-in categories a test changed, to put back
    const restore: (() => Promise<unknown>)[] = [];

    async function cleanUp() {
        await prisma.importedRow.deleteMany({where: {account: {userId}}});
        await prisma.transaction.deleteMany({where: {userId}});
        await prisma.rule.deleteMany({where: {userId}});
        await prisma.person.deleteMany({where: {userId}});
        await prisma.account.deleteMany({where: {userId}});
        await prisma.category.deleteMany({where: {userId}});
        await prisma.userSettings.deleteMany({where: {userId}});
    }

    beforeEach(async () => {
        await cleanUp();
        await prisma.userSettings.create({data: {userId, currency: "USD", selfNames: "Test User"}});
        chase = await prisma.account.create({data: {userId, name: "Chase checking", type: "checking", institution: "Chase"}});
    });
    afterEach(async () => {
        for (const undo of restore.splice(0).reverse()) await undo();
    });
    afterAll(async () => {
        await cleanUp();
        await prisma.$disconnect();
    });

    const builtIn = (key: string) => prisma.category.findUniqueOrThrow({where: {key}});
    const keepBuiltIn = async (key: string) => {
        const before = await builtIn(key);
        restore.push(() => prisma.category.update({
            where: {id: before.id}, data: {name: before.name, kind: before.kind, hidden: before.hidden, group: before.group},
        }));
        return before;
    };
    const spend = (description: string, amount: number, category: string, extra: Record<string, unknown> = {}) => SaveEntry({
        type: "expense", amount, date: day(5), description, accountId: chase.id, category: {name: category, type: "expense"}, ...extra,
    });
    const idOf = (r: { ok: boolean }) => (r as unknown as { data: { id: string } }).data.id;
    const importLines = async (rows: StatementRow[]) => commitImport(userId, chase, await planImport(userId, chase, rows));

    describe("editing a category", () => {
        it("changes every transaction in it when its kind changes, past ones too, except one you set yourself", async () => {
            const eatingOut = await keepBuiltIn("eating-out");
            await spend("Pho", 20, "Eating out");
            await spend("Ramen", 25, "Eating out");
            await spend("Work lunch", 12, "Eating out", {spendKind: "need"});
            expect((await getKindReport(userId, ...november)).totals).toMatchObject({need: 12, keeper: 0, extra: 45});

            await UpdateCategory({id: eatingOut.id, name: eatingOut.name, icon: eatingOut.icon, group: eatingOut.group, hidden: false, kind: "keeper"});
            expect((await getKindReport(userId, ...november)).totals).toMatchObject({need: 12, keeper: 45, extra: 0});
        });

        it("keeps transactions, rules and the kind when renamed, and names the new name everywhere", async () => {
            const comics = await CreateCategory({name: "Comics", icon: "📚", type: "expense", group: "Life", kind: "keeper"});
            await spend("Midtown Comics", 18, "Comics");
            expect((await SaveRule({kind: "contains", pattern: "MIDTOWN", direction: "expense", category: {name: "Comics", type: "expense"}})).ok).toBe(true);

            expect(await UpdateCategory({id: comics.id, name: "Books & comics", icon: "📚", group: "Life", hidden: false, kind: "keeper"}))
                .toEqual({ok: true, data: null});
            const report = await getKindReport(userId, ...november);
            expect(report.categories).toMatchObject([{name: "Books & comics", kind: "keeper", amount: 18}]);
            expect(await prisma.rule.findFirst({where: {userId}, include: {category: true}})).toMatchObject({category: {name: "Books & comics"}});
            // The next import is filed by the rule under the new name
            await importLines([line("MIDTOWN COMICS 0042", -9, 7)]);
            expect(await prisma.transaction.findFirstOrThrow({where: {userId, amount: 9}, include: {category: true}}))
                .toMatchObject({needsReview: false, category: {name: "Books & comics"}});
        });

        it("still counts a hidden category's transactions, but stops offering it", async () => {
            const comics = await CreateCategory({name: "Comics", icon: "📚", type: "expense", group: "Life"});
            await spend("Midtown Comics", 18, "Comics");
            await UpdateCategory({id: comics.id, name: "Comics", icon: "📚", group: "Life", hidden: true, kind: "extra"});
            expect((await getKindReport(userId, ...november)).totals.extra).toBe(18);
            // Filing something new into it still works if you pick it on purpose
            expect((await spend("Forbidden Planet", 22, "Comics")).ok).toBe(true);
        });

        it("moves everything when merged, and the transactions take the new category's kind", async () => {
            const comics = await CreateCategory({name: "Comics", icon: "📚", type: "expense", group: "Life", kind: "keeper"});
            const books = await CreateCategory({name: "Books", icon: "📖", type: "expense", group: "Life", kind: "extra"});
            await spend("Midtown Comics", 18, "Comics");
            await spend("Kinokuniya", 30, "Comics", {spendKind: "need"});
            await SaveEntry({
                type: "expense", amount: 40, date: day(6), description: "Comics for two", accountId: chase.id, category: null,
                lines: [{amount: 20, category: {name: "Comics", type: "expense"}}, {amount: 20, person: {name: "Alex Nguyen"}}],
            });
            await SaveRule({kind: "contains", pattern: "MIDTOWN", direction: "expense", category: {name: "Comics", type: "expense"}});

            expect(await MergeCategory({fromId: comics.id, intoId: books.id})).toEqual({ok: true, data: {moved: 2}});
            const report = await getKindReport(userId, ...november);
            expect(report.totals).toMatchObject({need: 30, keeper: 0, extra: 38});
            expect(await prisma.transactionLine.count({where: {categoryId: books.id}})).toBe(1);
            expect(await prisma.rule.findFirst({where: {userId}})).toMatchObject({categoryId: books.id});
            expect(await prisma.category.findUnique({where: {id: comics.id}})).toBeNull();
        });

        it("doesn't bring back a built-in category you merged away the next time it deploys", async () => {
            const cash = await keepBuiltIn("untracked-cash");
            const fees = await builtIn("fees");
            await spend("Lost a twenty", 20, "Untracked cash");
            expect((await MergeCategory({fromId: cash.id, intoId: fees.id})).ok).toBe(true);
            // Deploying runs the seed, which adds built-in categories that are missing
            execFileSync("node", ["prisma/seed.mjs"], {env: {...process.env, DATABASE_URL: testDatabaseUrl}, stdio: "pipe"});
            const after = await prisma.category.findMany({where: {key: "untracked-cash"}});
            expect(after).toHaveLength(1);
            expect(after[0]).toMatchObject({hidden: true});
            expect(await prisma.transaction.findFirstOrThrow({where: {userId}, include: {category: true}})).toMatchObject({category: {key: "fees"}});
            // Its name still finds it when picked on purpose, as with any hidden category
            expect((await spend("Lost a ten", 10, cash.name)).ok).toBe(true);
        });
    });

    describe("editing one transaction", () => {
        it("only changes that one, though the next one from the same place follows it", async () => {
            await importLines([line("ACME DEPOT #12", -10, 2), line("ACME DEPOT #12", -11, 3)]);
            const [first, second] = await prisma.transaction.findMany({where: {userId}, orderBy: {amount: "asc"}});
            expect((await SortGroup({ids: [first.id], category: "Household"})).ok).toBe(true);
            expect(await prisma.transaction.findUniqueOrThrow({where: {id: second.id}, include: {category: true}}))
                .toMatchObject({needsReview: true, category: {name: "Unsorted"}});
            await importLines([line("ACME DEPOT #12", -12, 9)]);
            expect(await prisma.transaction.findFirstOrThrow({where: {userId, amount: 12}, include: {category: true}}))
                .toMatchObject({needsReview: false, categorizedBy: "history", category: {name: "Household"}});
        });

        it("refuses a needs part bigger than a new amount, and scales it when the bank's amount differs", async () => {
            const target = await spend("Target", 140, "Shopping", {spendKind: "mixed", needsAmount: 70});
            expect(await SaveEntry({id: idOf(target), type: "expense", amount: 50, date: day(5), description: "Target", accountId: chase.id,
                category: {name: "Shopping", type: "expense"}, spendKind: "mixed", needsAmount: 70}))
                .toEqual({ok: false, error: "The needs part has to be more than 0 and less than the whole amount"});

            // The bank's amount is final: a purchase logged as 140 posts as 150, still half needs
            await importLines([line("TARGET 00012345", -150, 6)]);
            expect(await prisma.transaction.findUniqueOrThrow({where: {id: idOf(target)}}))
                .toMatchObject({amount: 150, kind: "mixed", needsAmount: 75});
        });

        it("forgets mixed when it becomes a split, money in or a move", async () => {
            const base = {type: "expense" as const, amount: 140, date: day(5), description: "Target", accountId: chase.id};
            const target = idOf(await spend("Target", 140, "Shopping", {spendKind: "mixed", needsAmount: 70}));
            expect((await SaveEntry({...base, id: target, category: null, spendKind: null,
                lines: [{amount: 70, category: {name: "Groceries", type: "expense"}}, {amount: 70, category: {name: "Shopping", type: "expense"}}]})).ok).toBe(true);
            expect(await prisma.transaction.findUniqueOrThrow({where: {id: target}})).toMatchObject({kind: null, needsAmount: null});

            const second = idOf(await spend("Target", 90, "Shopping", {spendKind: "mixed", needsAmount: 30}));
            const savings = await prisma.account.create({data: {userId, name: "Savings", type: "savings"}});
            await EditTransaction({id: second, type: "transfer", amount: 90, date: day(5), accountId: chase.id, toAccountId: savings.id});
            expect(await prisma.transaction.findUniqueOrThrow({where: {id: second}})).toMatchObject({type: "transfer", kind: null, needsAmount: null});

            const third = idOf(await spend("Atm", 60, "Shopping", {spendKind: "keeper"}));
            const cash = await prisma.account.create({data: {userId, name: "Cash", type: "cash"}});
            expect((await MakeTransfer({ids: [third], accountId: cash.id})).ok).toBe(true);
            expect(await prisma.transaction.findUniqueOrThrow({where: {id: third}})).toMatchObject({type: "transfer", kind: null});
        });
    });

    describe("a payment someone made for you", () => {
        const paidForMe = () => LogPaidForMe({
            person: {name: "Sang Dao"}, amount: 40, date: day(2), category: {name: "Groceries", type: "expense"},
        });

        it("can't be moved onto one of your accounts or turned into money in, which would count it twice", async () => {
            const id = idOf(await paidForMe());
            const edit = {id, amount: 40, date: day(2), description: "Groceries", category: {name: "Groceries", type: "expense" as const}};
            expect(await SaveEntry({...edit, type: "expense", accountId: chase.id}))
                .toEqual({ok: false, error: "Sang Dao paid for this, so it didn't come out of your accounts"});
            expect(await SaveEntry({...edit, type: "income", accountId: null}))
                .toEqual({ok: false, error: "Sang Dao paid for this, so it stays money spent"});
            // Changing what it was for is fine
            expect((await SaveEntry({...edit, type: "expense", accountId: null, category: {name: "Household", type: "expense"}})).ok).toBe(true);
            const sang = await prisma.person.findFirstOrThrow({where: {userId}});
            expect((await personBalances(userId)).get(sang.id)).toBe(-40);
        });

        it("can't be left for Sort, where it would look like a Zelle to settle", async () => {
            const id = idOf(await paidForMe());
            expect(await SaveEntry({id, type: "expense", amount: 40, date: day(2), description: "Groceries", accountId: null, category: null}))
                .toEqual({ok: false, error: "Sang Dao paid for this: pick what it was for"});
            // Even if it got there, settling up only takes real payments
            await prisma.transaction.update({where: {id}, data: {needsReview: true}});
            expect(await MarkPaidBack({ids: [id]})).toMatchObject({ok: false});
            expect(await SortRows({rows: [{id, category: null, paidBack: true}]}))
                .toEqual({ok: false, error: "Sang Dao paid for this, so it isn't a payment to settle up with"});
        });

        it("takes the debt with it when deleted", async () => {
            const id = idOf(await paidForMe());
            await DeleteTransaction({id});
            const sang = await prisma.person.findFirstOrThrow({where: {userId}});
            expect((await personBalances(userId)).get(sang.id) ?? 0).toBe(0);
        });

        it("isn't mistaken for a Zelle in a screenshot", async () => {
            await paidForMe();
            await importLines([line("Zelle payment to SANG DAO JPM99aa11", -40, 4)]);
            // A day from each: without telling them apart, it couldn't pick one
            const fake = await startFakeOpenAI(() => ({payments: [{name: "Sang", amount: 40, date: "2026-11-03", direction: "sent", note: "for the groceries"}]}));
            try {
                expect(await AddNotesFromScreenshot({mediaType: "image/png", data: "A".repeat(200)})).toMatchObject({ok: true, data: {added: 1}});
            } finally {
                await fake.stop();
            }
            expect(await prisma.transaction.findFirstOrThrow({where: {userId, accountId: chase.id}})).toMatchObject({note: "for the groceries"});
        });

        it("goes away with Start over, and so does what you owe", async () => {
            await paidForMe();
            expect((await StartOver("transactions", "DELETE")).ok).toBe(true);
            const sang = await prisma.person.findFirstOrThrow({where: {userId}});
            expect((await personBalances(userId)).get(sang.id) ?? 0).toBe(0);
            await paidForMe();
            expect((await StartOver("everything", "DELETE")).ok).toBe(true);
            expect(await prisma.person.count({where: {userId}})).toBe(0);
        });
    });

    describe("Sort cards", () => {
        it("refuses to pay someone back more than you owe them, line by line too", async () => {
            await LogPaidForMe({person: {name: "Sang Dao"}, amount: 15, date: day(2), category: {name: "Groceries", type: "expense"}});
            await importLines([line("Zelle payment to SANG DAO JPM99aa11", -40, 4)]);
            const [card] = (await getSortQueue(userId)).cards;
            expect(card.paidBack).toBeNull();
            expect(await SortRows({rows: [{id: card.ids[0], category: null, paidBack: true}]}))
                .toEqual({ok: false, error: "That's more than you owe Sang Dao. Use Split or edit to settle part of it."});
        });

        it("puts the kind back on Undo", async () => {
            await importLines([line("ACME DEPOT #12", -100, 2)]);
            const [card] = (await getSortQueue(userId)).cards;
            const sorted = await SortGroup({ids: card.ids, category: "Shopping", kind: "mixed", needsAmount: 40});
            if (!sorted.ok) throw new Error(sorted.error);
            expect(await UndoSort(sorted.data.undo)).toEqual({ok: true, data: null});
            expect(await prisma.transaction.findUniqueOrThrow({where: {id: card.ids[0]}, include: {category: true}}))
                .toMatchObject({kind: null, needsAmount: null, needsReview: true, category: {name: "Unsorted"}});
        });

        it("doesn't file into a hidden Friends category without asking", async () => {
            const friends = await keepBuiltIn("friends");
            await prisma.category.update({where: {id: friends.id}, data: {hidden: true}});
            await importLines([line("Zelle payment to SANG DAO JPM99aa11", -12, 4)]);
            const queue = await getSortQueue(userId);
            expect(queue.friends).toBeNull();
            expect(await SortRows({rows: [{id: queue.cards[0].ids[0], category: null}]}))
                .toEqual({ok: false, error: "Pick a category for each payment"});
        });

        it("is harmless when the same card is filed twice, from two tabs", async () => {
            await importLines([line("ACME DEPOT #12", -100, 2)]);
            const [card] = (await getSortQueue(userId)).cards;
            expect((await SortGroup({ids: card.ids, category: "Shopping"})).ok).toBe(true);
            expect((await SortGroup({ids: card.ids, category: "Household"})).ok).toBe(true);
            expect(await prisma.transaction.count({where: {userId}})).toBe(1);
            expect((await getKindReport(userId, ...november)).totals).toMatchObject({need: 100, extra: 0});
        });
    });
});
