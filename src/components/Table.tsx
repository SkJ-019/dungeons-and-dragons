"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { act as post, supabase } from "@/lib/client/supabase";
import type { Character } from "@/lib/engine/types";
import { Builder } from "./Builder";
import { type TableData, TableView } from "./TableView";

const TABLES = ["campaigns", "campaign_members", "characters", "items", "scenes", "scene_members", "messages", "ooc_messages", "journal", "summaries", "met"];

async function load(id: string, lastSeen: string | null): Promise<TableData | "signed-out" | "missing"> {
  const sb = supabase();
  const { data: auth } = await sb.auth.getUser();
  if (!auth.user) return "signed-out";
  const q = (t: string) => sb.from(t).select("*").eq("campaign_id", id);
  const [campaign, characters, items, scenes, members, messages, ooc, journal, summaries, met, people] = await Promise.all([
    sb.from("campaigns").select("*").eq("id", id).maybeSingle(), q("characters").order("created_at"), q("items").order("name"), q("scenes").order("created_at"),
    q("scene_members"), q("messages").order("id", { ascending: false }).limit(300), q("ooc_messages").order("id", { ascending: false }).limit(60), q("journal").order("name"),
    q("summaries").order("id"), q("met").order("created_at"), sb.from("profiles").select("id,username"),
  ]);
  const bad = [campaign, characters, items, scenes, members, messages, ooc, journal, summaries, met, people].find((r) => r.error);
  if (bad) throw new Error(bad.error!.message);
  if (!campaign.data) return "missing";
  return {
    me: auth.user.id, campaign: campaign.data, characters: characters.data!, items: items.data!, scenes: scenes.data!, members: members.data!, messages: messages.data!.reverse(),
    ooc: ooc.data!.reverse(), journal: journal.data!, summaries: summaries.data!, met: met.data!, names: Object.fromEntries(people.data!.map((p) => [p.id, p.username])), lastSeen,
  };
}

export function Table({ id }: { id: string }) {
  const [d, setD] = useState<TableData | "signed-out" | "missing">(), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const lastSeen = useRef<string | null | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const refresh = useCallback(async () => {
    try {
      const next = await load(id, lastSeen.current ?? null);
      if (typeof next === "object" && lastSeen.current === undefined) {
        // Remember when this visit began, so the recap covers only what's new.
        const mine = next.characters.find((c: Character) => c.owner_id === next.me && !c.retired);
        lastSeen.current = mine?.last_seen_at ?? null;
        next.lastSeen = lastSeen.current;
        if (mine) post({ type: "seen", campaign: id }).catch(() => {});
      }
      setD(next);
    } catch (e) { setError(`Couldn't load the table: ${(e as Error).message}`); }
  }, [id]);

  useEffect(() => {
    const sb = supabase();
    // Bursts of changes arrive together; one reload covers them all.
    const soon = () => { clearTimeout(timer.current); timer.current = setTimeout(refresh, 150); };
    soon();
    let ch = sb.channel(`table-${id}`);
    for (const table of TABLES) ch = ch.on("postgres_changes", { event: "*", schema: "public", table, ...(table === "campaigns" ? { filter: `id=eq.${id}` } : { filter: `campaign_id=eq.${id}` }) }, soon);
    let gone = false;
    // Subscribing before the session is restored would join as a stranger and receive nothing.
    sb.auth.getSession().then(async ({ data }) => {
      if (data.session) await sb.realtime.setAuth(data.session.access_token);
      if (!gone) ch.subscribe((s) => { if (s === "SUBSCRIBED") soon(); });
    });
    const tick = setInterval(() => { setNow(Date.now()); if (!document.hidden) soon(); }, 15_000);
    const onFocus = () => soon();
    window.addEventListener("focus", onFocus);
    return () => { gone = true; clearTimeout(timer.current); clearInterval(tick); window.removeEventListener("focus", onFocus); sb.removeChannel(ch); };
  }, [id, refresh]);

  const act = useCallback(async (a: Record<string, unknown>) => {
    setError(""); setBusy(true);
    try { await post(a); return true; } catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); setNow(Date.now()); refresh(); }
  }, [refresh]);

  const portrait = useCallback(async (file: File) => {
    setError(""); setBusy(true);
    try {
      const body = new FormData(); body.set("campaign", id); body.set("file", file);
      const r = await fetch("/api/portrait", { method: "POST", body });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? "That image couldn't be uploaded.");
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); refresh(); }
  }, [id, refresh]);

  if (!d) return <main className="entry">{error ? <p className="err">{error}</p> : <p>Setting the table…</p>}</main>;
  if (d === "signed-out") return <main className="entry"><p>You&apos;re signed out. <Link href="/">Sign in</Link> to continue.</p></main>;
  if (d === "missing") return <main className="entry"><p>You&apos;re not part of this campaign. <Link href="/">Go to your campaigns</Link>.</p></main>;
  if (!d.characters.some((c) => c.owner_id === d.me && !c.retired)) return <Builder campaignName={d.campaign.name} onCreate={async (input) => { await post({ type: "create_character", campaign: id, input }); await refresh(); }} />;
  return <TableView d={d} act={act} portrait={portrait} busy={busy} error={error} now={now} />;
}
