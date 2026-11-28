import {afterAll, beforeEach, describe, expect, it, vi} from "vitest";

// Needs, keepers and extras: what counts as what, mixed purchases, someone paying for you,
// and the report. The database parts run against TEST_DATABASE_URL.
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

import {Account} from "@prisma/client";
import prisma from "@/lib/prisma";
import {kindAmounts, kindFields, KindError} from "@/lib/kinds";
import {getKindReport} from "@/lib/reports";
import {getSortQueue} from "@/lib/sortQueue";
import {personBalances} from "@/lib/people";
import {splitLabel} from "@/app/(dashboard)/_components/TransactionList";
import {StatementRow} from "@/lib/import/parse";
import {commitImport, planImport} from "@/lib/import/plan";
import {SaveEntry} from "@/app/(dashboard)/_actions/transactions";
import {MarkPaidBack, SortGroup} from "@/app/(dashboard)/_actions/review";
import {DeletePerson, LogPaidForMe, MergePeople} from "@/app/(dashboard)/_actions/people";
import {CreateCategory, UpdateCategory} from "@/app/(dashboard)/_actions/categories";
import {currencyFormatter, toTransactionRow, transactionRowInclude} from "@/lib/transactionRows";

const groceries = {type: "expense", kind: "need", name: "Groceries"};
const eatingOut = {type: "expense", kind: "extra", name: "Eating out"};
const unsorted = {type: "expense", kind: null, name: "Unsorted"};
const paycheck = {type: "income", kind: null, name: "Paycheck"};

describe("what counts as a need or a want", () => {
    it("follows the category, unless the transaction says otherwise", () => {
        expect(kindAmounts({type: "expense", amount: 40, category: groceries})).toEqual({need: 40, keeper: 0, extra: 0, unsorted: 0});
        expect(kindAmounts({type: "expense", amount: 40, category: eatingOut, kind: "keeper"})).toMatchObject({keeper: 40, extra: 0});
        // Your own category without a kind is an extra
        expect(kindAmounts({type: "expense", amount: 9, category: {type: "expense", kind: null, name: "Comics"}})).toMatchObject({extra: 9});
        expect(kindAmounts({type: "income", amount: 2000, category: paycheck})).toEqual({need: 0, keeper: 0, extra: 0, unsorted: 0});
    });

    it("splits a mixed purchase into its needs part and extras", () => {
        expect(kindAmounts({type: "expense", amount: 140, category: {type: "expense", kind: "extra", name: "Shopping"}, kind: "mixed", needsAmount: 60}))
            .toEqual({need: 60, keeper: 0, extra: 80, unsorted: 0});
        // A needs part bigger than the purchase is all needs
        expect(kindAmounts({type: "expense", amount: 20, category: groceries, kind: "mixed", needsAmount: 50})).toMatchObject({need: 20, extra: 0});
    });

    it("lowers a kind with money back, and counts only your own shares", () => {
        expect(kindAmounts({type: "income", amount: 30, category: eatingOut})).toMatchObject({extra: -30});
        expect(kindAmounts({
            type: "expense", amount: 60, category: {type: "split", kind: null, name: "Split"},
            lines: [{amount: 30, category: eatingOut}, {amount: 30, category: null}],
        })).toMatchObject({extra: 30, need: 0});
    });

    it("keeps what's waiting on Sort apart, whatever was picked for it", () => {
        expect(kindAmounts({type: "expense", amount: 12, category: unsorted, kind: "need"})).toEqual({need: 0, keeper: 0, extra: 0, unsorted: 12});
    });

    it("stores only what differs from the category, and checks a needs part", () => {
        expect(kindFields(undefined, groceries, 40)).toEqual({});
        expect(kindFields("need", groceries, 40)).toEqual({kind: null, needsAmount: null});
        expect(kindFields("extra", groceries, 40)).toEqual({kind: "extra", needsAmount: null});
        expect(kindFields("mixed", groceries, 140, 60.004)).toEqual({kind: "mixed", needsAmount: 60});
        expect(() => kindFields("mixed", groceries, 140, 140)).toThrow(KindError);
        expect(() => kindFields("mixed", groceries, 140, 60, true)).toThrow(KindError);
    });
});

