import { z } from "zod";
import { mod, profBonus, XP_FOR_LEVEL } from "./character";
import { ABILITIES, type Ability, CLASSES, FEATURES, LEVELS, SKILLS, SPELLS, titleCase } from "./srd";
import type { Character } from "./types";

export const MAX_LEVEL = 10;
const row = (cls: string, level: number) => LEVELS.find((l) => l.cls === cls && l.level === level)!;
const clean = (f: string) => f.replace(/^[a-z]+-/, "");
// The imported druid table has the wrong cantrip counts from level 7.
const cantripsAt = (cls: string, level: number) => (cls === "druid" ? (level >= 10 ? 4 : level >= 4 ? 3 : 2) : row(cls, level).cantrips);
export const maxSpellLevel = (cls: string, level: number) => row(cls, level).slots.reduce((m, n, i) => (n ? i + 1 : m), 0);

/** Spells a class or subclass always has ready; they don't use up a choice. */
const ALWAYS: Record<string, Record<number, string[]>> = {
  ranger: { 2: ["hunters-mark"] }, paladin: { 2: ["divine-smite"], 5: ["find-steed"] }, druid: { 2: ["speak-with-animals"] },
  "life-domain": { 3: ["aid", "bless", "cure-wounds", "lesser-restoration"], 5: ["mass-healing-word", "revivify"], 7: ["aura-of-life", "death-ward"], 9: ["greater-restoration", "mass-cure-wounds"] },
  "oath-of-devotion": { 3: ["protection-from-evil-and-good", "shield-of-faith"], 5: ["aid", "zone-of-truth"], 9: ["beacon-of-hope", "dispel-magic"] },
  "draconic-sorcery": { 3: ["alter-self", "chromatic-orb", "command", "dragons-breath"], 5: ["fear", "fly"], 7: ["arcane-eye", "charm-monster"], 9: ["legend-lore", "summon-dragon"] },
  "fiend-patron": { 3: ["burning-hands", "command", "scorching-ray", "suggestion"], 5: ["fireball", "stinking-cloud"], 7: ["fire-shield", "wall-of-fire"], 9: ["geas", "insect-plague"] },
};
const opts = (...v: string[]) => v.map((x) => ({ value: x, label: titleCase(x) }));
const STYLES = opts("archery", "defense", "great-weapon-fighting", "two-weapon-fighting");
const METAMAGIC = opts("careful-spell", "distant-spell", "empowered-spell", "extended-spell", "heightened-spell", "quickened-spell", "seeking-spell", "subtle-spell", "transmuted-spell", "twinned-spell");
const INVOCATIONS: [string, number, string?][] = [
  ["armor-of-shadows", 1], ["eldritch-mind", 1], ["pact-of-the-blade", 1], ["pact-of-the-chain", 1], ["pact-of-the-tome", 1],
  ["agonizing-blast", 2], ["devils-sight", 2], ["eldritch-spear", 2], ["fiendish-vigor", 2], ["mask-of-many-faces", 2], ["misty-visions", 2], ["otherworldly-leap", 2], ["repelling-blast", 2],
  ["ascendant-step", 5], ["eldritch-smite", 5, "pact-of-the-blade"], ["gaze-of-two-minds", 5], ["gift-of-the-depths", 5], ["investment-of-the-chain-master", 5, "pact-of-the-chain"], ["master-of-myriad-forms", 5], ["one-with-shadows", 5], ["thirsting-blade", 5, "pact-of-the-blade"],
  ["whispers-of-the-grave", 7],
];
export const SUBCLASS: Record<string, string> = Object.fromEntries(CLASSES.map((c) => [c.index, FEATURES.find((f) => f.cls === c.index && f.subclass)?.subclass ?? ""]));

const list = (c: Character, key: string): string[] => { const v = c.choices[key]; return Array.isArray(v) ? v : v ? [v] : []; };

export interface OptionPick { key: string; label: string; count: number; options: { value: string; label: string }[] }
export interface Needs {
  level: number; subclass: string | null; asi: boolean;
  options: OptionPick[];
  skills: { count: number; pool: string[] } | null;
  expertise: { count: number; pool: string[] } | null;
  spells: { key: string; label: string; count: number; cantrip: boolean; maxLevel: number; lists: string[]; school?: string }[];
  gains: { name: string; desc: string }[];
}

