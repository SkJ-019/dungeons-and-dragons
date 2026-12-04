import "server-only";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { buildCharacter, CharacterInput } from "../engine/character";
import { applyLevel, LevelInput } from "../engine/levelup";
import { cryptoRng, rollDice } from "../engine/dice";
import { EQUIPMENT } from "../engine/srd";
import { LAST_MINUTE } from "../engine/turn";
import type { Campaign, Character, Item, Scene, SceneMember } from "../engine/types";
import { admin, type Db, HttpError, must } from "./db";
import { everyoneReady, runFight, runTurn } from "./dm";

const id = z.uuid();
const DOWNTIME = ["rest", "work", "train", "craft"] as const;
export const Action = z.discriminatedUnion("type", [
  z.object({ type: z.literal("create_campaign"), name: z.string().trim().min(1, "Name the campaign.").max(60), premise: z.string().trim().max(1500).default(""), pace: z.enum(["calm", "balanced", "adventurous"]).default("balanced") }),
  z.object({ type: z.literal("join_campaign"), code: z.string().trim().min(4, "Enter a campaign code.").max(20) }),
  z.object({ type: z.literal("create_character"), campaign: id, input: CharacterInput }),
  z.object({ type: z.literal("equip"), item: id, equipped: z.boolean() }),
  z.object({ type: z.literal("start_scene"), campaign: id, title: z.string().trim().min(1, "Say what you're doing.").max(80), together: z.boolean() }),
  z.object({ type: z.literal("begin_scene"), scene: id }),
  z.object({ type: z.literal("join_scene"), scene: id }),
  z.object({ type: z.literal("leave_scene"), scene: id }),
  z.object({ type: z.literal("say"), scene: id, body: z.string().trim().min(1, "Write something first.").max(4000) }),
  z.object({ type: z.literal("pass"), scene: id }),
  z.object({ type: z.literal("run"), scene: id }),
  z.object({ type: z.literal("fight"), scene: id, do: z.discriminatedUnion("op", [
    z.object({ op: z.literal("move"), x: z.number().int(), y: z.number().int() }),
    z.object({ op: z.literal("attack"), weapon: z.string().max(80), target: z.string().max(80), bonus: z.boolean().optional() }),
    z.object({ op: z.literal("cast"), spell: z.string().max(80), slot: z.number().int().min(0).max(9), target: z.string().max(80).optional(), x: z.number().int().optional(), y: z.number().int().optional() }),
    z.object({ op: z.literal("do"), what: z.enum(["dash", "disengage", "dodge", "stand", "rage", "second wind", "action surge", "escape", "potion"]) }),
    z.object({ op: z.literal("end") }), z.object({ op: z.literal("flee") }), z.object({ op: z.literal("skip") }),
  ]) }),
  z.object({ type: z.literal("end_day"), campaign: id }),
  z.object({ type: z.literal("downtime"), campaign: id, activity: z.enum(DOWNTIME) }),
  z.object({ type: z.literal("catch_up"), campaign: id }),
  z.object({ type: z.literal("ooc"), campaign: id, body: z.string().trim().min(1).max(1000) }),
  z.object({ type: z.literal("seen"), campaign: id }),
  z.object({ type: z.literal("level_up"), campaign: id, picks: LevelInput }),
  z.object({ type: z.literal("retire"), campaign: id }),
  z.object({ type: z.literal("edit_campaign"), campaign: id, name: z.string().trim().min(1, "Name the campaign.").max(60), premise: z.string().trim().max(1500), pace: z.enum(["calm", "balanced", "adventurous"]).default("balanced") }),
  z.object({ type: z.literal("delete_campaign"), campaign: id, confirm: z.string() }),
]);
export type Action = z.infer<typeof Action>;

