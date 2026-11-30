import { z } from "zod";
import {
  ABILITIES, type Ability, BACKGROUNDS, CLASSES, EQUIPMENT, FEATS, FEATURES, LEVELS, SKILLS, SPECIES, SPELLS, TRAITS, find, titleCase,
} from "./srd";
import type { Character, Item } from "./types";

export const mod = (score: number) => Math.floor((score - 10) / 2);
export const profBonus = (level: number) => 2 + Math.floor((level - 1) / 4);
export const XP_FOR_LEVEL = [0, 0, 300, 900, 2700, 6500, 14000, 23000, 34000, 48000, 64000];
export const STANDARD_ARRAY = [15, 14, 13, 12, 10, 8];
const POINT_COST: Record<number, number> = { 8: 0, 9: 1, 10: 2, 11: 3, 12: 4, 13: 5, 14: 7, 15: 9 };
export const pointCost = (scores: number[]) => scores.reduce((t, s) => t + (POINT_COST[s] ?? 99), 0);

export const CLASS_CHOICES: Record<string, { key: string; label: string; options: { value: string; label: string }[] }> = {
  fighter: { key: "fighting style", label: "Fighting style", options: ["archery", "defense", "great-weapon-fighting", "two-weapon-fighting"].map((v) => ({ value: v, label: titleCase(v) })) },
  cleric: { key: "divine order", label: "Divine order", options: [{ value: "protector", label: "Protector (heavy armor, martial weapons)" }, { value: "thaumaturge", label: "Thaumaturge (extra cantrip)" }] },
  druid: { key: "primal order", label: "Primal order", options: [{ value: "magician", label: "Magician (extra cantrip)" }, { value: "warden", label: "Warden (medium armor, martial weapons)" }] },
  warlock: { key: "invocation", label: "Eldritch invocation", options: ["armor-of-shadows", "eldritch-mind", "pact-of-the-blade", "pact-of-the-chain", "pact-of-the-tome"].map((v) => ({ value: v, label: titleCase(v) })) },
};
/** Elves and humans get an extra skill; the Skilled feat adds three more. */
export const bonusSkillCount = (species: string, originFeat?: string | null) =>
  (species === "elf" || species === "human" ? 1 : 0) + (species === "human" && originFeat === "skilled" ? 3 : 0);
export const ORIGIN_FEATS = FEATS.filter((f) => f.type === "origin");

export interface SpellAllowance { cantrips: number; level1: number; list: string; label: string; key: string }
/** Every group of spells the player must choose at level 1. */
export function spellAllowances(c: { class: string; background: string; classChoice?: string; originFeat?: string }): SpellAllowance[] {
  const out: SpellAllowance[] = [];
  const lv = LEVELS.find((l) => l.cls === c.class && l.level === 1)!;
  const extra = c.classChoice === "thaumaturge" || c.classChoice === "magician" ? 1 : 0;
  // A wizard's book holds six spells at level 1, four of them prepared; we list the whole book.
  const level1 = c.class === "wizard" ? 6 : lv.prepared;
  if (lv.cantrips + level1 > 0) out.push({ key: "class", list: c.class, cantrips: lv.cantrips + extra, level1, label: `${titleCase(c.class)} spells` });
  const bg = BACKGROUNDS.find((b) => b.index === c.background);
  if (bg?.feat === "magic-initiate") {
    const list = bg.index === "sage" ? "wizard" : "cleric";
    out.push({ key: "initiate", list, cantrips: 2, level1: 1, label: `Magic Initiate (${titleCase(list)})` });
  }
  if (c.originFeat === "magic-initiate") out.push({ key: "origin", list: "druid", cantrips: 2, level1: 1, label: "Magic Initiate (Druid)" });
  return out;
}