export const canLevel = (c: Character) => !c.dead && c.level < MAX_LEVEL && c.xp >= (XP_FOR_LEVEL[c.level + 1] ?? Infinity);

/** Everything the player must choose to reach the next level. */
export function levelNeeds(c: Character): Needs {
  const level = c.level + 1, r = row(c.class, level), feats = r.features.map(clean);
  const sub = level === 3 ? SUBCLASS[c.class] : (c.choices.subclass as string | undefined) ?? null;
  const options: OptionPick[] = [];
  const pick = (key: string, label: string, count: number, from: { value: string; label: string }[]) => {
    const have = list(c, key), left = from.filter((o) => !have.includes(o.value));
    if (count > 0) options.push({ key, label, count: Math.min(count, left.length), options: left });
  };
  if (level === 2 && (c.class === "paladin" || c.class === "ranger")) pick("fighting style", "Fighting style", 1, STYLES);
  if (sub === "champion" && level === 7) pick("fighting style", "Additional fighting style", 1, STYLES);
  if (c.class === "sorcerer" && feats.includes("metamagic")) pick("metamagic", "Metamagic", 2, METAMAGIC);
  if (c.class === "warlock") {
    const known = list(c, "invocation"), n = Number(r.spec?.eldritch_invocations ?? 0) - known.length;
    pick("invocation", "Eldritch invocations", n, INVOCATIONS.filter(([, lv, pre]) => lv <= level && (!pre || known.includes(pre))).map(([v]) => opts(v)[0]));
  }
  if (sub === "hunter" && level === 3) pick("hunter's prey", "Hunter's prey", 1, opts("colossus-slayer", "horde-breaker"));
  if (sub === "hunter" && level === 7) pick("defensive tactics", "Defensive tactics", 1, opts("escape-the-horde", "multiattack-defense"));
  if (c.class === "cleric" && feats.includes("blessed-strikes")) pick("blessed strikes", "Blessed strikes", 1, opts("divine-strike", "potent-spellcasting"));
  if (c.class === "druid" && feats.includes("elemental-fury")) pick("elemental fury", "Elemental fury", 1, opts("potent-spellcasting", "primal-strike"));
  if (sub === "draconic-sorcery" && level === 6) pick("elemental affinity", "Elemental affinity", 1, opts("acid", "cold", "fire", "lightning", "poison"));

  const trained = Object.keys(c.skills), untrained = Object.keys(SKILLS).filter((s) => !c.skills[s]);
  let skills: Needs["skills"] = null, expertise: Needs["expertise"] = null;
  if (c.class === "barbarian" && level === 3) skills = { count: 1, pool: CLASSES.find((x) => x.index === "barbarian")!.skillOptions.filter((s) => !c.skills[s]) };
  if (sub === "college-of-lore" && level === 3) skills = { count: 3, pool: untrained };
  const single = trained.filter((s) => c.skills[s] === "prof");
  if (feats.includes("expertise")) expertise = { count: 2, pool: single };
  if (c.class === "ranger" && level === 2) expertise = { count: 1, pool: single };
  if (c.class === "wizard" && level === 2) expertise = { count: 1, pool: single.filter((s) => ["arcana", "history", "investigation", "medicine", "nature", "religion"].includes(s)) };
  if (skills) skills.count = Math.min(skills.count, skills.pool.length);
  if (expertise) { expertise.count = Math.min(expertise.count, expertise.pool.length); if (!expertise.count) expertise = null; }

  const spells: Needs["spells"] = [];
  const top = maxSpellLevel(c.class, level), before = row(c.class, c.level);
  const cantrips = Math.max(0, cantripsAt(c.class, level) - cantripsAt(c.class, c.level));
  // Wizards copy two spells into their book each level; everyone else follows the prepared column.
  const known = c.class === "wizard" ? 2 : Math.max(0, r.prepared - before.prepared);
  if (cantrips) spells.push({ key: "cantrips", label: "New cantrips", count: cantrips, cantrip: true, maxLevel: 0, lists: [c.class] });
  if (known) spells.push({ key: "spells", label: "New spells", count: known, cantrip: false, maxLevel: top, lists: c.class === "bard" && level >= 10 ? ["bard", "cleric", "druid", "wizard"] : [c.class] });
  if (sub === "college-of-lore" && level === 6) spells.push({ key: "discoveries", label: "Magical Discoveries", count: 2, cantrip: false, maxLevel: top, lists: ["cleric", "druid", "wizard"] });
  if (sub === "evoker" && level === 3) spells.push({ key: "savant", label: "Evocation Savant", count: 2, cantrip: false, maxLevel: 2, lists: ["wizard"], school: "Evocation" });
  else if (sub === "evoker" && top > maxSpellLevel(c.class, c.level)) spells.push({ key: "savant", label: "Evocation Savant", count: 1, cantrip: false, maxLevel: top, lists: ["wizard"], school: "Evocation" });

  const gains = [
    ...r.features.filter((f) => !/subclass|ability-score-improvement/.test(f)).map((f) => FEATURES.find((x) => x.index === f)),
    ...FEATURES.filter((f) => f.cls === c.class && f.subclass && f.subclass === sub && f.level === level),
  ].flatMap((f) => (f ? [{ name: f.name, desc: f.desc }] : []));
  return { level, subclass: level === 3 ? sub : null, asi: feats.includes("ability-score-improvement"), options, skills, expertise, spells, gains };
}

