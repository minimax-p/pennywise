import {describe, expect, it} from "vitest";
import {readFileSync} from "node:fs";
import {CATEGORIES} from "@/prisma/categories.mjs";
import {readPayments, readPaymentScreenshot} from "@/lib/categorize/noteReader";

// Checks that the AI model you set up can read notes and screenshots, with made-up payments
// only. Off unless you ask for it, since it calls the model:
//   LLM_LIVE_TEST=1 LLM_BASE_URL=http://127.0.0.1:11434/v1 LLM_MODEL=gemma4:12b npx vitest run tests/llmLive.test.ts
// (or LLM_API_KEY for a hosted service, or ANTHROPIC_API_KEY for Claude)

const live = Boolean(process.env.LLM_LIVE_TEST);
const day = (d: number) => new Date(Date.UTC(2026, 10, d));
const options = (type: string) => CATEGORIES
    .filter((c) => c.type === type && !c.key.startsWith("unsorted"))
    .map((c) => ({name: c.name, group: c.group}));

describe.skipIf(!live)("the AI model you set up", () => {
    it("reads what payment notes say", async () => {
        const payments = [
            {note: "pho 🍜", direction: "sent" as const, amount: 23.5},
            {note: "uber home", direction: "sent" as const, amount: 14},
            {note: "rent nov", direction: "sent" as const, amount: 950},
            {note: "concert tix", direction: "sent" as const, amount: 85},
            {note: "for last night", direction: "sent" as const, amount: 31.2},
            {note: null, direction: "sent" as const, amount: 12},
            {note: "my half of dinner", direction: "received" as const, amount: 30},
        ].map((p, i) => ({...p, date: day(3 + i), person: i % 2 ? "Sang Dao" : "Jordan Lee"}));
        const started = Date.now();
        const readings = await readPayments(payments, {
            categories: {income: options("income"), expense: options("expense")},
            friends: "Friends",
            examples: [],
        });
        console.log(`Read ${payments.length} payments in ${((Date.now() - started) / 1000).toFixed(1)}s`);
        console.table(payments.map((p, i) => ({note: p.note, ...readings[i]})));

        expect(readings.every(Boolean)).toBe(true);
        expect(readings[0]).toEqual({category: "Eating out", sure: true});
        expect(readings[1]).toEqual({category: "Rides & transit", sure: true});
        expect(readings[2]).toMatchObject({category: "Rent"});
        expect(readings[3]).toMatchObject({category: "Fun"});
        // No note can't be sure
        expect(readings[5]?.sure).toBe(false);
        expect(readings[6]).toMatchObject({category: "Eating out"});
    }, 300_000);

    it("reads the payments in a screenshot", async () => {
        const started = Date.now();
        const found = await readPaymentScreenshot(
            {mediaType: "image/png", data: readFileSync("tests/fixtures/zelle-activity.png").toString("base64")},
            new Date("2026-11-28T12:00:00Z"),
        );
        console.log(`Read the screenshot in ${((Date.now() - started) / 1000).toFixed(1)}s`);
        console.table(found);

        const byAmount = (amount: number) => found.find((p) => p.amount === amount);
        expect(found).toHaveLength(5);
        expect(byAmount(18.75)).toMatchObject({date: "2026-11-08", direction: "sent"});
        expect(byAmount(18.75)?.note).toMatch(/boba/i);
        expect(byAmount(42)?.note).toMatch(/concert/i);
        expect(byAmount(9.5)).toMatchObject({name: expect.stringMatching(/jordan/i), date: "2026-11-20"});
        expect(byAmount(50)).toMatchObject({direction: "received", note: null});
        expect(byAmount(12)?.note).toMatch(/uber/i);
    }, 300_000);
});
