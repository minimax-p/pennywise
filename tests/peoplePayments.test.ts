import {afterAll, afterEach, beforeEach, describe, expect, it, vi} from "vitest";

// Zelle and Venmo payments with people on the Sort page: one pick per payment, paying back no
// more than someone owes, an AI model reading notes, and notes from screenshots. The database
// parts run against TEST_DATABASE_URL, with fake OpenAI-compatible and Claude servers.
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
import {matchNotes, namesMatch, NoteCandidate} from "@/lib/import/paymentNotes";
import {getSortQueue} from "@/lib/sortQueue";
import {personBalances} from "@/lib/people";
import {StatementRow} from "@/lib/import/parse";
import {commitImport, planImport} from "@/lib/import/plan";
import {MarkPaidBack, ReadPeopleNotes, ReturnToSort, SaveNote, SortGroup, SortRows, UndoSort} from "@/app/(dashboard)/_actions/review";
import {AddNotesFromScreenshot} from "@/app/(dashboard)/_actions/paymentNotes";
import {SaveEntry} from "@/app/(dashboard)/_actions/transactions";
import {extractJson} from "@/lib/categorize/llm";
import {byNote, startFakeClaude} from "./fakeClaude";
import {startFakeOpenAI} from "./fakeOpenAI";

const day = (d: number) => new Date(Date.UTC(2026, 9, d));

describe("matching notes from screenshots", () => {
    const candidate = (id: string, d: number, amount: number, type: string, names: string[], note: string | null = null): NoteCandidate =>
        ({id, date: day(d), amount, type, note, names});
    const shown = (name: string, amount: number, date: string | null, note: string | null, direction: "sent" | "received" | null = "sent") =>
        ({name, amount, date, direction, note});

    it("matches names the way apps and banks write them", () => {
        expect(namesMatch("Sang", ["Sang Dao", "SANG DAO"])).toBe(true);
        expect(namesMatch("sang d.", ["SANG DAO"])).toBe(true);
        expect(namesMatch("Mai", ["Sang Dao"])).toBe(false);
        expect(namesMatch("D.", ["Dana Park"])).toBe(false);
    });

    it("puts each note on the payment with the same amount, direction and person", () => {
        const result = matchNotes([
            shown("Sang", 23.5, "2026-10-11", "pho 🍜"),
            shown("Sang", 12, "2026-10-12", null),
            shown("Mai", 8, "2026-10-12", "uber", "received"),
        ], [
            candidate("pho", 12, 23.5, "expense", ["Sang Dao", "SANG DAO"]),
            candidate("other", 12, 23.5, "expense", ["Mai Tran"]),
            candidate("mai-out", 12, 8, "expense", ["Mai Tran"]),
            candidate("mai-in", 13, 8, "income", ["Mai Tran"]),
        ]);
        expect(result.matches).toEqual([{id: "pho", note: "pho 🍜"}, {id: "mai-in", note: "uber"}]);
        expect(result.unmatched).toEqual([]);
    });

    it("leaves a payment alone when it could be one of two, or already has a note", () => {
        const result = matchNotes([
            shown("Sang", 10, "2026-10-10", "boba"),
            shown("Sang", 15, "2026-10-10", "movie"),
        ], [
            candidate("a", 9, 10, "expense", ["Sang Dao"]),
            candidate("b", 11, 10, "expense", ["Sang Dao"]),
            candidate("c", 10, 15, "expense", ["Sang Dao"], "my own note"),
        ]);
        expect(result.matches).toEqual([]);
        expect(result.unmatched.map((p) => p.note)).toEqual(["boba"]);
        expect(result.alreadyThere).toBe(1);
    });

    it("takes a nickname only when a single payment fits the amount and day", () => {
        const bestie = [shown("Bestie 💕", 42.1, "2026-10-05", "concert")];
        expect(matchNotes(bestie, [candidate("x", 6, 42.1, "expense", ["Linh Vo"])]).matches).toEqual([{id: "x", note: "concert"}]);
        expect(matchNotes(bestie, [candidate("x", 9, 42.1, "expense", ["Linh Vo"])]).matches).toEqual([]);
        expect(matchNotes(bestie, [
            candidate("x", 5, 42.1, "expense", ["Linh Vo"]), candidate("y", 6, 42.1, "expense", ["Kim Ho"]),
        ]).matches).toEqual([]);
        // Without a date, only by name
        expect(matchNotes([shown("Linh", 42.1, null, "concert")], [candidate("x", 6, 42.1, "expense", ["Linh Vo"])]).matches).toHaveLength(1);
    });
});