export const spellChoices = (c: Character, g: Needs["spells"][number]) =>
  SPELLS.filter((s) => !c.spells.includes(s.index) && s.classes.some((k) => g.lists.includes(k)) && (g.cantrip ? s.level === 0 : s.level >= 1 && s.level <= g.maxLevel) && (!g.school || s.school === g.school));

export const LevelInput = z.object({
  hp: z.enum(["average", "roll"]),
  boosts: z.partialRecord(z.enum(["str", "dex", "con", "int", "wis", "cha"]), z.number().int().min(0).max(2)).default({}),
  options: z.record(z.string(), z.array(z.string())).default({}),
  skills: z.array(z.string()).default([]),
  expertise: z.array(z.string()).default([]),
  spells: z.record(z.string(), z.array(z.string())).default({}),
});
export type LevelInput = z.input<typeof LevelInput>;

/** Limited features at a given level. Keeps what's already been spent. */
export function usesAt(c: Character, level: number, abilities: Record<Ability, number>, sub?: string): Character["uses"] {
  const pb = profBonus(level), spec = row(c.class, level).spec ?? {}, out: Character["uses"] = { ...c.uses };
  const set = (name: string, max: number, reset: "short" | "long") => { if (max > 0) out[name] = { max, used: Math.min(out[name]?.used ?? 0, max), reset }; };
  const n = (k: string) => Number(spec[k] ?? 0);
  switch (c.class) {
    case "barbarian": set("Rage", n("rage_count"), "long"); break;
    case "bard": set("Bardic Inspiration", Math.max(1, mod(abilities.cha)), level >= 5 ? "short" : "long"); break;
    case "cleric": set("Channel Divinity", n("channel_divinity_charges"), "long"); break;
    case "druid": set("Wild Shape", n("wild_shape_uses"), "long"); break;
    case "fighter": set("Second Wind", n("second_wind_uses"), "long"); if (level >= 2) set("Action Surge", 1, "short"); if (level >= 9) set("Indomitable", 1, "long"); break;
    case "monk": set("Focus Points", n("focus_points"), "short"); if (level >= 2) set("Uncanny Metabolism", 1, "long"); break;
    case "paladin": set("Lay On Hands (HP)", level * 5, "long"); set("Channel Divinity", n("channel_divinity_charges"), "long"); if (level >= 2) set("Free Divine Smite", 1, "long"); break;
    case "ranger": set("Favored Enemy", n("favored_enemies"), "long"); break;
    case "sorcerer": set("Sorcery Points", n("sorcery_points"), "long"); break;
    case "warlock": if (level >= 2) set("Magical Cunning", 1, "long"); break;
  }
  if (sub === "warrior-of-the-open-hand" && level >= 6) set("Wholeness of Body", Math.max(1, mod(abilities.wis)), "long");
  if (sub === "fiend-patron" && level >= 6) set("Dark One's Own Luck", Math.max(1, mod(abilities.cha)), "long");
  for (const k of ["Adrenaline Rush", "Breath Weapon", "Giant Ancestry", "Stonecunning"]) if (out[k]) out[k] = { ...out[k], max: pb };
  return out;
}

