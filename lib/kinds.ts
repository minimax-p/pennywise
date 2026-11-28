import {CENT, roundMoney} from "@/lib/ledger";
import {classify} from "@/lib/classify";

// Needs and wants. Every spending category is one of three kinds:
// - need: what has to happen (rent, groceries, getting to work), at its plainest
// - keeper: a want you keep on purpose, so life stays livable
// - extra: a want you'd cut first
// A transaction counts as its category's kind unless you said otherwise for it, or it's
// mixed: part of it a need, the rest an extra (a Target run that was half groceries).
// Shared by reports on the server and the forms in the browser, so both always agree.

export const SPEND_KINDS = ["need", "keeper", "extra"] as const;
export type SpendKind = typeof SPEND_KINDS[number];
// What a transaction can say instead of its category's kind
export type KindChoice = SpendKind | "mixed";

// Class names written out in full, so Tailwind sees them
export const KIND_INFO: Record<SpendKind | "unsorted", { label: string, plural: string, hint: string, dot: string, fill: string, soft: string, ink: string }> = {
    need: {label: "Need", plural: "Needs", hint: "Has to happen", dot: "bg-move", fill: "fill-move", soft: "bg-move-soft", ink: "text-move-ink"},
    keeper: {label: "Keeper", plural: "Keepers", hint: "A want you keep on purpose", dot: "bg-primary", fill: "fill-primary", soft: "bg-primary-soft", ink: "text-primary"},
    extra: {label: "Extra", plural: "Extras", hint: "A want you'd cut first", dot: "bg-spend", fill: "fill-spend", soft: "bg-spend-soft", ink: "text-spend-ink"},
    unsorted: {label: "Not sorted", plural: "Not sorted yet", hint: "Waiting on the Sort page", dot: "bg-muted-foreground/40", fill: "fill-muted-foreground/40", soft: "bg-secondary", ink: "text-muted-foreground"},
};

export function isSpendKind(value: unknown): value is SpendKind {
    return typeof value === "string" && (SPEND_KINDS as readonly string[]).includes(value);
}

type KindCategory = { type: string, kind: string | null, name: string };

// A category's kind; your own spending categories without one count as extras
export function categoryKind(category: KindCategory): SpendKind | "unsorted" | null {
    if (category.type !== "expense") return null;
    if (category.name === "Unsorted" && !category.kind) return "unsorted";
    return isSpendKind(category.kind) ? category.kind : "extra";
}

export type KindTotals = Record<SpendKind | "unsorted", number>;

export const emptyKinds = (): KindTotals => ({need: 0, keeper: 0, extra: 0, unsorted: 0});

type KindRow<C extends KindCategory> = {
    type: string,
    amount: number,
    category: C,
    kind?: string | null,
    needsAmount?: number | null,
    lines?: { amount: number, category: C | null }[],
};

export type KindPart<C> = { category: C, kind: SpendKind | "unsorted", amount: number };

// How a transaction's spending splits into kinds, by category. Money back in a spending
// category (a refund, a friend's share of dinner) is negative and lowers the kind it came
// back to. Other people's shares of a split aren't your spending, so they count nowhere.
export function kindParts<C extends KindCategory>(row: KindRow<C>): KindPart<C>[] {
    const own = categoryKind(row.category);
    // Mixed: the needs part of a purchase, the rest extras
    if (row.kind === "mixed" && !row.lines?.length && row.type === "expense" && own && own !== "unsorted") {
        const needs = roundMoney(Math.min(Math.max(row.needsAmount ?? 0, 0), row.amount));
        return [
            {category: row.category, kind: "need" as const, amount: needs},
            {category: row.category, kind: "extra" as const, amount: roundMoney(row.amount - needs)},
        ].filter((p) => p.amount !== 0);
    }
    const override = isSpendKind(row.kind) ? row.kind : null;
    const parts = row.lines && row.lines.length > 0
        ? row.lines.flatMap((l) => l.category ? [{amount: l.amount, category: l.category}] : [])
        : [{amount: row.amount, category: row.category}];
    return parts.flatMap((part) => {
        const kind = categoryKind(part.category);
        const spent = classify(row.type, part.category.type, part.amount).spending;
        if (kind === null || spent === 0) return [];
        // Something waiting on Sort counts as not sorted, whatever was said about it
        return [{category: part.category, kind: kind === "unsorted" ? "unsorted" as const : override ?? kind, amount: spent}];
    });
}

export function kindAmounts(row: KindRow<KindCategory>): KindTotals {
    const totals = emptyKinds();
    for (const part of kindParts(row)) totals[part.kind] += part.amount;
    return {need: roundMoney(totals.need), keeper: roundMoney(totals.keeper), extra: roundMoney(totals.extra), unsorted: roundMoney(totals.unsorted)};
}

// What to store for a choice made in a form: nothing when it's the category's own kind, so
// changing the category's kind later still applies. Throws a message for a mixed amount that
// doesn't fit.
export function kindFields(choice: KindChoice | null | undefined, category: KindCategory, amount: number, needsAmount?: number | null, split = false) {
    if (choice === undefined) return {};
    if (!choice) return {kind: null, needsAmount: null};
    if (choice === "mixed") {
        if (split) throw new KindError("A split already has its parts; give each part a category instead");
        const needs = roundMoney(needsAmount ?? 0);
        if (!(needs > 0) || needs > amount - CENT) throw new KindError("The needs part has to be more than 0 and less than the whole amount");
        return {kind: "mixed", needsAmount: needs};
    }
    if (category.type === "expense" && categoryKind(category) === choice) return {kind: null, needsAmount: null};
    return {kind: choice, needsAmount: null};
}

export class KindError extends Error {}
