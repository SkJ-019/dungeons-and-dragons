"use client";
import { createBrowserClient } from "@supabase/ssr";

export const supabase = () =>
  createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!);

export async function act<T = { ok: true }>(body: Record<string, unknown>): Promise<T> {
  const r = await fetch("/api/action", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ error: "The server sent an unreadable reply." }));
  if (!r.ok) throw new Error(j.error ?? "Something went wrong.");
  return j as T;
}
