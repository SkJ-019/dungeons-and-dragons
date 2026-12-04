import "server-only";
import { type Attempt, chain, generate, ModelError } from "../ai/models";
import { DM_RULES, stateBlock, SUMMARY_RULES } from "../ai/prompt";
import { fileForDm, runDm, transcript } from "../ai/run";
import { Fight, type Op } from "../engine/combat";
import { cryptoRng } from "../engine/dice";
import { calmTurns, type Pace, rollComplication } from "../engine/pacing";
import { type GameState, Turn } from "../engine/turn";
import type { Art, Campaign, Character, Item, Message, Met, Npc, Scene } from "../engine/types";
import { type Db, HttpError, must } from "./db";

const KEEP = 24; // recent messages the DM always sees in full
const SUMMARISE_AT = 60;
const TURN_MS = 200_000; // below the 4-minute lock expiry

type Cue = "opening" | "reply" | "arrival" | "aftermath" | "improvise";
const CUES: Record<Cue, string> = {
  aftermath: "(The fight just ended. Narrate how it ends and what the place feels like now, in one or two short paragraphs, using the roll log. Anyone who fled is gone for now. If the players were all defeated they are not simply dead: choose a fitting consequence such as capture, rescue, robbery or waking somewhere else, and use heal to bring survivors to 1 HP when it makes sense. File anything important.)",
  improvise: "(It's this player's turn in a fight and they're trying something unusual. Resolve only that, in 1 to 3 sentences. Whatever they try costs their action; if they have none left, only talking works. A successful threat or trick should have a real effect, with set_condition or end_combat. Don't move or act for anyone else.)",
  opening: "(Open this scene. Reply with prose and, in the same reply, set_scene and any save_npc and write_journal calls. If no facts are recorded yet this is the start of the campaign: narrate the moment of arrival in the new world, unhurried, in plain easy words, using each character's concept for who they were. No quest, no fight, and stop before anyone acts. Otherwise, set the scene where these characters plausibly are, given the facts.)",
  reply: "(Run the turn. If you need rolls, request them now. Otherwise reply with the prose and, in the same reply, the bookkeeping calls: advance_time, plus save_npc, show_npc, write_journal or record_fact for anyone or anything new.)",
  arrival: "(A character has just joined this scene. Narrate their arrival in a few sentences, plausibly and without acting for them.)",
};

/** True when every player in the scene has acted or passed. */
export async function everyoneReady(db: Db, sceneId: string): Promise<boolean> {
  const rows = must(await db.from("scene_members").select("ready, characters(dead)").eq("scene_id", sceneId).is("left_at", null)) as unknown as { ready: boolean; characters: { dead: boolean } }[];
  return rows.length > 0 && rows.every((r) => r.ready || r.characters.dead);
}

/** Everything a turn needs, read in one go. */
async function load(db: Db, sceneId: string, campaignId: string) {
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
  const messages = (must(recent) as Message[]).reverse();
  const found = must(scene) as Scene;
  const npcList = must(npcs) as Npc[];
  // A long campaign can push a fighter out of the recent list; fights always need everyone in them.
  const missing = (found.combat?.order ?? []).filter((o) => o.kind === "npc" && !npcList.some((n) => n.id === o.id)).map((o) => o.id);
  if (missing.length) npcList.push(...(must(await db.from("npcs").select("*").in("id", missing)) as Npc[]));
  const state: GameState = { campaign: must(campaign) as Campaign, scene: found, characters, items: must(await db.from("items").select("*").in("character_id", [...ids])) as Item[], npcs: npcList, lastId: messages.at(-1)?.id ?? 0, art: must(art) as Art[], usedArt: (must(usedArt) as { art_id: string }[]).map((x) => x.art_id), met: must(met) as Met[] };
  return { state, all, ids, messages, facts: must(facts).reverse(), summaries: (must(summaries) as { body: string }[]).map((s) => s.body).reverse() };
}
async function claim(db: Db, sceneId: string, campaignId: string) {
  const lock = crypto.randomUUID();
  const got = must(await db.rpc("claim_turn", { p_campaign: campaignId, p_lock: lock, p_scene: sceneId })) as boolean;
  if (!got) throw new HttpError(409, "The DM is busy. Try again in a moment.");
  return lock;
}
async function commit(db: Db, turn: Turn, lock: string) {
  const { error } = await db.rpc("commit_turn", { p: { ...turn.changes(), lock } });
  if (error) throw new Error(error.message);
}

