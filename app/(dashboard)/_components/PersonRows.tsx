'use client';

import React, {useCallback, useMemo, useState} from 'react';
import {useQueryClient} from "@tanstack/react-query";
import {toast} from "sonner";
import {ChevronDown, Loader2, MessageCircle, Plus, Sparkles} from "lucide-react";
import CategoryPicker, {useAllCategories} from "@/app/(dashboard)/_components/CategoryPicker";
import {SaveNote} from "@/app/(dashboard)/_actions/review";
import type {SortCard, SortQueue} from "@/lib/sortQueue";
import type {TransactionRow} from "@/lib/transactionRows";
import {dayFormatter} from "@/lib/money";
import {cn} from "@/lib/utils";

// A person's Sort card lists each payment with its own category, since what you paid a friend
// for is different every time. Each starts with its suggestion (the AI model's reading of the note,
// or what you picked for them last time); tap one to change it, or add the note you wrote.

// Payments shown before "Show all"
const SHOWN = 6;

export type RowPick =
    | { kind: "category", name: string, type: string, icon: string, by?: string | null }
    | { kind: "paidBack" }
    // Paid back for something, it doesn't matter what
    | { kind: "friends" };

// Your changes to the suggestions, by transaction id
export function usePicks() {
    const [overrides, setOverrides] = useState<Record<string, RowPick>>({});
    const of = useCallback((card: SortCard, index: number): RowPick | null => {
        const own = overrides[card.rows[index].id];
        if (own) return own;
        const suggestion = card.picks?.[index];
        return suggestion ? {kind: "category", name: suggestion.name, type: suggestion.type, icon: suggestion.icon, by: suggestion.by} : null;
    }, [overrides]);
    const set = useCallback((id: string, pick: RowPick) => setOverrides((o) => ({...o, [id]: pick})), []);
    // True when every payment is going to the same category, so a rule fits
    const uniform = useCallback((card: SortCard) => {
        const all = card.rows.map((_, i) => of(card, i));
        const first = all[0];
        return first?.kind === "category" && all.every((p) => p?.kind === "category" && p.name === first.name && p.type === first.type);
    }, [of]);
    return useMemo(() => ({of, set, uniform}), [of, set, uniform]);
}

// What SortRows files: a payment without a pick goes to Friends
export function rowsToFile(card: SortCard, pickOf: (index: number) => RowPick | null) {
    return card.rows.map((row, i) => {
        const pick = pickOf(i);
        if (pick?.kind === "paidBack") return {id: row.id, category: null, paidBack: true};
        if (pick?.kind === "category") return {id: row.id, category: pick.name, categoryType: pick.type as "income" | "expense"};
        return {id: row.id, category: null};
    });
}

type Props = {
    card: SortCard, busy: boolean, picks: ReturnType<typeof usePicks>, friends: SortQueue["friends"],
    onEdit: (row: TransactionRow) => void,
};

export function PersonRows({card, busy, picks, friends, onEdit}: Props) {
    const [all, setAll] = useState(false);
    const shown = all ? card.rows : card.rows.slice(0, SHOWN);
    const unpicked = card.rows.filter((_, i) => !picks.of(card, i)).length;
    const owes = card.person?.owes ?? 0;

    return (
        <div className="flex flex-col gap-1.5">
            <div className="flex flex-col divide-y-2 divide-border rounded-2xl border-2">
                {shown.map((row, i) => (
                    <Payment key={row.id} row={row} kind={card.type} busy={busy} pick={picks.of(card, i)} friends={friends}
                             canPayBack={card.type === "income" ? owes > 0 : owes < 0}
                             onPick={(pick) => picks.set(row.id, pick)} onEdit={() => onEdit(row)}/>
                ))}
            </div>
            {card.rows.length > shown.length && (
                <button type="button" className="self-center text-xs font-bold text-primary" onClick={() => setAll(true)}>
                    Show all {card.rows.length}
                </button>
            )}
            {unpicked > 0 && (
                <p className="text-center text-xs font-semibold text-muted-foreground">
                    {friends
                        ? `Keep files ${unpicked === card.rows.length ? (unpicked === 1 ? "it" : "them") : `the ${unpicked} without a category`} as ${friends.icon} ${friends.name}`
                        : `${unpicked} still need a category`}
                </p>
            )}
        </div>
    );
}

