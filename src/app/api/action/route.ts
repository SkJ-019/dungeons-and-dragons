import { currentUser, failure, HttpError } from "@/lib/server/db";
import { Action, handle } from "@/lib/server/actions";

export const maxDuration = 240;

export async function POST(req: Request) {
  try {
    const user = await currentUser();
    const p = Action.safeParse(await req.json().catch(() => null));
    if (!p.success) throw new HttpError(400, p.error.issues[0]?.message ?? "Bad request");
    return Response.json(await handle(user, p.data));
  } catch (e) { return failure(e); }
}
