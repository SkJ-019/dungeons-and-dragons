import { z } from "zod";
import { admin, currentUser, failure, HttpError, must } from "@/lib/server/db";
import { makeSizes, store } from "@/lib/server/images";

/** A player sets their own character's portrait. */
export async function POST(req: Request) {
  try {
    const user = await currentUser();
    if (Number(req.headers.get("content-length") ?? 0) > 4_300_000) throw new HttpError(413, "Use an image under 4 MB.");
    const form = await req.formData().catch(() => null);
    const campaign = z.uuid().safeParse(form?.get("campaign")), file = form?.get("file");
    if (!campaign.success || !(file instanceof File) || file.size > 4_200_000) throw new HttpError(400, "Choose an image under 4 MB.");
    const db = admin();
    const { data: c } = await db.from("characters").select("id").eq("campaign_id", campaign.data).eq("owner_id", user).eq("retired", false).maybeSingle();
    if (!c) throw new HttpError(404, "Create your character first.");
    const sizes = await makeSizes(Buffer.from(await file.arrayBuffer()));
    // A new folder each time, so browsers never show a stale cached image.
    const folder = `portraits/${c.id}/${Date.now().toString(36)}`;
    await store(db, folder, sizes);
    must(await db.from("characters").update({ portrait: folder }).eq("id", c.id).select("id"));
    return Response.json({ ok: true });
  } catch (e) { return failure(e); }
}