export const CharacterInput = z.object({
  name: z.string().trim().min(1).max(40),
  pronouns: z.string().trim().max(30).default(""),
  concept: z.string().trim().max(1500).default(""),
  species: z.string(), lineage: z.string().nullish(), class: z.string(), background: z.string(),
  scores: z.partialRecord(z.enum(["str", "dex", "con", "int", "wis", "cha"]), z.number().int().min(3).max(18)),
  boosts: z.partialRecord(z.enum(["str", "dex", "con", "int", "wis", "cha"]), z.number().int().min(0).max(2)),
  skills: z.array(z.string()),
  expertise: z.array(z.string()).default([]),
  bonusSkills: z.array(z.string()).default([]),
  classChoice: z.string().nullish(),
  originFeat: z.string().nullish(),
  classKit: z.number().int().min(0), bgKit: z.number().int().min(0),
  spells: z.record(z.string(), z.array(z.string())).default({}),
});
export type CharacterInput = z.input<typeof CharacterInput>;

type NewItem = Omit<Item, "id" | "campaign_id" | "character_id">;
export type NewCharacter = Omit<Character, "id" | "campaign_id" | "owner_id" | "minute" | "day_done" | "day_done_at" | "downtime" | "last_seen_at">;

/** Validates every choice against the 2024 rules; throws a readable error on the first problem. */
export function buildCharacter(raw: CharacterInput): { character: NewCharacter; items: NewItem[] } {
  const c = CharacterInput.parse(raw);
  const need = (ok: unknown, msg: string): void => { if (!ok) throw new Error(msg); };
  const sp = find(SPECIES, c.species), cl = find(CLASSES, c.class), bg = find(BACKGROUNDS, c.background);
  if (!sp || !cl || !bg) throw new Error("Choose a species, class and background.");

  const base = ABILITIES.map((a) => c.scores[a] ?? 0);
  const isArray = [...base].sort((a, b) => b - a).join() === STANDARD_ARRAY.join();
  need(isArray || (base.every((s) => s >= 8 && s <= 15) && pointCost(base) <= 27), "Ability scores must use the standard array or a 27-point buy.");
  const boosts = ABILITIES.map((a) => c.boosts[a] ?? 0);
  need(ABILITIES.every((a, i) => boosts[i] === 0 || bg.abilities.includes(a)), `${bg.name} can only raise ${bg.abilities.map((a) => a.toUpperCase()).join(", ")}.`);
  need(["2,1", "1,1,1"].includes(boosts.filter(Boolean).sort((a, b) => b - a).join()), "Raise one background ability by 2 and another by 1, or all three by 1.");
  const abilities = Object.fromEntries(ABILITIES.map((a, i) => [a, base[i] + boosts[i]])) as Record<Ability, number>;

  let lineage: string | null = null;
  const traitIds = [...sp.traits];
  if (sp.lineages.length) {
    const l = sp.lineages.find((x) => x.index === c.lineage);
    if (!l) throw new Error(`Choose a lineage for ${sp.name}.`);
    lineage = l.index; traitIds.push(...l.traits);
  }

  const bonusCount = bonusSkillCount(sp.index, c.originFeat);
  need(new Set(c.skills).size === c.skills.length && c.skills.length === cl.skillChoose, `Choose ${cl.skillChoose} class skills.`);
  need(c.skills.every((s) => cl.skillOptions.includes(s)), "A chosen skill isn't on the class list.");
  need(c.bonusSkills.length === bonusCount, `Choose ${bonusCount} bonus skill${bonusCount === 1 ? "" : "s"} for ${sp.name}.`);
  need(c.bonusSkills.every((s) => s in SKILLS), "Unknown bonus skill.");
  if (sp.index === "elf") need(c.bonusSkills.every((s) => ["insight", "perception", "survival"].includes(s)), "Elves choose Insight, Perception or Survival.");
  const all = [...c.skills, ...bg.skills, ...c.bonusSkills];
  need(new Set(all).size === all.length, "Two choices give the same skill. Pick a different one.");
  const skills: Record<string, "prof" | "expert"> = Object.fromEntries(all.map((s) => [s, "prof"]));
  if (cl.index === "rogue") {
    need(new Set(c.expertise).size === 2 && c.expertise.every((s) => skills[s]), "Choose 2 of your skills for Expertise.");
    c.expertise.forEach((s) => { skills[s] = "expert"; });
  } else need(c.expertise.length === 0, "Only rogues have Expertise at level 1.");

  const choice = CLASS_CHOICES[cl.index];
  if (choice) need(choice.options.some((o) => o.value === c.classChoice), `Choose a ${choice.label.toLowerCase()}.`);
  if (sp.index === "human") need(ORIGIN_FEATS.some((f) => f.index === c.originFeat && f.index !== bg.feat), "Humans choose a second origin feat, different from their background's.");

  const spells: string[] = [];
  for (const a of spellAllowances({ class: cl.index, background: bg.index, classChoice: choice ? c.classChoice ?? undefined : undefined, originFeat: sp.index === "human" ? c.originFeat ?? undefined : undefined })) {
    const picked = c.spells[a.key] ?? [];
    const got = picked.map((i) => SPELLS.find((s) => s.index === i && s.classes.includes(a.list)));
    need(got.every(Boolean), `${a.label}: a spell isn't on that list.`);
    need(new Set(picked).size === picked.length && got.filter((s) => s!.level === 0).length === a.cantrips && got.filter((s) => s!.level === 1).length === a.level1, `${a.label}: choose ${a.cantrips} cantrips and ${a.level1} level 1 spells.`);
    need(picked.every((p) => !spells.includes(p)), `${a.label}: you already know one of those spells.`);
    spells.push(...picked);
  }

  const lv = LEVELS.find((l) => l.cls === cl.index && l.level === 1)!;
  const proficiencies = [...cl.proficiencies, ...bg.tools];
  if (c.classChoice === "protector") proficiencies.push("Heavy armor", "Martial weapons");
  if (c.classChoice === "warden") proficiencies.push("Medium armor", "Martial weapons");

  const feats = [bg.feat, sp.index === "human" ? c.originFeat : null].filter(Boolean) as string[];
  const feature = (x: { name: string; desc: string } | undefined) => (x ? [{ name: x.name, desc: x.desc }] : []);
  const features = [
    ...traitIds.flatMap((t) => feature(TRAITS.find((x) => x.index === t))),
    ...lv.features.flatMap((f) => feature(FEATURES.find((x) => x.index === f))),
    ...feats.flatMap((f) => feature(FEATS.find((x) => x.index === f))),
  ];

  const uses: Character["uses"] = {};
  const pb = 2;
  if (cl.index === "barbarian") uses["Rage"] = { max: 2, used: 0, reset: "long" };
  if (cl.index === "bard") uses["Bardic Inspiration"] = { max: Math.max(1, mod(abilities.cha)), used: 0, reset: "long" };
  if (cl.index === "fighter") uses["Second Wind"] = { max: 2, used: 0, reset: "long" };
  if (cl.index === "paladin") uses["Lay On Hands (HP)"] = { max: 5, used: 0, reset: "long" };
  if (cl.index === "ranger") uses["Favored Enemy"] = { max: 2, used: 0, reset: "long" };
  if (cl.index === "sorcerer") uses["Innate Sorcery"] = { max: 2, used: 0, reset: "long" };
  if (cl.index === "wizard") uses["Arcane Recovery"] = { max: 1, used: 0, reset: "long" };
  if (sp.index === "orc") { uses["Adrenaline Rush"] = { max: pb, used: 0, reset: "short" }; uses["Relentless Endurance"] = { max: 1, used: 0, reset: "long" }; }
  if (sp.index === "dragonborn") uses["Breath Weapon"] = { max: pb, used: 0, reset: "long" };
  if (sp.index === "goliath") uses["Giant Ancestry"] = { max: pb, used: 0, reset: "long" };
  if (sp.index === "dwarf") uses["Stonecunning"] = { max: pb, used: 0, reset: "long" };
  if (bg.feat === "magic-initiate") uses["Magic Initiate spell"] = { max: 1, used: 0, reset: "long" };

  const ck = cl.bundles[c.classKit], bk = bg.bundles[c.bgKit];
  if (!ck || !bk) throw new Error("Choose your starting equipment.");
  const merged = new Map<string, NewItem>();
  for (const it of [...ck.items, ...bk.items]) {
    const e = EQUIPMENT.find((x) => x.index === it.index);
    const name = e?.name ?? it.name;
    const prev = merged.get(name);
    if (prev) prev.qty += it.qty;
    else merged.set(name, { srd: e?.index ?? null, name, description: "", qty: it.qty, weight: e?.weight ?? 0, value_cp: e?.cp ?? 0, equipped: false });
  }
  const items = [...merged.values()];
  const first = (pred: (e: (typeof EQUIPMENT)[number]) => boolean) => items.find((i) => { const e = EQUIPMENT.find((x) => x.index === i.srd); return e && pred(e); });
  const body = first((e) => !!e.ac && !e.cats.includes("shields") && e.index !== "shield");
  const shield = first((e) => e.index === "shield");
  const weapon = first((e) => !!e.damage);
  for (const i of [body, shield, weapon]) if (i) i.equipped = true;

  const max_hp = cl.hitDie + mod(abilities.con) + (sp.index === "dwarf" ? 1 : 0);
  const choices: Character["choices"] = { feats, pronouns: c.pronouns || "they/them" };
  if (choice && c.classChoice) choices[choice.key] = c.classChoice;

  return {
    items,
    character: {
      name: c.name, concept: c.concept, species: sp.index, lineage, class: cl.index, background: bg.index,
      level: 1, xp: 0, abilities, saves: cl.saves, skills, proficiencies, features, choices, spells,
      slots: Object.fromEntries(lv.slots.flatMap((n, i) => (n ? [[String(i + 1), { max: n, used: 0 }]] : []))),
      uses, conditions: [], death_saves: { s: 0, f: 0 }, hp: max_hp, max_hp, temp_hp: 0, hit_die: cl.hitDie, hit_dice_left: 1,
      speed: sp.speed, size: sp.size, cp: ck.cp + bk.cp, inspiration: sp.index === "human", concentration: null, dead: false,
    },
  };
}

