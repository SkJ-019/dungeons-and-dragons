import "server-only";
import { type Attempt, chain, generate, ModelError } from "../ai/models";
import { DM_RULES, stateBlock, SUMMARY_RULES } from "../ai/prompt";
import { fileForDm, runDm, transcript } from "../ai/run";
import { Turn } from "../engine/turn";
import type { Art, Campaign, Character, Item, Message, Met, Npc, Scene } from "../engine/types";
import { type Db, HttpError, must } from "./db";

const KEEP = 24; // recent messages the DM always sees in full
const SUMMARISE_AT = 60;
const TURN_MS = 200_000; // below the 4-minute lock expiry

type Cue = "opening" | "reply" | "arrival";
const CUES: Record<Cue, string> = {
  opening: "(Open this scene. Reply with prose and, in the same reply, set_scene and any save_npc and write_journal calls. If no facts are recorded yet this is the start of the campaign: narrate the moment of arrival in the new world, immersive and unhurried, using each character's concept for who they were. No quest, no fight, and stop before anyone acts. Otherwise, set the scene where these characters plausibly are, given the facts.)",
  reply: "(Run the turn. If you need rolls, request them now. Otherwise reply with the prose and, in the same reply, the bookkeeping calls: advance_time, plus save_npc, show_npc, write_journal or record_fact for anyone or anything new.)",
  arrival: "(A character has just joined this scene. Narrate their arrival in a few sentences, plausibly and without acting for them.)",
};

/** True when every player in the scene has acted or passed. */
export async function everyoneReady(db: Db, sceneId: string): Promise<boolean> {
  const rows = must(await db.from("scene_members").select("ready, characters(dead)").eq("scene_id", sceneId).is("left_at", null)) as unknown as { ready: boolean; characters: { dead: boolean } }[];
  return rows.length > 0 && rows.every((r) => r.ready || r.characters.dead);
}

/** Claims the campaign, runs one DM turn and saves it as a single transaction. */
export async function runTurn(db: Db, sceneId: string, campaignId: string, cue: Cue): Promise<void> {
  const lock = crypto.randomUUID();
  const got = must(await db.rpc("claim_turn", { p_campaign: campaignId, p_lock: lock, p_scene: sceneId })) as boolean;
  if (!got) throw new HttpError(409, "The DM is busy. Try again in a moment.");

  const usage: Attempt[] = [];
  const logUsage = async (purpose: string) => {
    if (!usage.length) return;
    await db.from("ai_usage").insert(usage.splice(0).map((u) => ({ campaign_id: campaignId, purpose, model: u.model, tokens_in: u.tokensIn, tokens_out: u.tokensOut, error: u.error })));
  };
  try {
    const [campaign, scene, members, everyone, npcs, facts, summaries, recent, art, usedArt, met] = await Promise.all([
      db.from("campaigns").select("*").eq("id", campaignId).single(),
      db.from("scenes").select("*").eq("id", sceneId).single(),
      db.from("scene_members").select("character_id").eq("scene_id", sceneId).is("left_at", null),
      db.from("characters").select("*").eq("campaign_id", campaignId),
      db.from("npcs").select("*").eq("campaign_id", campaignId).order("updated_at", { ascending: false }).limit(60),
      db.from("facts").select("*").eq("campaign_id", campaignId).order("created_at", { ascending: false }).limit(120),
      db.from("summaries").select("body").eq("scene_id", sceneId).order("id", { ascending: false }).limit(6),
      db.from("messages").select("*").eq("scene_id", sceneId).eq("summarized", false).order("id", { ascending: false }).limit(100),
      db.from("art").select("*").order("slug").limit(80),
      db.from("npcs").select("art_id").eq("campaign_id", campaignId).not("art_id", "is", null),
      db.from("met").select("character_id,npc_id,user_id,shown_as,day").eq("campaign_id", campaignId),
    ]);
    const all = must(everyone) as Character[];
    const ids = new Set((must(members) as { character_id: string }[]).map((m) => m.character_id));
    const characters = all.filter((c) => ids.has(c.id));
    if (!characters.length) throw new HttpError(400, "Nobody is in this scene.");
    const items = must(await db.from("items").select("*").in("character_id", [...ids])) as Item[];
    const messages = (must(recent) as Message[]).reverse();

    const state = { campaign: must(campaign) as Campaign, scene: must(scene) as Scene, characters, items, npcs: must(npcs) as Npc[], lastId: messages.at(-1)?.id ?? 0, art: must(art) as Art[], usedArt: (must(usedArt) as { art_id: string }[]).map((x) => x.art_id), met: must(met) as Met[] };
    const turn = new Turn(state);
    const context = stateBlock({ state, facts: must(facts).reverse(), others: all.filter((c) => !ids.has(c.id) && !c.retired), summaries: (must(summaries) as { body: string }[]).map((s) => s.body).reverse() });
    const history = transcript(messages, Object.fromEntries(all.map((c) => [c.id, c.name])));
    const started = Date.now();
    const narration = await runDm({
      turn, system: DM_RULES, models: chain(), cue: CUES[cue], onAttempt: (a) => usage.push(a), signal: AbortSignal.timeout(TURN_MS),
      context, history: structuredClone(history),
    });
    turn.messages.push({ kind: "dm", body: narration });
    const last = history.at(-1);
    if (!turn.filed && Date.now() - started < 150_000)
      await fileForDm({ turn, context, narration, recent: last?.role === "user" ? last.text : "", models: chain(), onAttempt: (a) => usage.push(a), signal: AbortSignal.timeout(45_000) }).catch((e) => console.error("filing failed", e));
    turn.saveNamed(narration);
    turn.showNamed(narration);
    const { error } = await db.rpc("commit_turn", { p: { ...turn.changes(), lock } });
    if (error) throw new Error(error.message);
    await logUsage("turn");
    await summarise(db, sceneId, campaignId, (a) => usage.push(a)).catch((e) => console.error("summary failed", e));
    await logUsage("summary");
  } catch (e) {
    await logUsage("turn");
    const message = e instanceof HttpError || e instanceof ModelError ? e.message : "The DM's turn failed and nothing was changed.";
    await db.from("scenes").update({ error: message }).eq("id", sceneId);
    await db.rpc("release_turn", { p_campaign: campaignId, p_lock: lock });
    if (e instanceof ModelError) throw new HttpError(502, message);
    throw e;
  }
}

