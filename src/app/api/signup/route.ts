import { timingSafeEqual, createHash } from "node:crypto";
import { z } from "zod";
import { admin, failure, HttpError } from "@/lib/server/db";
import { emailFor } from "@/lib/names";

const Body = z.object({ username: z.string().regex(/^[a-z0-9_]{3,20}$/), password: z.string().min(8).max(72), invite: z.string().max(100) });
const hash = (s: string) => createHash("sha256").update(s).digest();
const tries = new Map<string, { n: number; at: number }>();

export async function POST(req: Request) {
  try {
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0] ?? "local";
    const t = tries.get(ip);
    if (t && Date.now() - t.at < 600_000 && t.n >= 10) throw new HttpError(429, "Too many attempts. Wait ten minutes.");
    tries.set(ip, t && Date.now() - t.at < 600_000 ? { ...t, n: t.n + 1 } : { n: 1, at: Date.now() });

    const p = Body.safeParse(await req.json().catch(() => null));
    if (!p.success) throw new HttpError(400, "Use 3 to 20 lowercase letters, numbers or underscores for the name, and at least 8 characters for the password.");
    const code = process.env.INVITE_CODE;
    if (!code || !timingSafeEqual(hash(code), hash(p.data.invite.trim()))) throw new HttpError(403, "That invite code isn't right.");
    const db = admin();
    const { data, error } = await db.auth.admin.createUser({ email: emailFor(p.data.username), password: p.data.password, email_confirm: true });
    if (error || !data.user) throw new HttpError(409, /already/i.test(error?.message ?? "") ? "That name is taken." : `Couldn't create the account: ${error?.message}`);
    const ins = await db.from("profiles").insert({ id: data.user.id, username: p.data.username });
    if (ins.error) { await db.auth.admin.deleteUser(data.user.id); throw new HttpError(409, "That name is taken."); }
    return Response.json({ ok: true });
  } catch (e) { return failure(e); }
}