async function campaignFor(db: Db, user: string, cid: string): Promise<Campaign> {
  const { data } = await db.from("campaign_members").select("campaigns(*)").eq("campaign_id", cid).eq("user_id", user).maybeSingle();
  const c = (data as unknown as { campaigns: Campaign } | null)?.campaigns;
  if (!c) throw new HttpError(404, "You're not in that campaign.");
  return c;
}
async function myCharacter(db: Db, user: string, cid: string): Promise<Character> {
  const { data } = await db.from("characters").select("*").eq("campaign_id", cid).eq("owner_id", user).eq("retired", false).maybeSingle();
  if (!data) throw new HttpError(400, "Create your character first.");
  return data as Character;
}
const alive = (c: Character) => { if (c.dead) throw new HttpError(400, `${c.name} has died.`); };
const unlocked = (c: Campaign) => {
  if (c.turn_lock && Date.parse(c.turn_locked_at!) > Date.now() - 240_000) throw new HttpError(409, "The DM is in the middle of a turn. Try again in a moment.");
};
async function sceneFor(db: Db, user: string, sid: string) {
  const { data: scene } = await db.from("scenes").select("*").eq("id", sid).maybeSingle();
  if (!scene) throw new HttpError(404, "That scene doesn't exist.");
  const s = scene as Scene;
  const campaign = await campaignFor(db, user, s.campaign_id);
  const me = await myCharacter(db, user, s.campaign_id);
  const members = must(await db.from("scene_members").select("*").eq("scene_id", sid).is("left_at", null)) as SceneMember[];
  return { scene: s, campaign, me, members, mine: members.find((m) => m.character_id === me.id) };
}
const activeScene = async (db: Db, c: Character) => {
  const { data } = await db.from("scene_members").select("scene_id").eq("character_id", c.id).is("left_at", null).maybeSingle();
  return (data as { scene_id: string } | null)?.scene_id;
};
async function notFighting(db: Db, c: Character) {
  const sid = await activeScene(db, c);
  if (sid && (must(await db.from("scenes").select("combat").eq("id", sid).single()) as Scene).combat) throw new HttpError(409, "Finish the fight first.");
}
async function closeIfEmpty(db: Db, sid: string) {
  const left = must(await db.from("scene_members").select("id").eq("scene_id", sid).is("left_at", null));
  if (!left.length) must(await db.from("scenes").update({ status: "closed" }).eq("id", sid).select("id"));
}
async function finishDay(db: Db, c: Character, downtime: string | null) {
  must(await db.from("characters").update({ day_done: true, day_done_at: new Date().toISOString(), downtime, minute: LAST_MINUTE }).eq("id", c.id).select("id"));
  return must(await db.rpc("try_advance_day", { p_campaign: c.campaign_id })) as boolean;
}