/** Condenses old messages so the DM's context stays small. Nothing is deleted; players can still scroll back. */
async function summarise(db: Db, sceneId: string, campaignId: string, onAttempt: (a: Attempt) => void) {
  const rows = must(await db.from("messages").select("*").eq("scene_id", sceneId).eq("summarized", false).order("id").limit(200)) as Message[];
  if (rows.length < SUMMARISE_AT) return;
  const old = rows.slice(0, rows.length - KEEP);
  const [chars, stints, scene] = await Promise.all([
    db.from("characters").select("id,name").eq("campaign_id", campaignId),
    db.from("scene_members").select("user_id,joined_at,left_at").eq("scene_id", sceneId),
    db.from("scenes").select("day").eq("id", sceneId).single(),
  ]);
  const names = Object.fromEntries((must(chars) as { id: string; name: string }[]).map((c) => [c.id, c.name]));
  const log = transcript(old, names).map((e) => (e.role === "tool" ? "" : e.role === "model" ? `DM: ${e.text}` : e.text)).join("\n");
  // Cheapest models first, so recaps don't eat the DM's daily allowance.
  const r = await generate([...chain()].reverse(), { system: SUMMARY_RULES, entries: [{ role: "user", text: log }], tools: [], maxTokens: 2048 }, onAttempt);
  if (!r.text) return;
  const from = Date.parse(old[0].created_at), to = Date.parse(old.at(-1)!.created_at);
  // Only players present for the whole stretch may read the recap.
  const users = (must(stints) as { user_id: string; joined_at: string; left_at: string | null }[]).filter((s) => Date.parse(s.joined_at) <= from && (!s.left_at || Date.parse(s.left_at) >= to)).map((s) => s.user_id);
  must(await db.from("summaries").insert({ scene_id: sceneId, campaign_id: campaignId, user_ids: [...new Set(users)], day: (must(scene) as { day: number }).day, body: r.text }).select());
  must(await db.from("messages").update({ summarized: true }).in("id", old.map((m) => m.id)).select("id"));
}