/** One button press in a fight. No AI, so it's quick and free; the DM is only called when the fight ends. */
export async function runFight(db: Db, sceneId: string, campaignId: string, characterId: string, op: Op | { op: "skip" }): Promise<void> {
  const lock = await claim(db, sceneId, campaignId);
  let over = false;
  try {
    const { state } = await load(db, sceneId, campaignId);
    if (!state.scene.combat) throw new HttpError(409, "The fight is already over.");
    const turn = new Turn(state), fight = new Fight(turn);
    try {
      if (op.op === "skip") {
        const c = state.scene.combat, now = c.order[c.idx];
        if (!now || now.kind !== "pc" || now.id === characterId) throw new Error("There's nobody to wait for.");
        if (Date.now() - Date.parse(c.turnAt) < 300_000) throw new Error("Give them five minutes before moving on.");
        turn.note(`${now.name} holds their ground.`);
        fight.act(now.id, { op: "do", what: "dodge" });
        if (!fight.over) fight.act(now.id, { op: "end" });
      } else fight.act(characterId, op);
    } catch (e) { throw new HttpError(400, (e as Error).message); }
    await commit(db, turn, lock);
    over = !!turn.fightOver;
  } catch (e) {
    await db.rpc("release_turn", { p_campaign: campaignId, p_lock: lock });
    throw e;
  }
  if (over) await runTurn(db, sceneId, campaignId, "aftermath");
}

/** Claims the campaign, runs one DM turn and saves it as a single transaction. */
export async function runTurn(db: Db, sceneId: string, campaignId: string, cue: Cue): Promise<void> {
  const lock = await claim(db, sceneId, campaignId);
  const usage: Attempt[] = [];
  const logUsage = async (purpose: string) => {
    if (!usage.length) return;
    await db.from("ai_usage").insert(usage.splice(0).map((u) => ({ campaign_id: campaignId, purpose, model: u.model, tokens_in: u.tokensIn, tokens_out: u.tokensOut, error: u.error })));
  };
  let ended = false;
  try {
    const { state, all, ids, messages, facts, summaries } = await load(db, sceneId, campaignId);
    const turn = new Turn(state);
    const context = stateBlock({ state, facts, others: all.filter((c) => !ids.has(c.id) && !c.retired), summaries });
    const history = transcript(messages, Object.fromEntries(all.map((c) => [c.id, c.name])));
    const started = Date.now(), fighting = !!state.scene.combat;
    const said = messages.slice(-6).filter((m) => m.kind === "player").map((m) => m.body).join(" ");
    const trouble = cue === "reply" ? rollComplication({ pace: (state.campaign.pace ?? "balanced") as Pace, levels: state.characters.filter((c) => !c.dead).map((c) => c.level), place: `${state.scene.location} ${state.scene.title}`, playerText: said, calm: calmTurns(messages), fighting, rng: cryptoRng }) : null;
    const narration = await runDm({
      turn, system: DM_RULES, models: chain(), cue: CUES[cue] + (trouble ? `\n(COMPLICATION, rolled by the game: ${trouble.text} Weave it in now; it happens whatever the characters were planning, and they get to respond to it.)` : ""), onAttempt: (a) => usage.push(a), signal: AbortSignal.timeout(TURN_MS),
      context, history: structuredClone(history),
    });
    turn.messages.push({ kind: "dm", body: narration });
    const last = history.at(-1);
    if (!turn.filed && !fighting && !turn.s.scene.combat && Date.now() - started < 150_000)
      await fileForDm({ turn, context, narration, recent: last?.role === "user" ? last.text : "", models: chain(), onAttempt: (a) => usage.push(a), signal: AbortSignal.timeout(45_000) }).catch((e) => console.error("filing failed", e));
    turn.saveNamed(narration);
    turn.showNamed(narration);
    // A fight that just began, or whose turn the DM finished, carries on until a player must decide.
    const told = !!turn.fightOver;
    if (turn.s.scene.combat) new Fight(turn).resume();
    ended = !!turn.fightOver && !told;
    await commit(db, turn, lock);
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
  // The fight ended after the DM stopped talking (enemy turns), so that part still needs telling.
  if (ended) await runTurn(db, sceneId, campaignId, "aftermath");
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