export async function handle(user: string, a: Action): Promise<Record<string, unknown>> {
  const db = admin();
  switch (a.type) {
    case "create_campaign": {
      const join_code = randomBytes(5).toString("hex");
      const c = must(await db.from("campaigns").insert({ name: a.name, premise: a.premise, pace: a.pace, join_code, created_by: user }).select().single()) as Campaign;
      must(await db.from("campaign_members").insert({ campaign_id: c.id, user_id: user }).select());
      return { id: c.id };
    }
    case "join_campaign": {
      const { data } = await db.from("campaigns").select("id").eq("join_code", a.code.toLowerCase()).maybeSingle();
      if (!data) throw new HttpError(404, "No campaign has that code.");
      must(await db.from("campaign_members").upsert({ campaign_id: data.id, user_id: user }, { ignoreDuplicates: true, onConflict: "campaign_id,user_id" }).select());
      return { id: data.id };
    }
    case "create_character": {
      const c = await campaignFor(db, user, a.campaign);
      const mine = await db.from("characters").select("id,dead").eq("campaign_id", c.id).eq("owner_id", user).eq("retired", false).maybeSingle();
      if (mine.data) throw new HttpError(409, "You already have a character here.");
      const names = must(await db.from("characters").select("name").eq("campaign_id", c.id)) as { name: string }[];
      if (names.some((n) => n.name.toLowerCase() === a.input.name.toLowerCase())) throw new HttpError(409, "Someone here already uses that name.");
      let built;
      try { built = buildCharacter(a.input); } catch (e) { throw new HttpError(400, (e as Error).message); }
      const ch = must(await db.from("characters").insert({ ...built.character, campaign_id: c.id, owner_id: user }).select("id").single()) as { id: string };
      const ins = await db.from("items").insert(built.items.map((i) => ({ ...i, campaign_id: c.id, character_id: ch.id })));
      if (ins.error) { await db.from("characters").delete().eq("id", ch.id); throw new Error(ins.error.message); }
      return { id: ch.id };
    }
    case "equip": {
      const { data } = await db.from("items").select("*").eq("id", a.item).maybeSingle();
      if (!data) throw new HttpError(404, "You don't have that item.");
      const item = data as Item;
      const c = await campaignFor(db, user, item.campaign_id); unlocked(c);
      const me = await myCharacter(db, user, c.id);
      if (item.character_id !== me.id) throw new HttpError(403, "That isn't yours.");
      const e = EQUIPMENT.find((x) => x.index === item.srd);
      if (e?.ac && e.index !== "shield") { const sid = await activeScene(db, me); if (sid && (must(await db.from("scenes").select("combat").eq("id", sid).single()) as Scene).combat) throw new HttpError(400, "There's no time to change armor in a fight."); }
      if (a.equipped && e?.ac) {
        // One suit of armor and one shield at a time.
        const worn = must(await db.from("items").select("id,srd").eq("character_id", me.id).eq("equipped", true)) as { id: string; srd: string | null }[];
        const clash = worn.filter((w) => { const x = EQUIPMENT.find((y) => y.index === w.srd); return x?.ac && (x.index === "shield") === (e.index === "shield"); });
        if (clash.length) must(await db.from("items").update({ equipped: false }).in("id", clash.map((x) => x.id)).select("id"));
      }
      must(await db.from("items").update({ equipped: a.equipped }).eq("id", item.id).select("id"));
      return { ok: true };
    }
    case "start_scene": {
      const c = await campaignFor(db, user, a.campaign);
      const me = await myCharacter(db, user, c.id); alive(me);
      if (me.day_done) throw new HttpError(400, "Your day is over. You can start something new once the next day opens.");
      if (await activeScene(db, me)) throw new HttpError(409, "Leave your current scene first.");
      const s = must(await db.from("scenes").insert({ campaign_id: c.id, title: a.title, day: c.day, minute: me.minute, status: a.together ? "gathering" : "active", open_to_join: a.together, created_by: user }).select().single()) as Scene;
      must(await db.from("scene_members").insert({ scene_id: s.id, campaign_id: c.id, character_id: me.id, user_id: user }).select("id"));
      if (!a.together) await runTurn(db, s.id, c.id, "opening");
      return { id: s.id };
    }
    case "begin_scene": {
      const { scene, mine } = await sceneFor(db, user, a.scene);
      if (!mine) throw new HttpError(403, "You're not in this scene.");
      const upd = must(await db.from("scenes").update({ status: "active" }).eq("id", scene.id).eq("status", "gathering").select("id"));
      if (!upd.length) throw new HttpError(409, "This scene has already begun.");
      await runTurn(db, scene.id, scene.campaign_id, "opening");
      return { ok: true };
    }
    case "join_scene": {
      const { scene, campaign, me, mine } = await sceneFor(db, user, a.scene); alive(me);
      if (mine) return { ok: true };
      if (!scene.open_to_join || scene.status === "closed") throw new HttpError(403, "That scene isn't open.");
      if (me.day_done) throw new HttpError(400, "Your day is over.");
      if (scene.combat) throw new HttpError(409, "There's a fight going on there. You can join when it's over.");
      if (await activeScene(db, me)) throw new HttpError(409, "Leave your current scene first.");
      if (scene.day !== campaign.day) throw new HttpError(409, "That scene is on another day.");
      if (scene.status === "gathering") {
        // Before it begins, the scene starts at whichever clock is later.
        const minute = Math.max(scene.minute, me.minute);
        must(await db.from("scenes").update({ minute }).eq("id", scene.id).select("id"));
        must(await db.from("characters").update({ minute }).eq("id", me.id).select("id"));
      } else {
        unlocked(campaign);
        if (me.minute > scene.minute) throw new HttpError(409, "Your clock is ahead of this scene. You can join once it catches up.");
        must(await db.from("characters").update({ minute: scene.minute }).eq("id", me.id).select("id"));
      }
      must(await db.from("scene_members").insert({ scene_id: scene.id, campaign_id: campaign.id, character_id: me.id, user_id: user }).select("id"));
      must(await db.from("messages").insert({ scene_id: scene.id, campaign_id: campaign.id, kind: "system", character_id: me.id, body: `${me.name} joins the scene.` }).select("id"));
      if (scene.status === "active") await runTurn(db, scene.id, campaign.id, "arrival");
      return { ok: true };
    }
    case "leave_scene": {
      const { scene, campaign, me, mine } = await sceneFor(db, user, a.scene); unlocked(campaign);
      if (!mine) return { ok: true };
      if (scene.combat && !me.dead) throw new HttpError(400, "You can't walk out of a fight. Get to the edge of the map and flee.");
      if (me.hp <= 0 && !me.dead) throw new HttpError(400, `${me.name} is down and can't leave.`);
      must(await db.from("messages").insert({ scene_id: scene.id, campaign_id: campaign.id, kind: "system", character_id: me.id, body: `${me.name} leaves the scene.` }).select("id"));
      must(await db.from("scene_members").update({ left_at: new Date(Date.now() + 1000).toISOString() }).eq("id", mine.id).select("id"));
      await closeIfEmpty(db, scene.id);
      return { ok: true };
    }
    case "say": case "pass": {
      const { scene, campaign, me, mine } = await sceneFor(db, user, a.scene); alive(me);
      if (!mine) throw new HttpError(403, "You're not in this scene.");
      if (scene.status !== "active") throw new HttpError(400, "This scene hasn't begun.");
      if (campaign.turn_scene === scene.id) unlocked(campaign);
      if (scene.combat) {
        if (a.type === "pass") throw new HttpError(400, "Use End turn during a fight.");
        if (scene.combat.order[scene.combat.idx]?.id !== me.id) throw new HttpError(409, "It isn't your turn yet.");
      }
      if (mine.ready) throw new HttpError(409, "You've already acted. Wait for the others.");
      // Flip ready first so a double click can't act twice.
      const won = must(await db.from("scene_members").update({ ready: true }).eq("id", mine.id).eq("ready", false).select("id"));
      if (!won.length) throw new HttpError(409, "You've already acted.");
      must(await db.from("messages").insert({ scene_id: scene.id, campaign_id: campaign.id, kind: a.type === "say" ? "player" : "pass", character_id: me.id, body: a.type === "say" ? a.body : "" }).select("id"));
      must(await db.from("characters").update({ last_seen_at: new Date().toISOString() }).eq("id", me.id).select("id"));
      if (scene.combat) await runTurn(db, scene.id, campaign.id, "improvise");
      else if (await everyoneReady(db, scene.id)) await runTurn(db, scene.id, campaign.id, "reply");
      return { ok: true };
    }
    case "run": {
      // Retry after a failure, or carry on when the other player has gone quiet.
      const { scene, campaign, mine, members } = await sceneFor(db, user, a.scene);
      if (!mine) throw new HttpError(403, "You're not in this scene.");
      if (scene.status !== "active") throw new HttpError(400, "This scene hasn't begun.");
      const { count } = await db.from("messages").select("id", { count: "exact", head: true }).eq("scene_id", scene.id).eq("kind", "dm");
      if (!count) { await runTurn(db, scene.id, campaign.id, "opening"); return { ok: true }; }
      if (scene.combat) { if (!mine.ready) throw new HttpError(400, "Take your turn with the buttons."); await runTurn(db, scene.id, campaign.id, "improvise"); return { ok: true }; }
      if (!(await everyoneReady(db, scene.id))) {
        if (!mine.ready) throw new HttpError(400, "Act or hold back first.");
        const since = Date.parse(scene.last_dm_at ?? scene.created_at);
        if (Date.now() - since < 600_000) throw new HttpError(400, "Give the other player ten minutes before carrying on.");
        const absent = members.filter((m) => !m.ready);
        must(await db.from("messages").insert(absent.map((m) => ({ scene_id: scene.id, campaign_id: campaign.id, kind: "pass", character_id: m.character_id }))).select("id"));
      }
      await runTurn(db, scene.id, campaign.id, "reply");
      return { ok: true };
    }
    case "fight": {
      const { scene, campaign, me, mine } = await sceneFor(db, user, a.scene);
      if (!mine) throw new HttpError(403, "You're not in this scene.");
      if (!scene.combat) throw new HttpError(409, "The fight is already over.");
      unlocked(campaign);
      await runFight(db, scene.id, campaign.id, me.id, a.do);
      return { ok: true };
    }
    case "end_day": {
      const c = await campaignFor(db, user, a.campaign); unlocked(c);
      const me = await myCharacter(db, user, c.id); alive(me);
      if (me.day_done) throw new HttpError(400, "Your day is already over.");
      await notFighting(db, me);
      if (me.hp <= 0) throw new HttpError(400, `${me.name} is down. Sort that out first.`);
      return { advanced: await finishDay(db, me, null) };
    }
    case "downtime": {
      const c = await campaignFor(db, user, a.campaign); unlocked(c);
      const me = await myCharacter(db, user, c.id); alive(me);
      if (me.day_done) throw new HttpError(400, "Your day is already over.");
      if (await activeScene(db, me)) throw new HttpError(409, "Leave your current scene first.");
      let note = "spent the day resting";
      if (a.activity === "work") {
        const cp = rollDice("1d6+4").total * 10;
        must(await db.from("characters").update({ cp: me.cp + cp }).eq("id", me.id).select("id"));
        note = `worked odd jobs and earned ${cp / 10} sp`;
      } else if (a.activity === "train") {
        must(await db.from("characters").update({ inspiration: true }).eq("id", me.id).select("id"));
        note = "trained all day and gained Heroic Inspiration";
      } else if (a.activity === "craft") {
        const cp = rollDice("1d4+2").total * 10;
        must(await db.from("items").insert({ campaign_id: c.id, character_id: me.id, name: "Handmade goods", description: `Sellable work from day ${c.day}.`, value_cp: cp }).select("id"));
        note = `made goods worth about ${cp / 10} sp`;
      }
      must(await db.from("facts").insert({ campaign_id: c.id, kind: "event", name: `${me.name}'s day ${c.day}`, body: `${me.name} ${note}.`, witnesses: me.name, day: c.day, minute: LAST_MINUTE }).select("id"));
      must(await db.from("journal").upsert({ campaign_id: c.id, character_id: me.id, user_id: user, kind: "note", name: `Day ${c.day}`, body: `You ${note}.`, day: c.day }, { onConflict: "character_id,kind,name" }).select("id"));
      return { advanced: await finishDay(db, me, a.activity), note };
    }
    case "catch_up": {
      const c = await campaignFor(db, user, a.campaign); unlocked(c);
      const me = await myCharacter(db, user, c.id);
      if (!me.day_done || !me.day_done_at) throw new HttpError(400, "Finish your own day first.");
      const ready = Date.parse(me.day_done_at) + c.catch_up_days * 86_400_000;
      if (Date.now() < ready) throw new HttpError(400, `You can move on after ${c.catch_up_days} days of waiting.`);
      const late = must(await db.from("characters").select("*").eq("campaign_id", c.id).eq("day_done", false).eq("dead", false)) as Character[];
      // A fight can't hold the other player hostage: it breaks off.
      for (const o of late) { const sid = await activeScene(db, o); if (sid) must(await db.from("scenes").update({ combat: null }).eq("id", sid).select("id")); }
      must(await db.from("characters").update({ day_done: true, day_done_at: new Date().toISOString(), downtime: "rest", minute: LAST_MINUTE }).eq("campaign_id", c.id).eq("day_done", false).eq("dead", false).select("id"));
      return { advanced: must(await db.rpc("try_advance_day", { p_campaign: c.id })) };
    }
    case "ooc": {
      const c = await campaignFor(db, user, a.campaign);
      must(await db.from("ooc_messages").insert({ campaign_id: c.id, user_id: user, body: a.body }).select("id"));
      return { ok: true };
    }
    case "level_up": {
      const c = await campaignFor(db, user, a.campaign); unlocked(c);
      const me = await myCharacter(db, user, c.id); alive(me);
      await notFighting(db, me);
      let result;
      try { result = applyLevel(me, a.picks, cryptoRng); } catch (e) { throw new HttpError(400, (e as { issues?: unknown }).issues ? "Some choices are incomplete." : (e as Error).message); }
      const { hpGain, ...fields } = result;
      // Guarded by the old level, so a double click can't level twice.
      const done = must(await db.from("characters").update(fields).eq("id", me.id).eq("level", me.level).select("id"));
      if (!done.length) throw new HttpError(409, "You've already leveled up.");
      const sid = await activeScene(db, me);
      if (sid) must(await db.from("messages").insert({ scene_id: sid, campaign_id: c.id, kind: "system", character_id: me.id, body: `${me.name} reaches level ${fields.level}.` }).select("id"));
      return { ok: true, hpGain };
    }
    case "retire": {
      const c = await campaignFor(db, user, a.campaign); unlocked(c);
      const me = await myCharacter(db, user, c.id);
      if (!me.dead) throw new HttpError(400, "You can only replace a character who has died.");
      const sid = await activeScene(db, me);
      if (sid) { must(await db.from("scene_members").update({ left_at: new Date().toISOString() }).eq("character_id", me.id).is("left_at", null).select("id")); await closeIfEmpty(db, sid); }
      must(await db.from("characters").update({ retired: true }).eq("id", me.id).select("id"));
      return { ok: true };
    }
    case "edit_campaign": {
      const c = await campaignFor(db, user, a.campaign);
      if (c.created_by !== user) throw new HttpError(403, "Only the person who started the campaign can edit it.");
      must(await db.from("campaigns").update({ name: a.name, premise: a.premise, pace: a.pace }).eq("id", c.id).select("id"));
      return { ok: true };
    }
    case "delete_campaign": {
      const c = await campaignFor(db, user, a.campaign);
      if (c.created_by !== user) throw new HttpError(403, "Only the person who started the campaign can delete it.");
      if (a.confirm.trim() !== c.name) throw new HttpError(400, "Type the campaign's name exactly to delete it.");
      must(await db.from("campaigns").delete().eq("id", c.id).select("id"));
      return { ok: true };
    }
    case "seen": {
      await campaignFor(db, user, a.campaign);
      must(await db.from("characters").update({ last_seen_at: new Date().toISOString() }).eq("campaign_id", a.campaign).eq("owner_id", user).select("id"));
      return { ok: true };
    }
  }
}