/** Validates the player's choices and returns the changed fields. `roll` gives the hit-die result when they chose to roll. */
export function applyLevel(c: Character, raw: LevelInput, roll: (sides: number) => number): Partial<Character> & { hpGain: number } {
  const need = (ok: unknown, msg: string): void => { if (!ok) throw new Error(msg); };
  need(canLevel(c), "Not enough experience to level up.");
  const p = LevelInput.parse(raw), n = levelNeeds(c), level = n.level;
  const exact = (got: string[], count: number, pool: string[], what: string) =>
    need(got.length === count && new Set(got).size === count && got.every((x) => pool.includes(x)), `${what}: choose ${count}.`);

  const boosts = ABILITIES.map((a) => p.boosts[a] ?? 0), total = boosts.reduce((a, b) => a + b, 0);
  need(total === (n.asi ? 2 : 0), n.asi ? "Raise one ability by 2, or two by 1." : "There's no ability increase at this level.");
  const abilities = Object.fromEntries(ABILITIES.map((a, i) => [a, c.abilities[a] + boosts[i]])) as Record<Ability, number>;
  need(ABILITIES.every((a, i) => !boosts[i] || abilities[a] <= 20), "An ability can't go above 20.");

  const choices: Character["choices"] = { ...c.choices };
  for (const o of n.options) {
    const got = p.options[o.key] ?? [];
    exact(got, o.count, o.options.map((x) => x.value), o.label);
    const all = [...list(c, o.key), ...got];
    choices[o.key] = all.length === 1 ? all[0] : all;
  }
  if (n.subclass) choices.subclass = n.subclass;
  const sub = choices.subclass as string | undefined;

  const skills = { ...c.skills };
  exact(p.skills, n.skills?.count ?? 0, n.skills?.pool ?? [], "Skills");
  p.skills.forEach((s) => { skills[s] = "prof"; });
  exact(p.expertise, n.expertise?.count ?? 0, n.expertise?.pool ?? [], "Expertise");
  p.expertise.forEach((s) => { skills[s] = "expert"; });

  const spells = [...c.spells];
  for (const g of n.spells) {
    const got = p.spells[g.key] ?? [];
    exact(got, g.count, spellChoices(c, g).map((s) => s.index), g.label);
    need(got.every((s) => !spells.includes(s)), `${g.label}: you picked a spell twice.`);
    spells.push(...got);
  }
  const always = [c.class, sub].flatMap((k) => Object.entries(ALWAYS[k ?? ""] ?? {}).flatMap(([lv, s]) => (Number(lv) <= level ? s : [])));
  for (const s of always) if (!spells.includes(s)) spells.push(s);

  const base = p.hp === "average" ? c.hit_die / 2 + 1 : roll(c.hit_die);
  const conUp = mod(abilities.con) - mod(c.abilities.con);
  let hpGain = Math.max(1, base + mod(abilities.con)) + conUp * c.level;
  if (c.species === "dwarf") hpGain += 1;
  if (sub === "draconic-sorcery") hpGain += level === 3 ? 3 : 1;

  let speed = c.speed;
  if (c.class === "barbarian" && level === 5) speed += 10;
  if (c.class === "ranger" && level === 6) speed += 10;
  if (c.class === "monk") speed += Number(row(c.class, level).spec?.unarmored_movement_bonus ?? 0) - Number(row(c.class, c.level).spec?.unarmored_movement_bonus ?? 0);

  const slots: Character["slots"] = {};
  row(c.class, level).slots.forEach((max, i) => { const k = String(i + 1); if (max) slots[k] = { max, used: Math.min(c.slots[k]?.used ?? 0, max) }; });

  const proficiencies = [...c.proficiencies];
  return {
    level, abilities, choices, skills, spells, slots, speed, proficiencies, hpGain,
    features: [...c.features, ...n.gains.filter((g) => !c.features.some((f) => f.name === g.name && f.desc === g.desc))],
    uses: usesAt(c, level, abilities, sub),
    max_hp: c.max_hp + hpGain, hp: c.hp > 0 ? c.hp + hpGain : c.hp, hit_dice_left: c.hit_dice_left + 1,
  };
}
