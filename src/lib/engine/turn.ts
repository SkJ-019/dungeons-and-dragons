import { z } from "zod";
import { armorInfo, attacks, formatCp, formatTime, mod, profBonus, saveMod, skillMod, spellStats, XP_FOR_LEVEL } from "./character";
import { type Adv, combineAdv, cryptoRng, rollD20, rollDice, type Rng } from "./dice";
import { ABILITIES, type Ability, ABILITY_NAMES, EQUIPMENT, FEATS, FEATURES, find, SKILLS, SPELLS, titleCase } from "./srd";
import type { Art, Campaign, Character, Fact, Item, JournalEntry, Message, Met, Npc, RollData, Scene } from "./types";
import { Fight } from "./combat";
import { SETTINGS } from "./grid";
import { ART_HARVEST, CREATURES, xpForCr } from "./world";
import monstersJson from "@/data/srd/monsters.json";

type Monster = { index: string; name: string; size: string; type: string; cr: number; xp: number; ac: number; hp: number; speed: Record<string, string>; str: number; dex: number; con: number; int: number; wis: number; cha: number; traits: { name: string; desc: string }[]; actions: { name: string; desc: string }[] };
const MONSTERS = monstersJson as unknown as Monster[];
export const LAST_MINUTE = 1439;

export interface GameState { campaign: Campaign; scene: Scene; characters: Character[]; items: Item[]; npcs: Npc[]; lastId: number; art?: Art[]; usedArt?: string[]; met?: Met[] }

const ability = z.enum(["str", "dex", "con", "int", "wis", "cha"]);
const adv = z.enum(["none", "advantage", "disadvantage"]).default("none");
const who = z.string().min(1).describe("Exact name of a character in the scene or a saved NPC");
const pc = z.string().min(1).describe("Exact name of a player character in the scene");
const text = (max: number) => z.string().trim().min(1).max(max);

/** `now` tools must be answered before the DM can narrate; the rest are bookkeeping. */
export const TOOLS = {
  roll_check: { now: true, desc: "Ability or skill check for a player character.", schema: z.object({ character: pc, skill: z.string().optional().describe("Skill like stealth or sleight-of-hand; omit for a raw ability check"), ability: ability.optional(), dc: z.number().int().min(1).max(40), advantage: adv, reason: text(200) }) },
  roll_save: { now: true, desc: "Saving throw for a player character or NPC.", schema: z.object({ target: who, ability, dc: z.number().int().min(1).max(40), npc_bonus: z.number().int().min(-5).max(20).optional(), advantage: adv, reason: text(200) }) },
  player_attack: { now: true, desc: "A player character attacks an NPC with a weapon they carry, an unarmed strike, or an attack-roll spell. Rolls to hit and, for weapons, rolls and applies damage. For spells give damage dice.", schema: z.object({ character: pc, attack: z.string().describe("Weapon name, 'Unarmed strike', or a known attack spell"), target: who, advantage: adv, extra_damage: z.string().optional().describe("Extra dice from a feature the player used, like 1d6"), spell_damage: z.string().optional() }) },
  npc_attack: { now: true, desc: "An NPC attacks a player character or NPC. Rolls and applies damage.", schema: z.object({ npc: who, target: who, attack: text(60), bonus: z.number().int().min(-5).max(20), damage: text(30), damage_type: text(20), advantage: adv }) },
  cast_spell: { now: true, desc: "A player character casts a spell they know. Spends the slot and returns the spell text. Follow with attack, save and damage tools as needed.", schema: z.object({ character: pc, spell: z.string(), slot: z.number().int().min(0).max(9).describe("0 for cantrips"), ritual: z.boolean().default(false), free_use: z.boolean().default(false).describe("True to use the Magic Initiate free cast") }) },
  roll_dice: { now: true, desc: "Any other roll: initiative, random tables, healing, NPC checks.", schema: z.object({ who: text(60), dice: text(30), reason: text(200) }) },
  death_save: { now: true, desc: "Death saving throw for a player character at 0 HP.", schema: z.object({ character: pc }) },
  lookup: { now: true, desc: "Look up 2024 rules text. Use sparingly.", schema: z.object({ kind: z.enum(["spell", "monster", "item", "feature"]), name: z.string() }) },
  apply_damage: { now: true, desc: "Damage from traps, spells, falls and so on. Not for attacks, which apply their own damage.", schema: z.object({ target: who, dice: text(30), type: text(20), half: z.boolean().default(false), reason: text(120) }) },
  heal: { now: true, desc: "Restore hit points.", schema: z.object({ target: who, dice: text(30), reason: text(120) }) },
  harvest: { now: true, desc: "A character takes useful parts from a defeated creature. Rolls Survival and hands over whatever it yields.", schema: z.object({ character: pc, creature: text(60) }) },
  use_feature: { now: true, desc: "Spend uses of a limited feature listed on the sheet.", schema: z.object({ character: pc, feature: z.string(), amount: z.number().int().min(1).max(100).default(1) }) },
  short_rest: { now: true, desc: "One-hour short rest, only when the player chose it. Spends the hit dice they asked for.", schema: z.object({ character: pc, hit_dice: z.number().int().min(0).max(20) }) },
  start_combat: { now: true, desc: "Start a fight on the battle grid. Save every enemy with save_npc first. Code then runs initiative, positions, enemy turns and all combat dice.", schema: z.object({ setting: z.enum(SETTINGS as [string, ...string[]]), distance: z.enum(["close", "near", "far"]).default("near"), enemies: z.array(z.object({ name: text(60), shown_as: z.string().trim().max(60).optional().describe("What the players call them, if they don't know the name"), tactic: z.enum(["brute", "skirmisher", "ranged", "pack", "coward"]).default("brute") })).min(1).max(10), allies: z.array(z.object({ name: text(60) })).max(4).optional().describe("Saved NPCs fighting beside the players"), surprised: z.enum(["players", "enemies", "nobody"]).default("nobody"), deadly: z.boolean().default(false).describe("True only if the players knowingly picked a fight far beyond them"), reason: text(200) }) },
  end_combat: { now: true, desc: "Stop a fight early: a surrender, a truce, a collapse, an interruption.", schema: z.object({ outcome: text(200) }) },
  spend_action: { now: true, desc: "During a fight, use up part of a character's turn for something they described.", schema: z.object({ character: pc, what: z.enum(["action", "bonus action", "reaction"]) }) },
  move_token: { now: false, desc: "During a fight, move someone on the grid (pushed, teleported, climbed).", schema: z.object({ name: who, x: z.number().int().min(0).max(30), y: z.number().int().min(0).max(30) }) },
  set_condition: { now: false, desc: "Add or remove a condition.", schema: z.object({ target: who, condition: text(40), active: z.boolean() }) },
  advance_time: { now: false, desc: "Move the scene clock forward. It can't pass the end of the day.", schema: z.object({ minutes: z.number().int().min(1).max(1439) }) },
  give_item: { now: false, desc: "Give an item to a player character.", schema: z.object({ character: pc, name: text(80), qty: z.number().int().min(1).max(1000).default(1), description: z.string().max(500).default(""), value_cp: z.number().int().min(0).optional() }) },
  remove_item: { now: false, desc: "Take away, consume or sell an item.", schema: z.object({ character: pc, name: text(80), qty: z.number().int().min(1).default(1) }) },
  change_money: { now: false, desc: "Add or spend money in copper pieces (1 gp = 100 cp). Negative spends.", schema: z.object({ character: pc, cp: z.number().int(), reason: text(120) }) },
  award_xp: { now: false, desc: "Award experience to one character.", schema: z.object({ character: pc, amount: z.number().int().min(1).max(5000), reason: text(120) }) },
  grant_inspiration: { now: false, desc: "Grant Heroic Inspiration.", schema: z.object({ character: pc }) },
  save_npc: { now: false, desc: "Create or update an NPC so they stay consistent. Set srd to a COMMON CREATURES slug or a rulebook creature for its stats.", schema: z.object({ name: text(60), description: z.string().max(600).optional(), secret: z.string().max(600).optional(), attitude: z.string().max(300).optional(), knows: z.string().max(400).optional().describe("Everything this NPC actually knows about the player characters: names they heard, what they saw. Replace the whole text when it changes."), location: z.string().max(120).optional(), srd: z.string().optional(), art: z.string().optional().describe("Slug from the ART LIBRARY, to give them a face"), ac: z.number().int().min(1).max(30).optional(), max_hp: z.number().int().min(1).max(1000).optional() }) },
  show_npc: { now: false, desc: "Show an NPC's picture the first time the characters see them. Use shown_as when they don't know the name yet, like 'the hooded rider'.", schema: z.object({ name: text(60), shown_as: z.string().trim().max(60).optional() }) },
  record_fact: { now: false, desc: "Record something true about the world that must stay consistent: an event, place, faction, deal, promise or secret.", schema: z.object({ kind: z.enum(["event", "place", "faction", "promise", "secret", "lore"]), name: text(80), body: text(800) }) },
  write_journal: { now: false, desc: "Add or update what a player character knows: a person, place, quest or note. Only what they have perceived.", schema: z.object({ character: pc, kind: z.enum(["person", "place", "quest", "note"]), name: text(80), body: text(600) }) },
  set_scene: { now: false, desc: "Update the scene title or location when it changes.", schema: z.object({ title: text(80).optional(), location: text(120).optional() }) },
} as const;
export type ToolName = keyof typeof TOOLS;
type Args<T extends ToolName> = z.output<(typeof TOOLS)[T]["schema"]>;
type NewMessage = { kind: Message["kind"]; character_id?: string | null; body: string; data?: RollData | Record<string, unknown> };

