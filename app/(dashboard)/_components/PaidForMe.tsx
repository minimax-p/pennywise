'use client';

import React, {ReactNode, useEffect, useState} from 'react';
import {useMutation} from "@tanstack/react-query";
import {toast} from "sonner";
import {CalendarDays, ChevronDown, Loader2} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger} from "@/components/ui/dialog";
import CategoryPicker, {PickedCategory, useAllCategories} from "@/app/(dashboard)/_components/CategoryPicker";
import {PersonCombobox, PersonValue} from "@/app/(dashboard)/_components/PersonPicker";
import KindPicker, {needsToSend} from "@/app/(dashboard)/_components/KindPicker";
import {useCurrencyFormatter} from "@/app/(dashboard)/_components/TransactionSheet";
import {LogPaidForMe} from "@/app/(dashboard)/_actions/people";
import {useInvalidateMoney} from "@/lib/client/useInvalidateMoney";
import {categoryKind, KindChoice} from "@/lib/kinds";
import {ToDayString} from "@/lib/helpers";

// Someone bought something for you, like groceries. It's your spending, it didn't come out of
// your accounts, and you owe them until you pay them back: then Sort offers "Paid them back".

const DEFAULT_CATEGORY: PickedCategory = {name: "Groceries", type: "expense"};

export default function PaidForMe({person: initialPerson, trigger}: { person?: PersonValue, trigger: ReactNode }) {
    const [open, setOpen] = useState(false);
    const [person, setPerson] = useState<PersonValue | null>(initialPerson ?? null);
    const [amount, setAmount] = useState("");
    const [category, setCategory] = useState<PickedCategory>(DEFAULT_CATEGORY);
    const [day, setDay] = useState(ToDayString(new Date()));
    const [note, setNote] = useState("");
    const [kind, setKind] = useState<KindChoice | null>(null);
    const [needs, setNeeds] = useState("");
    const formatter = useCurrencyFormatter();
    const invalidate = useInvalidateMoney();
    const {data: categories} = useAllCategories();
    const picked = (Array.isArray(categories) ? categories : []).find((c) => c.name === category.name && c.type === category.type);
    const pickedKind = picked ? categoryKind(picked) : null;
    const total = Number(amount) || 0;
    const firstName = person?.name.split(" ")[0];

    useEffect(() => {
        if (!open) return;
        setPerson(initialPerson ?? null);
        setAmount("");
        setCategory(DEFAULT_CATEGORY);
        setDay(ToDayString(new Date()));
        setNote("");
        setKind(null);
        setNeeds("");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const save = useMutation({
        mutationFn: async () => {
            if (!person) throw new Error("Who paid?");
            const response = await LogPaidForMe({
                person: "id" in person ? {id: person.id} : {name: person.name},
                amount: total, date: new Date(`${day}T00:00:00Z`), category: {name: category.name, type: "expense"},
                note, spendKind: kind, needsAmount: needsToSend(kind, needs),
            });
            if (!response.ok) throw new Error(response.error);
        },
        onSuccess: async () => {
            toast.success(`Logged. You owe ${person!.name} ${formatter.format(total)}`);
            setOpen(false);
            await invalidate();
        },
        onError: (e) => toast.error(e.message),
    });

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>{trigger}</DialogTrigger>
            <DialogContent className="sm:max-w-[460px]">
                <DialogHeader>
                    <DialogTitle>{firstName && initialPerson ? `${firstName} paid for me` : "Someone paid for me"}</DialogTitle>
                    <DialogDescription>
                        It counts as your spending and as money you owe them. When you pay them back, Sort offers
                        “Paid them back” so it isn&apos;t counted twice.
                    </DialogDescription>
                </DialogHeader>
                <form className="flex flex-col gap-4" onSubmit={(e) => {
                    e.preventDefault();
                    save.mutate();
                }}>
                    {!initialPerson && (
                        <div className="flex flex-col gap-2">
                            <Label>Who paid</Label>
                            <PersonCombobox value={person} onChange={setPerson} placeholder="Who paid?"/>
                        </div>
                    )}
                    <div className="grid grid-cols-2 gap-3">
                        <div className="flex flex-col gap-2">
                            <Label htmlFor="paid-amount">How much</Label>
                            <Input id="paid-amount" inputMode="decimal" value={amount} placeholder="0.00" autoFocus
                                   onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}/>
                        </div>
                        <div className="flex flex-col gap-2">
                            <Label>For</Label>
                            <CategoryPicker kind="expense" value={category} onChange={setCategory} trigger={
                                <button type="button" className="flex h-10 items-center justify-between gap-2 rounded-xl border-2 bg-card px-3 text-sm font-bold">
                                    <span className="truncate">{picked?.icon} {category.name}</span><ChevronDown className="h-4 w-4 shrink-0"/>
                                </button>
                            }/>
                        </div>
                    </div>
                    <KindPicker categoryKind={pickedKind === "unsorted" ? null : pickedKind} categoryName={category.name}
                                value={kind} onChange={setKind} needs={needs} onNeeds={setNeeds} total={total}
                                allowMixed formatter={formatter}/>
                    <div className="flex flex-wrap items-center gap-2">
                        <label className="relative flex cursor-pointer items-center gap-1.5 rounded-full border-2 bg-card px-3 py-1.5 text-sm font-bold text-muted-foreground">
                            <CalendarDays className="h-4 w-4"/>{day === ToDayString(new Date()) ? "Today" : day}
                            <input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} required
                                   aria-label="Date" className="absolute inset-0 cursor-pointer opacity-0"/>
                        </label>
                        <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500}
                               placeholder="Note, e.g. Costco run" aria-label="Note" className="h-9 min-w-0 flex-1"/>
                    </div>
                    <DialogFooter>
                        <Button type="submit" size="lg" disabled={save.isPending || !(total > 0) || !person}>
                            {save.isPending ? <Loader2 className="animate-spin"/> : `I owe ${firstName ?? "them"} ${formatter.format(total)}`}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