export function skillMod(c: Character, skill: string): number {
  const p = profBonus(c.level), s = c.skills[skill];
  return mod(c.abilities[SKILLS[skill]]) + (s === "expert" ? p * 2 : s ? p : 0);
}
export const saveMod = (c: Character, a: Ability) => mod(c.abilities[a]) + (c.saves.includes(a) ? profBonus(c.level) : 0);
export const passivePerception = (c: Character) => 10 + skillMod(c, "perception");

const hasArmorProf = (c: Character, cats: string[]) => {
  const p = c.proficiencies.map((x) => x.toLowerCase());
  if (p.some((x) => x.includes("all armor"))) return true;
  return (["light", "medium", "heavy"] as const).some((k) => cats.includes(`${k}-armor`) && p.some((x) => x.includes(k) && x.includes("armor")));
};

const hasStyle = (c: Character, style: string) => [c.choices["fighting style"]].flat().includes(style);
const monkDie = (level: number) => (level >= 17 ? 12 : level >= 11 ? 10 : level >= 5 ? 8 : 6);

export interface ArmorInfo { ac: number; stealthDis: boolean; untrained: boolean }
export function armorInfo(c: Character, items: Item[]): ArmorInfo {
  const worn = items.filter((i) => i.character_id === c.id && i.equipped).map((i) => EQUIPMENT.find((e) => e.index === i.srd)).filter((e) => !!e);
  const armor = worn.find((e) => e.ac && e.index !== "shield");
  const shield = worn.some((e) => e.index === "shield") && c.proficiencies.some((p) => /shield/i.test(p));
  const dex = mod(c.abilities.dex);
  let ac: number;
  if (armor?.ac) {
    const cap = armor.cats.includes("heavy-armor") ? 0 : armor.cats.includes("medium-armor") ? 2 : Infinity;
    ac = armor.ac.base + (cap === 0 ? 0 : Math.min(dex, cap));
    if (hasStyle(c, "defense")) ac += 1;
  } else {
    ac = 10 + dex;
    if (c.class === "barbarian") ac = Math.max(ac, 10 + dex + mod(c.abilities.con));
    if (c.choices.subclass === "draconic-sorcery") ac = Math.max(ac, 10 + dex + mod(c.abilities.cha));
    if (c.class === "monk" && !shield) ac = Math.max(ac, 10 + dex + mod(c.abilities.wis));
  }
  return { ac: ac + (shield ? 2 : 0), stealthDis: !!armor?.stealthDis, untrained: !!armor && !hasArmorProf(c, armor.cats) };
}

