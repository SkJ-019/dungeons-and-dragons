import { z } from "zod";
import { admin, currentUser, failure, HttpError } from "@/lib/server/db";
import { serve } from "@/lib/server/images";

/** Serves an image only to someone whose character has met that NPC, or who shares a campaign with that character. */
export async function GET(req: Request, { params }: { params: Promise<{ kind: string; id: string }> }) {
  try {
    const user = await currentUser();
    const { kind, id } = await params;
    if (!z.uuid().safeParse(id).success) throw new HttpError(404, "No image.");
    const size = new URL(req.url).searchParams.get("s") === "token" ? "token" : "full";
    const db = admin();
    if (kind === "npc") {
      const { data } = await db.from("met").select("npcs(art_id)").eq("npc_id", id).eq("user_id", user).limit(1).maybeSingle();
      const art = (data as unknown as { npcs: { art_id: string | null } } | null)?.npcs.art_id;
      if (!art) throw new HttpError(404, "No image.");
      return await serve(db, `library/${art}`, size);
    }
    if (kind === "character") {
      const { data: c } = await db.from("characters").select("campaign_id,portrait").eq("id", id).maybeSingle();
      if (!c?.portrait) throw new HttpError(404, "No image.");
      const { data: m } = await db.from("campaign_members").select("user_id").eq("campaign_id", c.campaign_id).eq("user_id", user).maybeSingle();
      if (!m) throw new HttpError(404, "No image.");
      return await serve(db, c.portrait, size);
    }
    throw new HttpError(404, "No image.");
  } catch (e) { return failure(e); }
}