function Payment({row, kind, busy, pick, friends, canPayBack, onPick, onEdit}: {
    row: TransactionRow, kind: "income" | "expense", busy: boolean, pick: RowPick | null, friends: SortQueue["friends"],
    canPayBack: boolean, onPick: (pick: RowPick) => void, onEdit: () => void,
}) {
    const queryClient = useQueryClient();
    const categories = useAllCategories();
    const [writing, setWriting] = useState(false);
    const [note, setNote] = useState(row.note ?? "");
    const [saving, setSaving] = useState(false);

    const save = async () => {
        setWriting(false);
        if (note.trim() === (row.note ?? "")) return;
        setSaving(true);
        try {
            const response = await SaveNote({id: row.id, note});
            if (!response.ok) toast.error(response.error);
            await queryClient.invalidateQueries({queryKey: ['review']});
        } catch {
            toast.error("Could not save the note");
        } finally {
            setSaving(false);
        }
    };

    const chip = pick?.kind === "paidBack" ? {icon: "↩️", name: "Paid back"}
        : pick?.kind === "friends" ? {icon: friends?.icon ?? "🤝", name: friends?.name ?? "Friends"}
            : pick ? {icon: pick.icon, name: pick.name} : null;

    return (
        <div className="flex items-center gap-2 px-3 py-2">
            <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left">
                <button type="button" onClick={onEdit} className="flex items-baseline gap-1.5 text-sm" title="Split or edit">
                    <span className="font-bold money">{row.formattedAmount}</span>
                    <span className="text-xs font-semibold text-muted-foreground">{dayFormatter.format(new Date(row.date))}</span>
                </button>
                {writing ? (
                    <input autoFocus value={note} maxLength={500} disabled={busy}
                           placeholder="What was it for?"
                           className="w-full rounded-lg border-2 bg-background px-2 py-1 text-xs font-semibold outline-none focus:border-primary"
                           onChange={(e) => setNote(e.target.value)}
                           onBlur={save}
                           onKeyDown={(e) => {
                               if (e.key === "Enter") e.currentTarget.blur();
                               if (e.key === "Escape") {
                                   setNote(row.note ?? "");
                                   setWriting(false);
                               }
                           }}/>
                ) : row.note ? (
                    <button type="button" onClick={() => setWriting(true)}
                            className="flex max-w-full items-center gap-1 rounded-xl rounded-bl-sm bg-secondary px-2 py-0.5 text-xs font-semibold">
                        <MessageCircle className="h-3 w-3 shrink-0 text-muted-foreground"/>
                        <span className="truncate">{row.note}</span>
                    </button>
                ) : (
                    <button type="button" onClick={() => setWriting(true)}
                            className="flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground">
                        {saving ? <Loader2 className="h-3 w-3 animate-spin"/> : <Plus className="h-3 w-3"/>}No note
                    </button>
                )}
            </div>
            {canPayBack && (
                <button type="button" disabled={busy} title={kind === "income" ? "Paid me back" : "Paid them back"} onClick={() => onPick({kind: "paidBack"})}
                        className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-xl border-2 text-base",
                            pick?.kind === "paidBack" ? "border-primary bg-primary/10" : "border-border")}>
                    <span role="img" aria-label={kind === "income" ? "Paid me back" : "Paid them back"}>↩️</span>
                </button>
            )}
            <CategoryPicker kind={kind} value={pick?.kind === "category" ? {name: pick.name, type: pick.type as "income" | "expense"} : null}
                            onChange={(c) => onPick({
                                kind: "category", name: c.name, type: c.type,
                                icon: (Array.isArray(categories.data) ? categories.data : []).find((x) => x.name === c.name && x.type === c.type)?.icon ?? "🏷️",
                            })}
                            trigger={
                                <button type="button" disabled={busy}
                                        className={cn("flex h-9 max-w-[45%] shrink-0 items-center gap-1 rounded-xl border-2 px-2 text-xs font-bold",
                                            chip ? "border-border bg-card" : "border-dashed border-muted-foreground/50 text-muted-foreground")}>
                                    {chip ? <span role="img" aria-hidden>{chip.icon}</span> : null}
                                    <span className="truncate">{chip?.name ?? "Pick"}</span>
                                    {pick?.kind === "category" && pick.by === "llm" && <Sparkles className="h-3 w-3 shrink-0 text-primary" aria-label="Read from the note"/>}
                                    <ChevronDown className="h-3 w-3 shrink-0 opacity-60"/>
                                </button>
                            }/>
        </div>
    );
}
