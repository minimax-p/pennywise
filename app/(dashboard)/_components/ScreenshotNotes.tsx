'use client';

import React, {useRef, useState} from 'react';
import {toast} from "sonner";
import {ImagePlus, Loader2} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger} from "@/components/ui/dialog";
import {AddNotesFromScreenshot, ScreenshotResult} from "@/app/(dashboard)/_actions/paymentNotes";
import {useCurrencyFormatter} from "@/app/(dashboard)/_components/TransactionSheet";
import {useInvalidateMoney} from "@/lib/client/useInvalidateMoney";

// Bank statements leave out the notes on Zelle payments. Screenshots of your Zelle or Venmo
// history have them: the AI model reads each screenshot and the notes go on the matching payments.

// Big enough to read, small enough to send; vision models shrink larger ones anyway
const LONG_EDGE = 1568;

async function shrink(file: File): Promise<string> {
    const url = URL.createObjectURL(file);
    try {
        const image = await new Promise<HTMLImageElement>((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error("unreadable"));
            img.src = url;
        });
        const scale = Math.min(1, LONG_EDGE / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(image.naturalWidth * scale);
        canvas.height = Math.round(image.naturalHeight * scale);
        canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL("image/jpeg", 0.85).split(",")[1];
    } finally {
        URL.revokeObjectURL(url);
    }
}

// " Filed 3 by their notes and suggested a category for 1."
export function notesDid(sorted: number, suggested: number) {
    const parts = [sorted > 0 && `filed ${sorted} by their notes`, suggested > 0 && `suggested a category for ${suggested}`].filter(Boolean);
    if (parts.length === 0) return "";
    const text = parts.join(" and ");
    return ` ${text[0].toUpperCase()}${text.slice(1)}.`;
}

type Totals = Omit<ScreenshotResult, "unmatched"> & { unmatched: ScreenshotResult["unmatched"], failed: number };
const EMPTY: Totals = {found: 0, withNotes: 0, added: 0, alreadyThere: 0, sorted: 0, suggested: 0, unmatched: [], failed: 0};

export default function ScreenshotNotes({trigger}: { trigger: React.ReactNode }) {
    const [open, setOpen] = useState(false);
    const [progress, setProgress] = useState<{ done: number, of: number } | null>(null);
    const [totals, setTotals] = useState<Totals | null>(null);
    const input = useRef<HTMLInputElement>(null);
    const invalidate = useInvalidateMoney();
    const formatter = useCurrencyFormatter();

    const read = async (files: File[]) => {
        if (files.length === 0) return;
        let sum: Totals = totals ?? EMPTY;
        setProgress({done: 0, of: files.length});
        for (const [i, file] of files.entries()) {
            try {
                const response = await AddNotesFromScreenshot({mediaType: "image/jpeg", data: await shrink(file)});
                if (!response.ok) {
                    toast.error(response.error);
                    sum = {...sum, failed: sum.failed + 1};
                } else {
                    const r = response.data;
                    sum = {
                        found: sum.found + r.found, withNotes: sum.withNotes + r.withNotes, added: sum.added + r.added,
                        alreadyThere: sum.alreadyThere + r.alreadyThere, sorted: sum.sorted + r.sorted,
                        suggested: sum.suggested + r.suggested, unmatched: [...sum.unmatched, ...r.unmatched], failed: sum.failed,
                    };
                }
            } catch {
                toast.error(`Couldn't read ${file.name}`);
                sum = {...sum, failed: sum.failed + 1};
            }
            setTotals(sum);
            setProgress({done: i + 1, of: files.length});
        }
        setProgress(null);
        await invalidate();
    };

    const busy = progress !== null;

    return (
        <Dialog open={open} onOpenChange={(next) => {
            if (busy) return;
            setOpen(next);
            if (!next) setTotals(null);
        }}>
            <DialogTrigger asChild>{trigger}</DialogTrigger>
            <DialogContent className="sm:max-w-[480px]">
                <DialogHeader>
                    <DialogTitle>Notes from screenshots</DialogTitle>
                    <DialogDescription>
                        Bank statements leave out the notes you write on Zelle payments. Take screenshots of your Zelle
                        activity (or Venmo) and add them here. Your AI model reads each payment, the note goes on the
                        matching one, and it&apos;s filed by what the note says.
                    </DialogDescription>
                </DialogHeader>

                <input ref={input} type="file" accept="image/*" multiple className="hidden"
                       onChange={(e) => {
                           const files = [...(e.target.files ?? [])];
                           e.target.value = "";
                           void read(files);
                       }}/>
                <Button type="button" size="lg" disabled={busy} onClick={() => input.current?.click()}>
                    {busy ? <Loader2 className="animate-spin"/> : <ImagePlus/>}
                    {busy ? `Reading ${progress.done + 1} of ${progress.of}…` : totals ? "Add more screenshots" : "Choose screenshots"}
                </Button>

                {totals && (
                    <div className="flex flex-col gap-2 rounded-2xl bg-secondary p-3 text-sm">
                        <p className="font-bold">
                            {totals.added > 0
                                ? `Added ${totals.added} ${totals.added === 1 ? "note" : "notes"}.`
                                : totals.withNotes > 0 ? "No new notes to add." : "No payments with notes in those."}
                            {notesDid(totals.sorted, totals.suggested)}
                        </p>
                        <p className="text-xs font-semibold text-muted-foreground">
                            Read {totals.found} {totals.found === 1 ? "payment" : "payments"}, {totals.withNotes} with a note
                            {totals.alreadyThere > 0 && ` · ${totals.alreadyThere} already had one`}
                            {totals.failed > 0 && ` · ${totals.failed} ${totals.failed === 1 ? "image" : "images"} couldn't be read`}
                        </p>
                        {totals.unmatched.length > 0 && (
                            <div className="flex flex-col gap-1">
                                <p className="text-xs font-bold">Not on your imported statements yet:</p>
                                {totals.unmatched.slice(0, 8).map((p, i) => (
                                    <p key={i} className="truncate text-xs text-muted-foreground">
                                        {p.direction === "received" ? "From" : "To"} {p.name} · {formatter.format(p.amount)}
                                        {p.date && ` · ${p.date}`} · “{p.note}”
                                    </p>
                                ))}
                                {totals.unmatched.length > 8 && <p className="text-xs text-muted-foreground">and {totals.unmatched.length - 8} more</p>}
                            </div>
                        )}
                    </div>
                )}
                <p className="text-xs text-muted-foreground">
                    Notes you already have are kept. Screenshots are sent to the AI model you set up to be read; Pennywise doesn&apos;t keep them.
                </p>
            </DialogContent>
        </Dialog>
    );
}
