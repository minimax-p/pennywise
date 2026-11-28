import {currentUser} from "@/lib/auth";
import {redirect} from "next/navigation";
import prisma from "@/lib/prisma";
import z from "zod";

export async function GET(request: Request){
    const user = await currentUser();
    if(!user){
        redirect('/login');
    }

    const {searchParams} = new URL(request.url);
    const paramType = searchParams.get('type');

    const validator = z.enum(['income', 'expense']).nullable();
    const queryParams=validator.safeParse(paramType);
    if (!queryParams.success){
        return Response.json(queryParams.error, {status: 400});
    }

    const type =queryParams.data;
    const categories = await prisma.category.findMany({
        where: {
            OR: [
                { userId: user.id },
                { userId: null }
            ],
            ...(type && { type }), // include type in the filters if it's defined
        },
        orderBy: [{sortOrder: 'asc'}, {name: 'asc'}],
    });

    // How many of your transactions each is used by (split parts included), so a change shows
    // what it touches before you save it
    const [transactions, lines] = await Promise.all([
        prisma.transaction.groupBy({by: ["categoryId"], where: {userId: user.id}, _count: {_all: true}}),
        prisma.transactionLine.groupBy({by: ["categoryId"], where: {transaction: {userId: user.id}, categoryId: {not: null}}, _count: {_all: true}}),
    ]);
    const used = new Map<string, number>();
    for (const row of [...transactions, ...lines]) {
        if (row.categoryId) used.set(row.categoryId, (used.get(row.categoryId) ?? 0) + row._count._all);
    }
    return Response.json(categories.map((c) => ({...c, used: used.get(c.id) ?? 0})));
}