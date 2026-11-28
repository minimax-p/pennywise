import {requireUser} from "@/lib/actionResult";
import {OverviewQuerySchema} from "@/schema/overview";
import {getKindReport} from "@/lib/reports";

export const dynamic = "force-dynamic";

// Spending by need, keeper and extra for a period
export async function GET(request: Request) {
    const user = await requireUser();
    const {searchParams} = new URL(request.url);
    const query = OverviewQuerySchema.safeParse({from: searchParams.get('from'), to: searchParams.get('to')});
    if (!query.success) return Response.json(query.error.message, {status: 400});
    return Response.json(await getKindReport(user.id, query.data.from, query.data.to));
}