/** Whole-word, case-sensitive, so a name that's also an ordinary word doesn't match by accident. */
const names = (text: string, name: string) => new RegExp(`(?<!\\p{L})${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\p{L})`, "u").test(text);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** One DM turn. Works on copies; nothing is saved until the caller commits `changes()`. */
export class Turn {
  readonly s: GameState;
  readonly messages: NewMessage[] = [];
  readonly facts: Fact[] = [];
  readonly journal: JournalEntry[] = [];
  /** How many bookkeeping calls succeeded this turn. */
  filed = 0;
  /** Set when a fight ends, so the DM can narrate what follows. */
  fightOver: { result: string; rounds: number; fled: string[]; enemies: string[] } | null = null;
  private met: Met[];
  private newMet: Met[] = [];
  private deleted = new Set<string>();
  private dirtyItems = new Set<string>();
  private dirtyNpcs = new Set<string>();

  constructor(state: GameState, readonly rng: Rng = cryptoRng) { this.s = structuredClone(state); this.met = [...(this.s.met ?? [])]; }

  /** Runs one tool call. Bad input comes back as an error the model can correct. */
  call(name: string, raw: unknown): { ok: boolean; result: unknown } {
    const tool = TOOLS[name as ToolName];
    if (!tool) return { ok: false, result: { error: `No tool called ${name}` } };
    const parsed = tool.schema.safeParse(raw ?? {});
    if (!parsed.success) return { ok: false, result: { error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") } };
    try {
      const fn = (this as unknown as Record<string, (a: unknown) => unknown>)[`t_${name}`];
      if (this.s.scene.combat) {
        if (["npc_attack", "short_rest", "advance_time", "harvest", "start_combat"].includes(name)) throw new Error(name === "npc_attack" ? "Enemies act on their own turns; code runs them." : "Not during a fight.");
        // Casting on the DM's say-so still costs the caster their action.
        if (name === "cast_spell") { const a = parsed.data as Args<"cast_spell">; const sp = find(SPELLS, a.spell); new Fight(this).spend(this.pc(a.character).id, /bonus/i.test(sp?.time ?? "") ? "bonus action" : /reaction/i.test(sp?.time ?? "") ? "reaction" : "action"); }
      }
      this.payFor(name);
      const result = fn.call(this, parsed.data) ?? { done: true };
      if (this.s.scene.combat) new Fight(this).sync();
      if (!tool.now) this.filed++;
      return { ok: true, result };
    } catch (e) { return { ok: false, result: { error: (e as Error).message } }; }
  }

  changes() {
    return {
      campaign_id: this.s.campaign.id, scene_id: this.s.scene.id, last_id: this.s.lastId,
      characters: this.s.characters, items: this.s.items.filter((i) => this.dirtyItems.has(i.id)), items_deleted: [...this.deleted],
      npcs: this.s.npcs.filter((n) => this.dirtyNpcs.has(n.id)), met: this.newMet, facts: this.facts, journal: this.journal, messages: this.messages,
      scene: { title: this.s.scene.title, location: this.s.scene.location, minute: this.s.scene.minute, combat: this.s.scene.combat ?? null },
    };
  }

  pc(name: string): Character {
    const c = this.s.characters.find((x) => same(x.name, name));
    if (!c) throw new Error(`"${name}" isn't a player character in this scene. Present: ${this.s.characters.map((x) => x.name).join(", ")}`);
    if (c.dead) throw new Error(`${c.name} is dead.`);
    return c;
  }
  target(name: string): { c: Character; n?: undefined } | { n: Npc; c?: undefined } {
    const c = this.s.characters.find((x) => same(x.name, name));
    if (c) return { c };
    const n = this.s.npcs.find((x) => same(x.name, name));
    if (n) return { n };
    throw new Error(`Nobody called "${name}" is saved. Use save_npc first.`);
  }
  private conscious(c: Character) { if (c.hp <= 0) throw new Error(`${c.name} is at 0 HP and can't act.`); }
  log(data: RollData, character_id: string | null = null) { this.messages.push({ kind: "roll", character_id, body: "", data }); }
  note(body: string, character_id: string | null = null) { this.messages.push({ kind: "system", character_id, body }); }
  myItems(c: Character) { return this.s.items.filter((i) => i.character_id === c.id); }
  private d20Adv(c: Character, a: Adv, kind: "check" | "attack" | "save", ab?: Ability): Adv {
    const list: Adv[] = [a];
    const has = (x: string) => c.conditions.includes(x);
    if (has("poisoned") && kind !== "save") list.push("disadvantage");
    if (has("frightened") && kind !== "save") list.push("disadvantage");
    if (kind === "attack" && (has("prone") || has("blinded") || has("restrained"))) list.push("disadvantage");
    if (kind === "attack" && has("invisible")) list.push("advantage");
    if (kind === "save" && ab === "dex" && has("restrained")) list.push("disadvantage");
    if (armorInfo(c, this.s.items).untrained && (ab === "str" || ab === "dex")) list.push("disadvantage");
    return combineAdv(...list);
  }

  /** What the players call someone: their name in this fight, the name they were introduced by, or their own. */
  knownAs(n: Npc): string {
    return this.s.scene.combat?.order.find((o) => o.id === n.id)?.name ?? this.met.find((m) => m.npc_id === n.id && this.s.characters.some((c) => c.id === m.character_id))?.shown_as ?? n.name;
  }
  touch(n: Npc) { this.dirtyNpcs.add(n.id); }
  returnItem(d: Item) {
    const have = this.s.items.find((i) => i.character_id === d.character_id && i.name === d.name);
    if (have) { have.qty += d.qty; this.dirtyItems.add(have.id); }
    else { this.s.items.push({ ...d }); this.deleted.delete(d.id); this.dirtyItems.add(d.id); }
  }
  private paid = false;
  /** In a fight, anything the DM resolves for the current player costs their action, whether or not the DM remembered to say so. */
  private payFor(name: string) {
    const c = this.s.scene.combat;
    if (!c || c.idx < 0 || this.paid) return;
    if (["spend_action", "cast_spell", "player_attack"].includes(name)) { this.paid = true; return; }
    if (!["roll_check", "roll_save", "apply_damage", "set_condition", "move_token", "heal", "roll_dice"].includes(name)) return;
    if (c.now.action) c.now.action = false;
    else if (c.now.bonus) c.now.bonus = false;
    else throw new Error("They have no action left this turn, so nothing they try can have an effect. Narrate briefly that the moment is too rushed; talking is still fine.");
    this.paid = true;
  }
  // ---- fights ------------------------------------------------------------
  t_start_combat(a: Args<"start_combat">) {
    const f = Fight.start(this, { ...a, setting: a.setting as never });
    return { started: true, fight: f.describe(), note: "Narrate the moment the fight breaks out, in a short paragraph. Don't narrate anyone attacking yet: code runs the turns from here." };
  }
  t_end_combat(a: Args<"end_combat">) {
    if (!this.s.scene.combat) throw new Error("There's no fight going on.");
    new Fight(this).finish(a.outcome);
    return { ended: true };
  }
  t_spend_action(a: Args<"spend_action">) {
    if (!this.s.scene.combat) throw new Error("There's no fight going on.");
    new Fight(this).spend(this.pc(a.character).id, a.what);
  }
  t_move_token(a: Args<"move_token">) {
    if (!this.s.scene.combat) throw new Error("There's no fight going on.");
    new Fight(this).place(a.name, a.x, a.y);
  }

  // ---- rolls -------------------------------------------------------------
  t_roll_check(a: Args<"roll_check">) {
    const c = this.pc(a.character); this.conscious(c);
    const skill = a.skill?.toLowerCase().trim().replace(/\s+/g, "-");
    if (skill && !(skill in SKILLS)) throw new Error(`Unknown skill "${a.skill}"`);
    const ab = a.ability ?? (skill ? SKILLS[skill] : undefined);
    if (!ab) throw new Error("Give a skill or an ability.");
    const abMod = mod(c.abilities[ab]);
    const p = skill ? skillMod(c, skill) - mod(c.abilities[SKILLS[skill]]) : 0;
    let ad = this.d20Adv(c, a.advantage, "check", ab);
    if (skill === "stealth" && armorInfo(c, this.s.items).stealthDis) ad = combineAdv(ad, "disadvantage");
    const r = rollD20(abMod + p, ad, this.rng);
    const success = r.total >= a.dc;
    this.log({ label: `${skill ? titleCase(skill) : ABILITY_NAMES[ab]} check`, who: c.name, rolls: r.rolls, adv: ad, parts: [{ label: ABILITY_NAMES[ab], value: abMod }, ...(p ? [{ label: "Proficiency", value: p }] : [])], total: r.total, vs: { label: "DC", value: a.dc }, outcome: success ? "Success" : "Failure", good: success, note: a.reason }, c.id);
    return { natural: r.natural, total: r.total, dc: a.dc, success, margin: r.total - a.dc };
  }
  t_roll_save(a: Args<"roll_save">) {
    const { c, n } = this.target(a.target);
    const m = c ? saveMod(c, a.ability) : a.npc_bonus ?? this.npcMod(n!, a.ability);
    const ad = c ? this.d20Adv(c, a.advantage, "save", a.ability) : a.advantage;
    const autoFail = (c ?? n!).conditions.some((x) => ["paralyzed", "stunned", "unconscious", "petrified"].includes(x)) && (a.ability === "str" || a.ability === "dex");
    const r = rollD20(m, ad, this.rng);
    const success = !autoFail && r.total >= a.dc;
    this.log({ label: `${ABILITY_NAMES[a.ability]} save`, who: c ? c.name : this.knownAs(n!), rolls: r.rolls, adv: ad, parts: [{ label: "Bonus", value: m }], total: r.total, vs: { label: "DC", value: a.dc }, outcome: success ? "Success" : autoFail ? "Fails automatically" : "Failure", good: c ? success : !success, note: a.reason }, c?.id);
    return { total: r.total, success };
  }
  private npcMod(n: Npc, a: Ability) { const base = CREATURES.find((x) => x.slug === n.srd)?.base ?? n.srd; const m = MONSTERS.find((x) => x.index === base); return m ? mod(m[a]) : 0; }

  t_player_attack(a: Args<"player_attack">) {
    const c = this.pc(a.character); this.conscious(c);
    if (this.s.scene.combat && !c.spells.some((i) => same(SPELLS.find((s) => s.index === i)!.name, a.attack))) {
      // In a fight the grid decides range, cover and how many attacks are left.
      const f = new Fight(this), o = f.find(a.target);
      f.act(c.id, { op: "attack", weapon: a.attack, target: o.id });
      return { resolved: true, see: this.messages.slice(-3).map((m) => (m.data as RollData | undefined)?.outcome ?? m.body) };
    }
    const { n } = this.target(a.target);
    if (!n) throw new Error("player_attack only targets NPCs. Characters attacking each other need both players' consent.");
    if (n.dead) throw new Error(`${n.name} is already dead.`);
    const spell = c.spells.map((i) => SPELLS.find((s) => s.index === i)!).find((s) => same(s.name, a.attack));
    let bonus: number, damage: string, type: string, name: string, ab: Ability = "dex";
    if (spell) {
      const st = spellStats(c);
      if (!spell.attack || !st) throw new Error(`${spell.name} doesn't use an attack roll.`);
      if (!a.spell_damage) throw new Error("Give spell_damage for a spell attack.");
      bonus = st.attack; damage = a.spell_damage; type = "spell"; name = spell.name; ab = "int";
    } else {
      const w = attacks(c, this.s.items).find((x) => same(x.name, a.attack));
      if (!w) throw new Error(`${c.name} has no "${a.attack}". Available: ${attacks(c, this.s.items).map((x) => x.name).join(", ")}`);
      const item = this.myItems(c).find((i) => same(i.name, w.name));
      const e = EQUIPMENT.find((x) => x.index === item?.srd);
      if (e?.props.includes("ammunition")) this.spendAmmo(c, e.index);
      bonus = w.bonus; damage = w.damage; type = w.type; name = w.name;
    }
    let ad = this.d20Adv(c, a.advantage, "attack", ab);
    if (n.conditions.some((x) => ["blinded", "paralyzed", "petrified", "restrained", "stunned", "unconscious"].includes(x))) ad = combineAdv(ad, "advantage");
    const r = rollD20(bonus, ad, this.rng);
    const critOn = !spell && c.choices.subclass === "champion" ? 19 : 20;
    const crit = r.natural >= critOn, hit = crit || (r.natural !== 1 && r.total >= n.ac);
    this.log({ label: `${name} attack`, who: c.name, rolls: r.rolls, adv: ad, parts: [{ label: "Bonus", value: bonus }], total: r.total, vs: { label: `${this.knownAs(n)}'s AC`, value: n.ac }, outcome: crit ? "Critical hit" : hit ? "Hit" : "Miss", good: hit }, c.id);
    if (!hit) return { hit: false };
    const d = rollDice(damage + (a.extra_damage ? `+${a.extra_damage}` : ""), this.rng, crit);
    this.log({ label: `${name} damage`, who: c.name, rolls: d.rolls, parts: [{ label: d.expr, value: d.total }], total: Math.max(0, d.total), note: type }, c.id);
    return { hit: true, crit, damage: Math.max(0, d.total), ...this.hurtNpc(n, d.total) };
  }
  spendAmmo(c: Character, weapon: string) {
    const want = weapon.includes("bow") && !weapon.includes("crossbow") ? "arrow" : weapon.includes("crossbow") ? "bolt" : weapon.includes("sling") ? "bullet" : "needle";
    const ammo = this.myItems(c).find((i) => i.name.toLowerCase().includes(want));
    if (!ammo) throw new Error(`${c.name} has no ammunition for that.`);
    this.takeItem(ammo, 1);
  }
  t_npc_attack(a: Args<"npc_attack">) {
    const atk = this.target(a.npc).n;
    if (!atk) throw new Error("npc_attack needs an NPC attacker. You never act for a player character.");
    if (atk.dead || atk.hp <= 0) throw new Error(`${atk.name} is down.`);
    const { c, n } = this.target(a.target);
    const t = (c ?? n)!;
    const ac = c ? armorInfo(c, this.s.items).ac : n!.ac;
    let ad: Adv = a.advantage;
    if (t.conditions.some((x) => ["blinded", "paralyzed", "petrified", "restrained", "stunned", "unconscious"].includes(x))) ad = combineAdv(ad, "advantage");
    if (atk.conditions.some((x) => ["blinded", "frightened", "poisoned", "prone", "restrained"].includes(x))) ad = combineAdv(ad, "disadvantage");
    const r = rollD20(a.bonus, ad, this.rng);
    const crit = r.natural === 20, hit = crit || (r.natural !== 1 && r.total >= ac);
    this.log({ label: `${a.attack} attack`, who: this.knownAs(atk), rolls: r.rolls, adv: ad, parts: [{ label: "Bonus", value: a.bonus }], total: r.total, vs: { label: `${c ? c.name : this.knownAs(n!)}'s AC`, value: ac }, outcome: crit ? "Critical hit" : hit ? "Hit" : "Miss", good: c ? !hit : undefined });
    if (!hit) return { hit: false };
    const d = rollDice(a.damage, this.rng, crit);
    const total = Math.max(0, d.total);
    this.log({ label: `${a.attack} damage`, who: this.knownAs(atk), rolls: d.rolls, parts: [{ label: d.expr, value: total }], total, note: a.damage_type, good: c ? false : undefined });
    return { hit: true, crit, damage: total, ...(c ? this.hurtPc(c, total, crit) : this.hurtNpc(n!, total)) };
  }
  t_roll_dice(a: Args<"roll_dice">) {
    const d = rollDice(a.dice, this.rng);
    this.log({ label: a.reason, who: a.who, rolls: d.rolls, parts: [{ label: d.expr, value: d.total }], total: d.total });
    return { rolls: d.rolls, total: d.total };
  }
  t_death_save(a: Args<"death_save">) {
    const c = this.pc(a.character);
    if (c.hp > 0) throw new Error(`${c.name} isn't at 0 HP.`);
    if (c.conditions.includes("stable")) throw new Error(`${c.name} is stable.`);
    const n = this.rng(20), good = n >= 10;
    if (n === 20) { c.hp = 1; c.death_saves = { s: 0, f: 0 }; this.cond(c, "unconscious", false); }
    else if (good) c.death_saves.s++; else c.death_saves.f += n === 1 ? 2 : 1;
    let outcome = good ? `Success ${c.death_saves.s} of 3` : `Failure ${Math.min(3, c.death_saves.f)} of 3`;
    if (n === 20) outcome = "Back up with 1 HP";
    if (c.death_saves.s >= 3) { this.cond(c, "stable", true); c.death_saves = { s: 0, f: 0 }; outcome = "Stable"; }
    if (c.death_saves.f >= 3) { c.dead = true; outcome = "Dead"; }
    this.log({ label: "Death save", who: c.name, rolls: [n], parts: [], total: n, vs: { label: "DC", value: 10 }, outcome, good }, c.id);
    return { roll: n, outcome };
  }

  // ---- hit points --------------------------------------------------------
  cond(t: Character | Npc, k: string, on: boolean) {
    t.conditions = t.conditions.filter((x) => x !== k);
    if (on) t.conditions.push(k);
  }
  hurtPc(c: Character, amount: number, crit = false) {
    let left = amount;
    const soak = Math.min(c.temp_hp, left); c.temp_hp -= soak; left -= soak;
    if (c.hp === 0 && left > 0) {
      this.cond(c, "stable", false);
      c.death_saves.f += crit ? 2 : 1;
      if (left >= c.max_hp || c.death_saves.f >= 3) c.dead = true;
    } else if (left > 0) {
      const over = left - c.hp;
      c.hp = Math.max(0, c.hp - left);
      if (c.hp === 0) {
        const relentless = c.uses["Relentless Endurance"];
        if (over >= c.max_hp) c.dead = true;
        else if (relentless && relentless.used < relentless.max) { relentless.used++; c.hp = 1; this.note(`${c.name} refuses to fall: Relentless Endurance leaves them at 1 HP.`, c.id); }
        else { this.cond(c, "unconscious", true); this.cond(c, "prone", true); c.death_saves = { s: 0, f: 0 }; }
        if (c.hp === 0) c.concentration = null;
      }
    }
    const out: Record<string, unknown> = { target_hp: `${c.hp}/${c.max_hp}`, down: c.hp === 0, dead: c.dead };
    if (c.concentration && amount > 0) {
      const dc = Math.min(30, Math.max(10, Math.floor(amount / 2)));
      const r = this.t_roll_save({ target: c.name, ability: "con", dc, advantage: "none", reason: `Keep concentrating on ${c.concentration}` });
      if (!r.success) { out.lost_concentration = c.concentration; c.concentration = null; }
    }
    if (c.dead) this.note(`${c.name} has died.`, c.id);
    return out;
  }
  hurtNpc(n: Npc, amount: number) {
    n.hp = Math.max(0, n.hp - Math.max(0, amount));
    this.dirtyNpcs.add(n.id);
    if (n.hp > 0 || n.dead) return { npc_hp: `${n.hp}/${n.max_hp}`, defeated: n.dead };
    n.dead = true;
    const alive = this.s.characters.filter((c) => !c.dead), each = alive.length ? Math.floor(this.xpOf(n) / alive.length) : 0;
    if (each) { for (const c of alive) c.xp += each; this.note(`${this.knownAs(n)} is defeated. ${alive.map((c) => c.name).join(" and ")} ${alive.length > 1 ? "each gain" : "gains"} ${each} XP.`); }
    return { npc_hp: `0/${n.max_hp}`, defeated: true, xp_already_awarded: each, ...(this.harvestOf(n).length ? { can_be_harvested: true } : {}) };
  }
  t_apply_damage(a: Args<"apply_damage">) {
    const { c, n } = this.target(a.target);
    const d = rollDice(a.dice, this.rng);
    const amount = Math.max(0, a.half ? Math.floor(d.total / 2) : d.total);
    this.log({ label: `${a.reason}`, who: c ? c.name : this.knownAs(n!), rolls: d.rolls, parts: [{ label: d.expr, value: d.total }], total: amount, note: `${a.type} damage${a.half ? ", halved" : ""}`, good: c ? false : undefined }, c?.id);
    return { damage: amount, ...(c ? this.hurtPc(c, amount) : this.hurtNpc(n!, amount)) };
  }
  t_heal(a: Args<"heal">) {
    const { c, n } = this.target(a.target);
    const t = (c ?? n)!;
    if (t.dead) throw new Error(`${t.name} is dead and can't be healed.`);
    const d = rollDice(a.dice, this.rng);
    t.hp = Math.min(t.max_hp, t.hp + Math.max(0, d.total));
    if (c && c.hp > 0) { c.death_saves = { s: 0, f: 0 }; this.cond(c, "unconscious", false); this.cond(c, "stable", false); }
    if (n) this.dirtyNpcs.add(n.id);
    this.log({ label: a.reason, who: t.name, rolls: d.rolls, parts: [{ label: d.expr, value: d.total }], total: d.total, note: "healing", good: true }, c?.id);
    return { hp: `${t.hp}/${t.max_hp}` };
  }
  t_set_condition(a: Args<"set_condition">) {
    const { c, n } = this.target(a.target);
    this.cond((c ?? n)!, a.condition.toLowerCase(), a.active);
    if (n) this.dirtyNpcs.add(n.id);
  }

  // ---- resources ---------------------------------------------------------
  t_cast_spell(a: Args<"cast_spell">) {
    const c = this.pc(a.character); this.conscious(c);
    const sp = find(SPELLS, a.spell);
    if (!sp || !c.spells.includes(sp.index)) throw new Error(`${c.name} doesn't know ${a.spell}. Known: ${c.spells.map(titleCase).join(", ") || "none"}`);
    if (sp.level > 0 && !(a.ritual && sp.ritual)) {
      if (a.free_use) {
        const u = c.uses["Magic Initiate spell"];
        if (!u || u.used >= u.max) throw new Error("No free cast left.");
        u.used++;
      } else {
        if (a.slot < sp.level) throw new Error(`${sp.name} needs a level ${sp.level} slot or higher.`);
        const slot = c.slots[String(a.slot)];
        if (!slot || slot.used >= slot.max) throw new Error(`${c.name} has no level ${a.slot} slots left.`);
        slot.used++;
      }
    }
    if (sp.concentration) c.concentration = sp.name;
    const st = spellStats(c);
    this.note(`${c.name} casts ${sp.name}${sp.level && !a.free_use && !(a.ritual && sp.ritual) ? ` using a level ${a.slot} slot` : ""}.`, c.id);
    return { spell: sp.name, range: sp.range, duration: sp.duration, attack_bonus: st?.attack, save_dc: st?.dc, text: sp.desc, at_higher_levels: sp.higher };
  }
  t_use_feature(a: Args<"use_feature">) {
    const c = this.pc(a.character);
    const k = Object.keys(c.uses).find((x) => same(x, a.feature));
    if (!k) throw new Error(`${c.name} has no limited feature "${a.feature}". Available: ${Object.keys(c.uses).join(", ") || "none"}`);
    const u = c.uses[k];
    if (u.used + a.amount > u.max) throw new Error(`${k}: only ${u.max - u.used} left.`);
    u.used += a.amount;
    this.note(`${c.name} uses ${k} (${u.max - u.used} of ${u.max} left).`, c.id);
    return { left: u.max - u.used };
  }
  t_short_rest(a: Args<"short_rest">) {
    const c = this.pc(a.character); this.conscious(c);
    if (a.hit_dice > c.hit_dice_left) throw new Error(`${c.name} has ${c.hit_dice_left} hit dice left.`);
    let healed = 0;
    if (a.hit_dice > 0) {
      const con = mod(c.abilities.con), d = rollDice(`${a.hit_dice}d${c.hit_die}`, this.rng);
      healed = d.rolls.reduce((t, r) => t + Math.max(1, r + con), 0);
      c.hit_dice_left -= a.hit_dice;
      this.log({ label: "Short rest", who: c.name, rolls: d.rolls, parts: [{ label: "Con each", value: con }], total: healed, note: "healing", good: true }, c.id);
    }
    c.hp = Math.min(c.max_hp, c.hp + healed);
    for (const u of Object.values(c.uses)) if (u.reset === "short") u.used = 0;
    for (const k of ["Second Wind", "Rage", "Channel Divinity", "Wild Shape"]) if (c.uses[k]) c.uses[k].used = Math.max(0, c.uses[k].used - 1);
    if (c.class === "warlock") for (const s of Object.values(c.slots)) s.used = 0;
    this.move(60);
    return { hp: `${c.hp}/${c.max_hp}`, time: formatTime(this.s.scene.minute) };
  }

  // ---- time, items, money ------------------------------------------------
  move(minutes: number) {
    const to = Math.min(LAST_MINUTE, this.s.scene.minute + minutes);
    const clamped = this.s.scene.minute + minutes > LAST_MINUTE;
    this.s.scene.minute = to;
    for (const c of this.s.characters) c.minute = Math.max(c.minute, to);
    return clamped;
  }
  t_advance_time(a: Args<"advance_time">) {
    const clamped = this.move(a.minutes);
    return { time: formatTime(this.s.scene.minute), ...(clamped ? { note: "The day has ended. The next day opens once both players finish this one." } : {}) };
  }
  t_give_item(a: Args<"give_item">) {
    const c = this.pc(a.character), e = find(EQUIPMENT, a.name);
    const have = this.myItems(c).find((i) => same(i.name, e?.name ?? a.name) && (!a.description || i.description === a.description));
    if (have) { have.qty += a.qty; this.dirtyItems.add(have.id); }
    else {
      const it: Item = { id: crypto.randomUUID(), campaign_id: c.campaign_id, character_id: c.id, srd: e?.index ?? null, name: e?.name ?? a.name, description: a.description, qty: a.qty, weight: e?.weight ?? 0, value_cp: a.value_cp ?? e?.cp ?? 0, equipped: false };
      this.s.items.push(it); this.dirtyItems.add(it.id);
    }
    this.note(`${c.name} receives ${a.qty > 1 ? `${a.qty} × ` : ""}${e?.name ?? a.name}.`, c.id);
  }
  takeItem(it: Item, qty: number) {
    it.qty -= qty;
    if (it.qty <= 0) { this.s.items = this.s.items.filter((x) => x.id !== it.id); this.dirtyItems.delete(it.id); this.deleted.add(it.id); }
    else this.dirtyItems.add(it.id);
  }
  t_remove_item(a: Args<"remove_item">) {
    const c = this.pc(a.character);
    const it = this.myItems(c).find((i) => same(i.name, a.name));
    if (!it || it.qty < a.qty) throw new Error(`${c.name} has ${it?.qty ?? 0} of "${a.name}".`);
    this.takeItem(it, a.qty);
    this.note(`${c.name} no longer has ${a.qty > 1 ? `${a.qty} × ` : ""}${it.name}.`, c.id);
  }
  t_change_money(a: Args<"change_money">) {
    const c = this.pc(a.character);
    if (c.cp + a.cp < 0) throw new Error(`${c.name} only has ${formatCp(c.cp)}.`);
    c.cp += a.cp;
    this.note(`${c.name} ${a.cp < 0 ? "pays" : "gains"} ${formatCp(Math.abs(a.cp))} (${a.reason}).`, c.id);
    return { purse: formatCp(c.cp) };
  }
  t_award_xp(a: Args<"award_xp">) {
    const c = this.pc(a.character);
    c.xp += a.amount;
    this.note(`${c.name} gains ${a.amount} XP (${a.reason}).`, c.id);
    return { xp: c.xp, level_up_ready: c.xp >= (XP_FOR_LEVEL[c.level + 1] ?? Infinity) };
  }
  t_grant_inspiration(a: Args<"grant_inspiration">) { const c = this.pc(a.character); c.inspiration = true; this.note(`${c.name} gains Heroic Inspiration.`, c.id); }

  // ---- world memory ------------------------------------------------------
  private artOf(n: Npc) { return this.s.art?.find((x) => x.id === n.art_id); }
  crOf(n: Npc): number { return this.artOf(n)?.cr ?? CREATURES.find((x) => x.slug === n.srd)?.cr ?? MONSTERS.find((x) => x.index === n.srd)?.cr ?? 0.125; }
  private xpOf(n: Npc): number {
    const cr = this.artOf(n)?.cr ?? CREATURES.find((x) => x.slug === n.srd)?.cr;
    return cr != null ? xpForCr(cr) : MONSTERS.find((x) => x.index === n.srd)?.xp ?? 0;
  }
  private harvestOf(n: Npc) { return ART_HARVEST[this.artOf(n)?.slug ?? ""] ?? CREATURES.find((x) => x.slug === n.srd)?.harvest ?? []; }
  t_harvest(a: Args<"harvest">) {
    const c = this.pc(a.character); this.conscious(c);
    const n = this.target(a.creature).n;
    if (!n || !n.dead) throw new Error("Only a defeated creature can be harvested.");
    if (n.conditions.includes("harvested")) throw new Error(`${n.name} has already been harvested.`);
    const parts = this.harvestOf(n);
    if (!parts.length) throw new Error(`${n.name} has nothing useful to take.`);
    const r = this.t_roll_check({ character: c.name, skill: "survival", ability: undefined, dc: 10, advantage: "none", reason: `Taking parts from ${this.knownAs(n)}` });
    // A poor job still gets the first, easiest part.
    const got = (r.success ? parts : parts.slice(0, 1)).map((p) => ({ ...p, qty: rollDice(p.dice, this.rng).total }));
    for (const g of got) {
      const have = this.myItems(c).find((i) => same(i.name, g.name));
      if (have) { have.qty += g.qty; this.dirtyItems.add(have.id); }
      else { const it: Item = { id: crypto.randomUUID(), campaign_id: c.campaign_id, character_id: c.id, srd: null, name: g.name, description: `Harvested. Sells for about ${formatCp(g.cp)} each.`, qty: g.qty, weight: 0.5, value_cp: g.cp, equipped: false }; this.s.items.push(it); this.dirtyItems.add(it.id); }
    }
    n.conditions.push("harvested"); this.dirtyNpcs.add(n.id);
    this.move(10);
    this.note(`${c.name} collects ${got.map((g) => (g.qty > 1 ? `${g.qty} × ${g.name}` : g.name)).join(", ")}.`, c.id);
    return { collected: got.map((g) => ({ name: g.name, qty: g.qty, worth: formatCp(g.cp) })), success: r.success };
  }
  t_save_npc(a: Args<"save_npc">) {
    if (this.s.characters.some((c) => same(c.name, a.name))) throw new Error("That's a player character's name.");
    let n = this.s.npcs.find((x) => same(x.name, a.name));
    let art: Art | undefined;
    if (a.art && !n?.art_id) {
      art = this.s.art?.find((x) => x.slug === a.art);
      if (!art) throw new Error(`No art called "${a.art}" in the library.`);
      if (art.mode === "specific" && (this.s.usedArt?.includes(art.id) || this.s.npcs.some((x) => x.art_id === art!.id))) throw new Error(`${art.name} is already in this campaign. Use them under that name.`);
    }
    const srd = a.srd ?? art?.srd;
    const beast = a.srd && !art ? CREATURES.find((x) => same(x.slug, a.srd!) || same(x.name, a.srd!)) : undefined;
    const m = srd && !beast ? find(MONSTERS, srd) : undefined;
    if (beast && !n && !a.description) a = { ...a, description: beast.look };
    // Library entries arrive with their own look and history; the DM's extra notes go on top.
    if (art && !n) a = { ...a, description: a.description || art.look, secret: [art.lore, art.loot && `Carries: ${art.loot}`, a.secret].filter(Boolean).join(" ") };
    if (!n) {
      n = { id: crypto.randomUUID(), name: a.name, description: "", secret: "", attitude: "", location: "", srd: beast?.slug ?? m?.index ?? null, art_id: art?.id ?? null, ac: art?.ac ?? beast?.ac ?? a.ac ?? m?.ac ?? 10, hp: 0, max_hp: art?.max_hp ?? beast?.hp ?? a.max_hp ?? m?.hp ?? 4, conditions: [], dead: false };
      n.hp = n.max_hp;
      this.s.npcs.push(n);
    } else {
      if (art) n.art_id = art.id;
      if (a.ac) n.ac = a.ac;
      if (a.max_hp) { n.max_hp = a.max_hp; n.hp = Math.min(n.hp, a.max_hp); }
    }
    for (const k of ["description", "secret", "attitude", "location", "knows"] as const) if (a[k] !== undefined) n[k] = a[k]!;
    this.dirtyNpcs.add(n.id);
    return { saved: n.name, ac: n.ac, hp: `${n.hp}/${n.max_hp}`, ...(art?.look ? { who: art.look, secret: art.lore } : {}), ...(art?.actions.length ? { actions: art.actions } : beast ? { actions: beast.actions } : m ? { actions: m.actions } : {}) };
  }
  t_show_npc(a: Args<"show_npc">) {
    const n = this.s.npcs.find((x) => same(x.name, a.name));
    if (!n) throw new Error(`Nobody called "${a.name}" is saved. Use save_npc first.`);
    if (!n.art_id) return { note: "They have no picture." };
    const shown_as = a.shown_as || n.name;
    const fresh = this.s.characters.filter((c) => !this.met.some((x) => x.character_id === c.id && x.npc_id === n.id));
    // Someone already met keeps their entry; learning the real name updates it.
    const renamed = this.s.characters.filter((c) => this.met.some((x) => x.character_id === c.id && x.npc_id === n.id && x.shown_as !== shown_as));
    for (const c of [...fresh, ...renamed]) {
      const row: Met = { character_id: c.id, npc_id: n.id, user_id: c.owner_id, shown_as, day: this.s.scene.day };
      this.met = [...this.met.filter((x) => !(x.character_id === c.id && x.npc_id === n.id)), row];
      this.newMet = [...this.newMet.filter((x) => !(x.character_id === c.id && x.npc_id === n.id)), row];
    }
    if (fresh.length) this.messages.push({ kind: "system", body: "", data: { npc: n.id, name: shown_as } });
  }
  /** Saves any library character the DM named in the narration but forgot to save. */
  saveNamed(narration: string) {
    for (const a of this.s.art ?? []) {
      if (a.mode !== "specific" || a.name.length < 4 || !names(narration, a.name)) continue;
      if (this.s.usedArt?.includes(a.id) || this.s.npcs.some((n) => n.art_id === a.id)) continue;
      this.call("save_npc", { name: a.name, art: a.slug, location: this.s.scene.location || undefined });
    }
  }
  /** Shows anyone the DM named in the narration but forgot to show. */
  showNamed(narration: string) {
    for (const n of this.s.npcs) {
      if (!n.art_id || !names(narration, n.name)) continue;
      if (this.s.characters.some((c) => !this.met.some((x) => x.character_id === c.id && x.npc_id === n.id))) this.t_show_npc({ name: n.name });
    }
  }
  t_record_fact(a: Args<"record_fact">) {
    this.facts.push({ ...a, witnesses: this.s.characters.map((c) => c.name).join(", "), day: this.s.scene.day, minute: this.s.scene.minute });
  }
  t_write_journal(a: Args<"write_journal">) {
    const c = this.pc(a.character);
    const i = this.journal.findIndex((j) => j.character_id === c.id && j.kind === a.kind && j.name === a.name);
    if (i >= 0) this.journal.splice(i, 1);
    this.journal.push({ character_id: c.id, user_id: c.owner_id, kind: a.kind, name: a.name, body: a.body, day: this.s.scene.day });
  }
  t_set_scene(a: Args<"set_scene">) {
    if (a.title) this.s.scene.title = a.title;
    if (a.location) this.s.scene.location = a.location;
  }
  t_lookup(a: Args<"lookup">) {
    if (a.kind === "spell") { const s = find(SPELLS, a.name); if (s) return { name: s.name, level: s.level, range: s.range, duration: s.duration, text: s.desc, higher: s.higher }; }
    if (a.kind === "monster") { const b = CREATURES.find((x) => same(x.slug, a.name) || same(x.name, a.name)); if (b) return b; const m = find(MONSTERS, a.name); if (m) return m; }
    if (a.kind === "item") { const e = find(EQUIPMENT, a.name); if (e) return { ...e, price: formatCp(e.cp) }; }
    if (a.kind === "feature") { const f = find(FEATURES, a.name) ?? find(FEATS, a.name); if (f) return { name: f.name, text: f.desc }; }
    throw new Error(`Nothing called "${a.name}" in the rules data.`);
  }
}

/** Ability modifiers and speed, from the creature's own or base stat block. */
export function baseStats(n: Npc): Record<Ability, number> & { speed: number } {
  const id = CREATURES.find((x) => x.slug === n.srd)?.base ?? n.srd, m = MONSTERS.find((x) => x.index === id);
  return Object.assign(Object.fromEntries(ABILITIES.map((a) => [a, m ? mod(m[a]) : 0])) as Record<Ability, number>, { speed: Math.max(10, parseInt(m?.speed.walk ?? "30") || 30) });
}

/** What an NPC can do in a fight, from the art library, the bestiary or the rulebook. */
export function actionsOf(n: Npc, art?: Art[]): { name: string; desc: string }[] {
  if (n.dead) return [];
  const a = art?.find((x) => x.id === n.art_id)?.actions;
  if (a?.length) return a;
  return CREATURES.find((x) => x.slug === n.srd)?.actions ?? MONSTERS.find((x) => x.index === n.srd)?.actions.map((x) => ({ name: x.name, desc: x.desc })) ?? [];
}

/** The character sheet as the DM sees it. */
export function sheetForDm(c: Character, items: Item[]): string {
  const ai = armorInfo(c, items), st = spellStats(c);
  const inv = items.filter((i) => i.character_id === c.id).map((i) => `${i.qty > 1 ? `${i.qty}x ` : ""}${i.name}${i.equipped ? " (equipped)" : ""}`).join(", ");
  return [
    `${c.name} (${c.choices.pronouns ?? "they/them"}): level ${c.level} ${titleCase(c.lineage ?? c.species)} ${titleCase(c.class)}, ${titleCase(c.background)}. XP ${c.xp}.`,
    `HP ${c.hp}/${c.max_hp}${c.temp_hp ? ` +${c.temp_hp} temp` : ""}, AC ${ai.ac}, speed ${c.speed}, proficiency +${profBonus(c.level)}, passive Perception ${10 + skillMod(c, "perception")}.`,
    `Abilities ${ABILITIES.map((a) => `${a} ${c.abilities[a]} (save ${saveMod(c, a) >= 0 ? "+" : ""}${saveMod(c, a)})`).join(", ")}.`,
    `Skills ${Object.keys(c.skills).map((s) => `${titleCase(s)} +${skillMod(c, s)}`).join(", ")}.`,
    `Attacks ${attacks(c, items).map((x) => `${x.name} ${x.bonus >= 0 ? "+" : ""}${x.bonus}, ${x.damage} ${x.type}`).join("; ")}.`,
    c.spells.length ? `Spells ${c.spells.map(titleCase).join(", ")}. Slots ${Object.entries(c.slots).map(([l, s]) => `L${l} ${s.max - s.used}/${s.max}`).join(", ") || "none"}.${st ? ` Attack +${st.attack}, DC ${st.dc}.` : ""}` : "",
    Object.keys(c.uses).length ? `Limited features ${Object.entries(c.uses).map(([k, u]) => `${k} ${u.max - u.used}/${u.max}`).join(", ")}.` : "",
    `Features ${c.features.map((f) => f.name).join(", ")}. Choices ${JSON.stringify(c.choices)}.`,
    `Wearing: ${items.filter((i) => i.character_id === c.id && i.equipped && EQUIPMENT.find((e) => e.index === i.srd)?.ac).map((i) => i.name).join(", ") || "ordinary clothes, no armor"}.`,
    `Carries ${inv || "nothing"}. Money ${formatCp(c.cp)}.`,
    c.conditions.length ? `Conditions ${c.conditions.join(", ")}.` : "", c.concentration ? `Concentrating on ${c.concentration}.` : "",
    c.hp === 0 ? `Death saves ${c.death_saves.s} success, ${c.death_saves.f} failure.` : "",
    c.day_done ? "Their day is over: quiet evening roleplay only, no travel, rests or new danger." : "",
    c.concept ? `Who they are: ${c.concept}` : "",
  ].filter(Boolean).join("\n");
}
