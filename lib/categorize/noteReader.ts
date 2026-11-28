import {askForJson, LlmError, llmEnabled} from "@/lib/categorize/llm";
import type {CategoryOption} from "@/lib/categorize/jev";

// The AI model you set up (lib/categorize/llm.ts) reads your Zelle and Venmo payments with
// people: what a note like "pho 🍜" or "uber home" says the money was for, and the payments in
// a screenshot of your Zelle or Venmo history, so their notes can be attached to what the
// bank's statement left without one. readPayments never throws: on failure the payments
// simply wait on the Sort page.

// Payments per question. Small enough for a local model's context (Ollama's is 4,096 tokens
// unless you raise it), with its thinking
const BATCH = 20;
// Answered when nothing says what the payment was for
const UNKNOWN = "unknown";

export {LlmError} from "@/lib/categorize/llm";
export const notesReaderEnabled = llmEnabled;

const weekday = new Intl.DateTimeFormat("en-US", {weekday: "short", timeZone: "UTC"});

export type PaymentToRead = {
    date: Date;
    // Positive
    amount: number;
    direction: "sent" | "received";
    person: string;
    note: string | null;
};

// A category name from the options, or null when the model couldn't tell. `sure` means the note
// says plainly what the money was for.
export type PaymentReading = { category: string | null, sure: boolean };

export type ReadContext = {
    categories: { income: CategoryOption[], expense: CategoryOption[] };
    // Name of the category for paying friends back when it doesn't matter what for
    friends: string | null;
    // Payments with people you filed yourself, to follow your habits
    examples: { person: string, direction: "sent" | "received", amount: number, note: string, category: string }[];
};

const SYSTEM = `You help someone keep track of what their Zelle and Venmo payments with friends and other people were for. Most are paybacks: a friend paid for food, a ride or tickets and they paid the friend back, or a friend paid them back.

For each payment, pick the category it belongs to from the list, using the payment's note first. A note can be short, misspelled or only emoji (🍕 or 🍜 is food out, 🚗 or 🚕 a ride, 🏠 rent). Follow the examples of how this person files their own payments when one is similar. People are numbered: the same number is the same person.

- "sure" is true only when the note says plainly what the money was for.
- With no note, or a note that doesn't say (like "thanks" or "for last night"), you may still guess from the person's other payments in the list, the examples and the amount, with "sure" false. Answer "${UNKNOWN}" when there is nothing to go on.
- Money received can go in a spending category: a friend paying back their share of dinner lowers Eating out.`;

function categoryLines(context: ReadContext) {
    const line = (c: CategoryOption) => `- ${c.name}${c.group ? ` (${c.group})` : ""}${c.name === context.friends ? ": paid a friend back, or a friend paid you back, for something unclear" : ""}`;
    return [
        "Categories for money sent:", ...context.categories.expense.map(line),
        "", "Extra categories for money received (spending categories above also fit money received back):",
        ...context.categories.income.map(line),
    ].join("\n");
}

async function readBatch(payments: PaymentToRead[], context: ReadContext): Promise<(PaymentReading | null)[]> {
    const names = [...new Set([...context.categories.expense, ...context.categories.income].map((c) => c.name))];
    const schema = {
        type: "object",
        properties: {
            payments: {
                type: "array",
                items: {
                    type: "object",
                    properties: {
                        id: {type: "integer"},
                        category: {type: "string", enum: [...names, UNKNOWN]},
                        sure: {type: "boolean"},
                    },
                    required: ["id", "category", "sure"],
                    additionalProperties: false,
                },
            },
        },
        required: ["payments"],
        additionalProperties: false,
    };

    // Names stay here: the model only needs to know which payments are with the same person
    const labels = new Map<string, string>();
    const label = (name: string) => {
        const key = name.trim().toUpperCase();
        if (!labels.has(key)) labels.set(key, `person ${labels.size + 1}`);
        return labels.get(key)!;
    };
    const list = payments.map((p, i) => ({
        id: i + 1,
        date: `${p.date.toISOString().slice(0, 10)} (${weekday.format(p.date)})`,
        direction: p.direction,
        amount: Math.round(p.amount * 100) / 100,
        person: label(p.person),
        note: p.note,
    }));
    const examples = context.examples.length > 0
        ? `How they filed similar payments before:\n${JSON.stringify(context.examples.map((e) => ({...e, person: label(e.person)})))}\n\n`
        : "";

    const answer = await askForJson({
        system: SYSTEM,
        effort: "low",
        schema,
        parts: [{type: "text", text: `${categoryLines(context)}\n\n${examples}Payments (answer once for each id):\n${JSON.stringify(list)}`}],
    });

    const answers = new Map<number, { category: unknown, sure: unknown }>();
    const raw = (answer as { payments?: unknown })?.payments;
    for (const a of Array.isArray(raw) ? raw : []) {
        if (a && typeof a === "object" && "id" in a) answers.set(Number(a.id), a as { category: unknown, sure: unknown });
    }
    return payments.map((payment, i) => {
        const a = answers.get(i + 1);
        const category = typeof a?.category === "string" ? a.category : null;
        if (!category || category === UNKNOWN) return {category: null, sure: false};
        const fits = payment.direction === "sent"
            ? context.categories.expense.some((c) => c.name === category)
            : names.includes(category);
        if (!fits) return {category: null, sure: false};
        // Only a note can make it sure
        return {category, sure: a?.sure === true && Boolean(payment.note?.trim())};
    });
}