describe("reading a model's answer", () => {
    it("finds the JSON however the model wrapped it", () => {
        expect(extractJson('{"a":1}')).toEqual({a: 1});
        expect(extractJson('<think>hmm {not json}</think>\n{"a":1}')).toEqual({a: 1});
        expect(extractJson('Sure!\n```json\n{"a":1}\n```')).toEqual({a: 1});
        expect(extractJson('The answer is {"a":1}.')).toEqual({a: 1});
        expect(extractJson("no json here")).toBeUndefined();
    });
});

const line = (description: string, amount: number, d: number, memo: string | null = null): StatementRow =>
    ({date: day(d), amount, description, externalId: null, bankCategory: null, skipReason: null, memo});

describe.skipIf(!testDatabaseUrl)("payments with people", () => {
    let chase: Account;
    // Fake servers to stop after each test
    let stops: (() => Promise<unknown>)[] = [];

    async function cleanUp() {
        await prisma.importedRow.deleteMany({where: {account: {userId}}});
        await prisma.transaction.deleteMany({where: {userId}});
        await prisma.rule.deleteMany({where: {userId}});
        await prisma.person.deleteMany({where: {userId}});
        await prisma.account.deleteMany({where: {userId}});
        await prisma.userSettings.deleteMany({where: {userId}});
    }

    beforeEach(async () => {
        await cleanUp();
        await prisma.userSettings.create({data: {userId, currency: "USD", selfNames: "Test User"}});
        chase = await prisma.account.create({data: {userId, name: "Chase checking", type: "checking", institution: "Chase"}});
    });
    afterEach(async () => {
        for (const stop of stops.reverse()) await stop().catch(() => undefined);
        stops = [];
    });
    afterAll(async () => {
        await cleanUp();
        await prisma.$disconnect();
    });

    const importLines = async (rows: StatementRow[]) => commitImport(userId, chase, await planImport(userId, chase, rows));
    const byAmount = (amount: number) => prisma.transaction.findFirstOrThrow({where: {userId, amount}, include: {category: true}});

    it("suggests last time's category for a person instead of filing every payment like it", async () => {
        await importLines([line("Zelle payment to SANG DAO JPM99aa11", -23.5, 1), line("ACME DEPOT #12", -30, 1)]);
        for (const card of (await getSortQueue(userId)).cards) {
            expect((await SortGroup({ids: card.ids, category: card.person ? "Eating out" : "Groceries"})).ok).toBe(true);
        }

        await importLines([line("Zelle payment to SANG DAO JPM99bb22", -40, 5), line("ACME DEPOT #12", -18, 5)]);
        // The merchant is filed like last time; the payment to Sang waits, with last time's pick
        expect(await byAmount(18)).toMatchObject({needsReview: false, categorizedBy: "history", category: {name: "Groceries"}});
        expect(await byAmount(40)).toMatchObject({needsReview: true, categorizedBy: "history", category: {name: "Eating out"}});
        const [card] = (await getSortQueue(userId)).cards;
        expect(card).toMatchObject({person: {name: "Sang Dao"}, picks: [{name: "Eating out", by: "history"}], suggestedIds: card.ids});
    });

    it("files a person's card payment by payment, and the ones without a pick as Friends", async () => {
        await importLines([
            line("Zelle payment to SANG DAO JPM99aa11", -23.5, 3),
            line("Zelle payment to SANG DAO JPM99bb22", -12, 2),
            line("Zelle payment to SANG DAO JPM99cc33", -60, 1),
        ]);
        const [card] = (await getSortQueue(userId)).cards;
        expect(card.rows.map((r) => r.amount)).toEqual([23.5, 12, 60]);
        expect(card.picks).toEqual([null, null, null]);
        const [pho, unknown, concert] = card.ids;

        // A rule only fits when every payment went the same way
        const sorted = await SortRows({
            rows: [{id: pho, category: "Eating out", categoryType: "expense"}, {id: unknown, category: null}, {id: concert, category: "Fun"}],
            always: true,
        });
        if (!sorted.ok) throw new Error(sorted.error);
        expect(sorted.data).toMatchObject({sorted: 3, rule: null});
        expect([await byAmount(23.5), await byAmount(12), await byAmount(60)].map((t) => [t.category.name, t.needsReview, t.categorizedBy]))
            .toEqual([["Eating out", false, "you"], ["Friends", false, "you"], ["Fun", false, "you"]]);
        expect((await getSortQueue(userId)).cards).toHaveLength(0);

        expect(await UndoSort(sorted.data.undo)).toEqual({ok: true, data: null});
        expect(await prisma.transaction.count({where: {userId, needsReview: true}})).toBe(3);

        const rent = await SortRows({rows: card.ids.map((id) => ({id, category: "Rent"})), always: true});
        expect(rent).toMatchObject({ok: true, data: {rule: "Sang Dao"}});
        expect(await prisma.rule.findFirst({where: {userId}})).toMatchObject({kind: "person", direction: "expense"});
    });

    it("settles only what someone owes and leaves the rest to sort", async () => {
        const dinner = await SaveEntry({
            type: "expense", amount: 60, date: day(1), description: "Dinner", accountId: chase.id, category: null,
            lines: [{amount: 30, category: {name: "Eating out", type: "expense"}}, {amount: 30, person: {name: "Alex Nguyen"}}],
        });
        expect(dinner.ok).toBe(true);
        await importLines([line("Zelle payment from ALEX NGUYEN BACw7h2k", 50, 3), line("Zelle payment from ALEX NGUYEN BACx8j3m", 30, 4)]);
        const thirty = await byAmount(30);

        const [card] = (await getSortQueue(userId)).cards;
        expect(card.paidBack).toEqual({ids: [thirty.id], amount: 30});

        // Asked to settle both, it settles the 30 they owed
        const settled = await MarkPaidBack({ids: card.ids});
        expect(settled).toMatchObject({ok: true, data: {sorted: 1}});
        const alex = await prisma.person.findFirstOrThrow({where: {userId}});
        expect((await personBalances(userId)).get(alex.id)).toBe(0);
        const [left] = (await getSortQueue(userId)).cards;
        expect(left).toMatchObject({ids: [(await byAmount(50)).id], paidBack: null});
        expect(await MarkPaidBack({ids: left.ids})).toEqual({ok: false, error: "That's more than they owe you. Use Split or edit to settle part of it."});
    });

    it("keeps a refund's spending category as the suggestion", async () => {
        await importLines([line("Zelle payment from ALEX NGUYEN BACw7h2k", 20, 3)]);
        const [card] = (await getSortQueue(userId)).cards;
        expect((await SortRows({rows: [{id: card.ids[0], category: "Eating out", categoryType: "expense"}]})).ok).toBe(true);
        expect(await ReturnToSort(card.ids[0])).toEqual({ok: true, data: null});

        const [back] = (await getSortQueue(userId)).cards;
        expect(back.suggested).toBe("Eating out");
        expect(back.choices[0]).toMatchObject({name: "Eating out", type: "expense"});
        expect(back.picks).toMatchObject([{name: "Eating out", type: "expense"}]);
    });

    it("reads notes with an OpenAI-compatible model, without sending people's names", async () => {
        const fake = await startFakeOpenAI(byNote({pho: "Eating out", uber: "Rides & transit"}));
        stops.push(fake.stop);
        await importLines([
            line("Zelle payment to SANG DAO JPM99aa11", -23.5, 3, "pho 🍜"),
            line("Zelle payment to SANG DAO JPM99bb22", -15, 2, "for last night"),
            line("Zelle payment to MAI TRAN JPM99cc33", -8, 1, "uber home"),
            line("Zelle payment to MAI TRAN JPM99dd44", -9, 1),
        ]);
        // One question for every payment with a note; none for the one without
        expect(fake.requests).toHaveLength(1);
        const [request] = fake.requests;
        expect(request.body).toMatchObject({model: "small-text-model", response_format: {type: "json_schema"}});
        expect(request.authorization).toBe("Bearer compatible-key");
        expect(request.text).toContain("pho 🍜");
        expect(request.text).toContain("person 2");
        expect(request.text).not.toMatch(/sang|mai tran/i);

        expect(await byAmount(23.5)).toMatchObject({needsReview: false, categorizedBy: "llm", category: {name: "Eating out"}});
        expect(await byAmount(8)).toMatchObject({needsReview: false, categorizedBy: "llm", category: {name: "Rides & transit"}});
        expect(await byAmount(15)).toMatchObject({needsReview: true, category: {name: "Unsorted"}});

        // A note typed on the Sort page gets the model's pick, left for you to keep
        const fifteen = await byAmount(15);
        expect(await SaveNote({id: fifteen.id, note: "pho again"})).toEqual({ok: true, data: null});
        expect(await byAmount(15)).toMatchObject({note: "pho again", needsReview: true, categorizedBy: "llm", category: {name: "Eating out"}});

        expect(await ReadPeopleNotes()).toMatchObject({ok: true, data: {sorted: 1}});
        expect(await byAmount(15)).toMatchObject({needsReview: false});
        expect(await byAmount(9)).toMatchObject({needsReview: true, category: {name: "Unsorted"}});
    });

    it("falls back to JSON mode, and finds the JSON in a reasoning model's answer", async () => {
        const fake = await startFakeOpenAI(byNote({pho: "Eating out"}), {
            noJsonSchema: true,
            wrap: (json) => `<think>The note says pho, so food.</think>\nHere you go:\n\`\`\`json\n${json}\n\`\`\``,
        });
        stops.push(fake.stop);
        await importLines([line("Zelle payment to SANG DAO JPM99aa11", -23.5, 3, "pho")]);
        expect(fake.requests.map((r) => r.body.response_format.type)).toEqual(["json_schema", "json_object"]);
        expect(fake.requests[1].body.messages[0].content).toContain("JSON schema");
        expect(await byAmount(23.5)).toMatchObject({needsReview: false, category: {name: "Eating out"}});
    });

    it("puts notes from a screenshot on the payments they belong to", async () => {
        await importLines([line("Zelle payment to SANG DAO JPM99aa11", -23.5, 10), line("Zelle payment to SANG DAO JPM99bb22", -12, 12)]);
        const fake = await startFakeOpenAI((request) => request.hasImage
            ? {
                payments: [
                    {name: "Sang", amount: 23.5, date: "2026-10-10", direction: "sent", note: "pho 🍜"},
                    {name: "Sang", amount: 99, date: "2026-10-11", direction: "sent", note: "concert"},
                    {name: "Sang", amount: 12, date: "2026-10-12", direction: "sent", note: null},
                ],
            }
            : byNote({pho: "Eating out"})(request));
        stops.push(fake.stop);
        const image = {mediaType: "image/jpeg" as const, data: "A".repeat(200)};

        const result = await AddNotesFromScreenshot(image);
        expect(result).toMatchObject({ok: true, data: {found: 3, withNotes: 2, added: 1, alreadyThere: 0, sorted: 1, suggested: 0}});
        if (result.ok) expect(result.data.unmatched.map((p) => p.note)).toEqual(["concert"]);
        // The image goes to the vision model, the reading to the text one
        expect(fake.requests.map((r) => r.body.model)).toEqual(["vision-model", "small-text-model"]);
        expect(fake.requests[0].body.messages[0].content[0]).toEqual({type: "image_url", image_url: {url: `data:image/jpeg;base64,${image.data}`}});
        expect(await byAmount(23.5)).toMatchObject({note: "pho 🍜", needsReview: false, categorizedBy: "llm", category: {name: "Eating out"}});
        expect(await byAmount(12)).toMatchObject({note: null, needsReview: true});

        // The same screenshot again changes nothing
        expect(await AddNotesFromScreenshot(image)).toMatchObject({ok: true, data: {added: 0, alreadyThere: 1}});
    });

    it("says what's wrong when the model can't read images or the key is rejected", async () => {
        const textOnly = await startFakeOpenAI(() => ({payments: []}), {noImages: true});
        stops.push(textOnly.stop);
        expect(await AddNotesFromScreenshot({mediaType: "image/png", data: "A".repeat(200)}))
            .toEqual({ok: false, error: "“vision-model” can't read images. Set LLM_VISION_MODEL to a model that can."});
        await textOnly.stop();

        const rejecting = await startFakeOpenAI(() => ({payments: []}), {status: 401});
        stops.push(rejecting.stop);
        expect(await AddNotesFromScreenshot({mediaType: "image/png", data: "A".repeat(200)}))
            .toEqual({ok: false, error: "The AI service rejected LLM_API_KEY. Check the key in the server's .env."});
        // Imports still work, the payment just waits on Sort
        await importLines([line("Zelle payment to SANG DAO JPM99aa11", -23.5, 10, "pho")]);
        expect(await byAmount(23.5)).toMatchObject({needsReview: true, category: {name: "Unsorted"}});
    });

    it("reads notes with Claude too, unless an OpenAI-compatible model is set up", async () => {
        const claude = await startFakeClaude(byNote({pho: "Eating out"}));
        stops.push(claude.stop);
        await importLines([line("Zelle payment to SANG DAO JPM99aa11", -23.5, 3, "pho 🍜")]);
        expect(claude.requests[0].body).toMatchObject({model: "claude-haiku-5-5", output_config: {effort: "low"}});
        expect(await byAmount(23.5)).toMatchObject({needsReview: false, categorizedBy: "llm", category: {name: "Eating out"}});

        const compatible = await startFakeOpenAI(byNote({pho: "Eating out"}));
        stops.push(compatible.stop);
        await importLines([line("Zelle payment to SANG DAO JPM99bb22", -12, 4, "more pho")]);
        expect(claude.requests).toHaveLength(1);
        expect(compatible.requests).toHaveLength(1);
    });
});
