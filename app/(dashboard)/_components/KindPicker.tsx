'use client';

import React from 'react';
import {Input} from "@/components/ui/input";
import {KIND_INFO, KindChoice, SPEND_KINDS, SpendKind} from "@/lib/kinds";
import {cn} from "@/lib/utils";

// "Counts as: Need · Keeper · Extra · Mixed". Nothing picked means the category's own kind.
// Mixed asks for one number, the needs part, and counts the rest as extras: no itemizing.

type Props = {
    // The picked category's kind, shown when nothing else is picked
    categoryKind: SpendKind | null;
    categoryName?: string | null;
    value: KindChoice | null;
    onChange: (value: KindChoice | null) => void;
    // Mixed: the needs part as typed, and the whole amount
    needs: string;
    onNeeds: (value: string) => void;
    total: number;
    allowMixed: boolean;
    // The needs share of your last mixed purchase here, 0 to 1
    lastShare?: number | null;
    formatter: Intl.NumberFormat;
    disabled?: boolean;
};

export default function KindPicker({categoryKind, categoryName, value, onChange, needs, onNeeds, total, allowMixed, lastShare, formatter, disabled}: Props) {
    const shown = value ?? categoryKind;
    const needsAmount = Number(needs);
    const rest = Number.isFinite(needsAmount) && needsAmount > 0 ? Math.max(0, total - needsAmount) : null;
    const fill = (share: number) => onNeeds((Math.round(total * share * 100) / 100).toFixed(2));

    const pill = (selected: boolean) => cn(
        "flex items-center gap-1.5 rounded-full border-2 px-2.5 py-1 text-xs font-bold transition-colors",
        selected ? "border-foreground/70 bg-card text-foreground" : "border-border bg-card text-muted-foreground hover:text-foreground",
    );

    return (
        <div className="flex flex-col gap-2" onPointerDownCapture={(e) => e.stopPropagation()}>
            <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Counts as">
                <span className="mr-0.5 text-xs font-extrabold uppercase tracking-wider text-muted-foreground">Counts as</span>
                {SPEND_KINDS.map((kind) => (
                    <button key={kind} type="button" role="radio" aria-checked={shown === kind} disabled={disabled}
                            aria-label={KIND_INFO[kind].label} title={KIND_INFO[kind].hint} className={pill(shown === kind)}
                            // The category's own kind is the same as not choosing one
                            onClick={() => onChange(kind === categoryKind ? null : kind)}>
                        <span className={cn("h-2 w-2 rounded-full", KIND_INFO[kind].dot)}/>{KIND_INFO[kind].label}
                    </button>
                ))}
                {allowMixed && (
                    <button type="button" role="radio" aria-checked={value === "mixed"} disabled={disabled}
                            aria-label="Mixed" title="Part need, part extra" className={pill(value === "mixed")}
                            onClick={() => {
                                onChange("mixed");
                                if (!needs && lastShare) fill(lastShare);
                            }}>
                        <span className="flex"><span className={cn("h-2 w-1 rounded-l-full", KIND_INFO.need.dot)}/><span className={cn("h-2 w-1 rounded-r-full", KIND_INFO.extra.dot)}/></span>
                        Mixed
                    </button>
                )}
            </div>
            {value === null && categoryKind && categoryName && (
                <p className="text-xs font-semibold text-muted-foreground">Like every {categoryName}. Tap another to change just this one.</p>
            )}
            {value === "mixed" && (
                <div className="flex flex-col gap-2 rounded-2xl bg-secondary p-3">
                    <div className="flex items-center gap-2">
                        <label htmlFor="needs-part" className="shrink-0 text-sm font-bold">Needs part</label>
                        <Input id="needs-part" inputMode="decimal" value={needs} disabled={disabled}
                               onChange={(e) => onNeeds(e.target.value.replace(/[^0-9.]/g, ""))}
                               placeholder="0.00" className="h-9 max-w-[8rem] bg-card"/>
                        <span className="text-xs font-semibold text-muted-foreground">of {formatter.format(total)}</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                        {lastShare != null && (
                            <button type="button" className={pill(false)} onClick={() => fill(lastShare)}>
                                Last time: {Math.round(lastShare * 100)}% needs
                            </button>
                        )}
                        <button type="button" className={pill(false)} onClick={() => fill(0.8)}>Mostly needs</button>
                        <button type="button" className={pill(false)} onClick={() => fill(0.5)}>About half</button>
                        <button type="button" className={pill(false)} onClick={() => fill(0.2)}>Mostly extras</button>
                    </div>
                    {rest !== null && (
                        <p className="text-xs font-semibold text-muted-foreground">
                            The other {formatter.format(rest)} counts as extras.
                        </p>
                    )}
                </div>
            )}
        </div>
    );
}

// The needs part typed in a form, as a number to send, or null when it isn't mixed
export function needsToSend(value: KindChoice | null, needs: string) {
    if (value !== "mixed") return null;
    const amount = Number(needs);
    return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : null;
}
