import "server-only";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

/** Full-access client. Server only: it bypasses every access rule. */
export function admin() {
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) throw new HttpError(503, "The server isn't set up yet: add SUPABASE_SECRET_KEY to .env.local and restart.");
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
export type Db = ReturnType<typeof admin>;

export class HttpError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

/** The signed-in user, verified with Supabase rather than trusted from the cookie. */
export async function currentUser(): Promise<string> {
  const store = await cookies();
  const sb = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    cookies: { getAll: () => store.getAll(), setAll: (list) => { try { list.forEach((c) => store.set(c.name, c.value, c.options)); } catch {} } },
  });
  const { data, error } = await sb.auth.getUser();
  if (error || !data.user) throw new HttpError(401, "Sign in first.");
  return data.user.id;
}

/** Unwraps a Supabase result, turning failures into errors. */
export function must<T>(r: { data: T; error: { message: string } | null }): NonNullable<T> {
  if (r.error) throw new Error(r.error.message);
  return r.data as NonNullable<T>;
}

export function failure(e: unknown): Response {
  if (e instanceof HttpError) return Response.json({ error: e.message }, { status: e.status });
  console.error(e);
  return Response.json({ error: "Something went wrong on the server." }, { status: 500 });
}