// One reading per payment, null where no model is set up or the request failed
export async function readPayments(payments: PaymentToRead[], context: ReadContext): Promise<(PaymentReading | null)[]> {
    const results: (PaymentReading | null)[] = payments.map(() => null);
    if (!llmEnabled() || payments.length === 0) return results;
    for (let start = 0; start < payments.length; start += BATCH) {
        try {
            const answers = await readBatch(payments.slice(start, start + BATCH), context);
            answers.forEach((answer, i) => results[start + i] = answer);
        } catch (error) {
            if (!(error instanceof LlmError)) throw error;
            console.warn("Couldn't read payment notes:", error.message);
            // Every other batch would fail the same way
            if (error.fatal) break;
        }
    }
    return results;
}

// A payment as a screenshot of Zelle or Venmo history shows it
export type ScreenshotPayment = {
    name: string;
    // Positive
    amount: number;
    // YYYY-MM-DD, null when the screenshot doesn't show it
    date: string | null;
    direction: "sent" | "received" | null;
    note: string | null;
};

const SCREENSHOT_SCHEMA = {
    type: "object",
    properties: {
        payments: {
            type: "array",
            items: {
                type: "object",
                properties: {
                    name: {type: "string"},
                    amount: {type: "number"},
                    date: {anyOf: [{type: "string"}, {type: "null"}]},
                    direction: {anyOf: [{type: "string", enum: ["sent", "received"]}, {type: "null"}]},
                    note: {anyOf: [{type: "string"}, {type: "null"}]},
                },
                required: ["name", "amount", "date", "direction", "note"],
                additionalProperties: false,
            },
        },
    },
    required: ["payments"],
    additionalProperties: false,
};

export type ScreenshotImage = { mediaType: "image/jpeg" | "image/png" | "image/webp", data: string };

// The payments in one screenshot. Throws LlmError with a message to show.
export async function readPaymentScreenshot(image: ScreenshotImage, today: Date): Promise<ScreenshotPayment[]> {
    if (!llmEnabled()) throw new LlmError("Set up an AI model in the server's .env to read screenshots. See the README.");
    const day = today.toISOString().slice(0, 10);
    const answer = await askForJson({
        effort: "medium",
        schema: SCREENSHOT_SCHEMA,
        parts: [
            {type: "image", mediaType: image.mediaType, data: image.data},
            {
                type: "text",
                text: `This is a screenshot of payment history or a payment's details in a banking or payment app (Zelle, Venmo, Cash App or a bank's app). List every payment you can see:
- name: the other person's name exactly as shown
- amount: a positive number
- date: YYYY-MM-DD. Today is ${day}; when the year isn't shown, use the most recent such date that isn't after today. "Today" and "Yesterday" count. null if no date is shown.
- direction: "sent" when money went to them, "received" when it came from them, null if you can't tell
- note: the memo or note exactly as written, emoji included; null if there is none. Not the status ("Completed", "Sent").
Leave out anything that isn't a payment between people, and payments that were declined or canceled. An empty list is fine.`,
            },
        ],
    });

    const raw = (answer as { payments?: unknown })?.payments;
    if (!Array.isArray(raw)) throw new LlmError("The AI model couldn't read that image. Try a sharper screenshot.");
    const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;
    return raw.flatMap((p): ScreenshotPayment[] => {
        if (!p || typeof p !== "object") return [];
        const name = text(p.name);
        const amount = Math.abs(typeof p.amount === "number" ? p.amount : Number(String(p.amount ?? "").replace(/[^0-9.]/g, "")));
        if (!name || !Number.isFinite(amount) || amount <= 0) return [];
        const date = text(p.date);
        return [{
            name,
            amount: Math.round(amount * 100) / 100,
            date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
            direction: p.direction === "sent" || p.direction === "received" ? p.direction : null,
            note: text(p.note)?.slice(0, 500) ?? null,
        }];
    });
}