export interface Attack { name: string; bonus: number; damage: string; type: string; range: string; ranged: boolean }
const plus = (n: number) => (n === 0 ? "" : n > 0 ? `+${n}` : `${n}`);
export function attacks(c: Character, items: Item[]): Attack[] {
  const p = profBonus(c.level), str = mod(c.abilities.str), dex = mod(c.abilities.dex);
  const profs = c.proficiencies.map((x) => x.toLowerCase());
  const out: Attack[] = items.filter((i) => i.character_id === c.id).flatMap((i) => {
    const e = EQUIPMENT.find((x) => x.index === i.srd);
    if (!e?.damage) return [];
    const ranged = e.cats.some((k) => k.includes("ranged"));
    const light = e.props.includes("light"), simple = e.cats.some((k) => k.startsWith("simple"));
    const monk = c.class === "monk" && !ranged && (simple || light);
    const a = ranged ? dex : e.props.includes("finesse") || monk ? Math.max(str, dex) : str;
    const proficient = profs.some((x) => x.includes("weapon") && ((simple && x.includes("simple")) || (!simple && x.includes("martial") && (!/light|finesse/.test(x) || light || (x.includes("finesse") && e.props.includes("finesse"))))));
    const style = ranged && hasStyle(c, "archery") ? 2 : 0;
    const bothHands = e.versatile && !items.some((x) => x.character_id === c.id && x.equipped && x.srd === "shield");
    return [{ name: i.name, bonus: a + (proficient ? p : 0) + style, damage: `${monk && Number(e.damage.split("d")[1]) < monkDie(c.level) ? `1d${monkDie(c.level)}` : bothHands ? e.versatile : e.damage}${plus(a)}`, type: e.damageType ?? "", range: e.range?.long ? `${e.range.normal}/${e.range.long} ft` : `${e.range?.normal ?? 5} ft`, ranged }];
  });
  const fist = c.class === "monk" ? Math.max(str, dex) : str;
  out.push({ name: "Unarmed strike", bonus: fist + p, damage: c.class === "monk" ? `1d${monkDie(c.level)}${plus(fist)}` : String(Math.max(1, 1 + fist)), type: "bludgeoning", range: "5 ft", ranged: false });
  return out;
}

export function spellStats(c: Character) {
  const a = CLASSES.find((x) => x.index === c.class)?.spellAbility ?? (c.spells.length ? (c.background === "sage" ? "int" : "wis") : null);
  if (!a) return null;
  const m = mod(c.abilities[a]) + profBonus(c.level);
  return { ability: a, attack: m, dc: 8 + m };
}

export const formatCp = (cp: number) => {
  const gp = Math.floor(cp / 100), sp = Math.floor((cp % 100) / 10), c = cp % 10;
  return [gp && `${gp} gp`, sp && `${sp} sp`, c && `${c} cp`].filter(Boolean).join(" ") || "0 gp";
};
export const formatTime = (m: number) => {
  const h = Math.floor(m / 60), mm = String(m % 60).padStart(2, "0");
  return `${((h + 11) % 12) + 1}:${mm} ${h < 12 ? "am" : "pm"}`;
};