const line = (description: string, amount: number, d: number): StatementRow =>
    ({date: new Date(Date.UTC(2026, 10, d)), amount, description, externalId: null, bankCategory: null, skipReason: null});

describe.skipIf(!testDatabaseUrl)("needs and wants in your data", () => {
    let chase: Account;
    const november = [new Date(Date.UTC(2026, 10, 1)), new Date(Date.UTC(2026, 11, 1) - 1)] as const;

    async function cleanUp() {
        await prisma.importedRow.deleteMany({where: {account: {userId}}});
        await prisma.transaction.deleteMany({where: {userId}});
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
    afterAll(async () => {
        await cleanUp();
        await prisma.$disconnect();
    });

    const spend = (description: string, amount: number, category: string, extra: Record<string, unknown> = {}) => SaveEntry({
        type: "expense", amount, date: new Date(Date.UTC(2026, 10, 5)), description, accountId: chase.id,
        category: {name: category, type: "expense"}, ...extra,
    });

    it("starts the built-in categories as needs and extras, and new ones as extras", async () => {
        const kinds = await prisma.category.findMany({where: {key: {in: ["groceries", "rent", "eating-out", "friends", "paycheck"]}}});
        expect(Object.fromEntries(kinds.map((c) => [c.key, c.kind]))).toEqual({
            groceries: "need", rent: "need", "eating-out": "extra", friends: "extra", paycheck: null,
        });
        const comics = await CreateCategory({name: "Comics", icon: "📚", type: "expense", group: "Life"});
        expect(comics.kind).toBe("extra");
        expect(await UpdateCategory({id: comics.id, name: "Comics", icon: "📚", group: "Life", hidden: false, kind: "keeper"})).toEqual({ok: true, data: null});
        expect((await prisma.category.findUniqueOrThrow({where: {id: comics.id}})).kind).toBe("keeper");
    });

    it("saves a mixed Target run and reports its needs part apart from its extras", async () => {
        const target = await spend("Target", 140, "Shopping", {spendKind: "mixed", needsAmount: 60});
        expect(target.ok).toBe(true);
        await spend("Trader Joe's", 45.5, "Groceries", {spendKind: "need"});
        await spend("Dinner", 38, "Eating out", {spendKind: "keeper"});
        expect(await spend("Costco", 20, "Groceries", {spendKind: "mixed", needsAmount: 20}))
            .toEqual({ok: false, error: "The needs part has to be more than 0 and less than the whole amount"});

        const saved = await prisma.transaction.findMany({where: {userId}, orderBy: {amount: "desc"}, select: {description: true, kind: true, needsAmount: true}});
        expect(saved).toEqual([
            {description: "Target", kind: "mixed", needsAmount: 60},
            {description: "Trader Joe's", kind: null, needsAmount: null},
            {description: "Dinner", kind: "keeper", needsAmount: null},
        ]);

        // Editing without saying keeps the kind, as the iPhone shortcut and older forms do
        const id = (target as { data: { id: string } }).data.id;
        expect((await SaveEntry({id, type: "expense", amount: 140, date: new Date(Date.UTC(2026, 10, 5)), description: "Target",
            accountId: chase.id, category: {name: "Shopping", type: "expense"}})).ok).toBe(true);
        expect(await prisma.transaction.findUniqueOrThrow({where: {id}})).toMatchObject({kind: "mixed", needsAmount: 60});

        const report = await getKindReport(userId, ...november);
        expect(report.totals).toEqual({need: 105.5, keeper: 38, extra: 80, unsorted: 0});
        expect(report.categories.map((c) => [c.kind, c.name, c.amount])).toEqual([
            ["extra", "Shopping", 80], ["need", "Shopping", 60], ["need", "Groceries", 45.5], ["keeper", "Eating out", 38],
        ]);
        expect(report.months).toEqual([{year: 2026, month: 10, need: 105.5, keeper: 38, extra: 80, unsorted: 0}]);
    });

    it("files a Sort card as mixed and suggests the same share next time", async () => {
        await commitImport(userId, chase, await planImport(userId, chase, [line("ACME DEPOT #12 NEWARK NJ", -100, 3), line("ACME DEPOT #12 NEWARK NJ", -50, 9)]));
        const [first, second] = await prisma.transaction.findMany({where: {userId}, orderBy: {date: "asc"}});
        expect(await SortGroup({ids: [first.id, second.id], category: "Shopping", kind: "mixed", needsAmount: 30}))
            .toEqual({ok: false, error: "Only a single purchase can be part need, part extra"});
        expect((await SortGroup({ids: [first.id], category: "Shopping", kind: "mixed", needsAmount: 70})).ok).toBe(true);

        const [card] = (await getSortQueue(userId)).cards;
        expect(card).toMatchObject({lastNeedsShare: 0.7, choices: expect.arrayContaining([expect.objectContaining({name: "Shopping", kind: "extra"})])});
        expect((await SortGroup({ids: card.ids, category: "Shopping", kind: "need"})).ok).toBe(true);
        expect(await prisma.transaction.findUniqueOrThrow({where: {id: second.id}})).toMatchObject({kind: "need", needsReview: false});
    });

    it("counts what someone paid for you as your spending and as money you owe them", async () => {
        const logged = await LogPaidForMe({
            person: {name: "Sang Dao"}, amount: 40, date: new Date(Date.UTC(2026, 10, 2)),
            category: {name: "Groceries", type: "expense"}, note: "Costco run",
        });
        expect(logged.ok).toBe(true);
        const sang = await prisma.person.findFirstOrThrow({where: {userId}});
        const entry = await prisma.transaction.findFirstOrThrow({where: {userId}, include: transactionRowInclude});
        expect(entry).toMatchObject({accountId: null, personId: sang.id, paidById: sang.id, description: "Groceries", needsReview: false});
        expect((await personBalances(userId)).get(sang.id)).toBe(-40);
        expect(toTransactionRow(entry, await currencyFormatter(userId)).paidBy).toEqual({id: sang.id, name: "Sang Dao"});

        // Your Zelle to Sang settles it, without counting the groceries twice
        await commitImport(userId, chase, await planImport(userId, chase, [
            line("Zelle payment to SANG DAO JPM99aa11", -40, 4), line("Zelle payment to SANG DAO JPM99bb22", -15, 6),
        ]));
        const [card] = (await getSortQueue(userId)).cards;
        const forty = await prisma.transaction.findFirstOrThrow({where: {userId, amount: 40, accountId: chase.id}});
        expect(card.paidBack).toEqual({ids: [forty.id], amount: 40});
        expect(await MarkPaidBack({ids: card.ids})).toMatchObject({ok: true, data: {sorted: 1}});
        expect((await personBalances(userId)).get(sang.id)).toBe(0);
        const settled = await prisma.transaction.findUniqueOrThrow({where: {id: forty.id}, include: transactionRowInclude});
        expect(splitLabel(toTransactionRow(settled, await currencyFormatter(userId)))).toBe("Paid Sang Dao back");

        const report = await getKindReport(userId, ...november);
        expect(report.totals).toEqual({need: 40, keeper: 0, extra: 0, unsorted: 15});

        // They can't be removed while they paid for you, but they can be merged
        expect(await DeletePerson(sang.id)).toMatchObject({ok: false});
        const other = await prisma.person.create({data: {userId, name: "Sang D", aliases: []}});
        expect(await MergePeople(sang.id, other.id)).toEqual({ok: true, data: null});
        expect(await prisma.transaction.count({where: {userId, paidById: other.id}})).toBe(1);
    });
});
