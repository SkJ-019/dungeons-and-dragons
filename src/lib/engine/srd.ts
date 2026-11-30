import backgrounds from "@/data/srd/backgrounds.json";
import classes from "@/data/srd/classes.json";
import equipment from "@/data/srd/equipment.json";
import features from "@/data/srd/features.json";
import feats from "@/data/srd/feats.json";
import levels from "@/data/srd/levels.json";
import species from "@/data/srd/species.json";
import spells from "@/data/srd/spells.json";
import traits from "@/data/srd/traits.json";

export type Ability = "str" | "dex" | "con" | "int" | "wis" | "cha";
export const ABILITIES: Ability[] = ["str", "dex", "con", "int", "wis", "cha"];
export const ABILITY_NAMES: Record<Ability, string> = {
  str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma",
};
export const SKILLS: Record<string, Ability> = {
  acrobatics: "dex", "animal-handling": "wis", arcana: "int", athletics: "str", deception: "cha", history: "int",
  insight: "wis", intimidation: "cha", investigation: "int", medicine: "wis", nature: "int", perception: "wis",
  performance: "cha", persuasion: "cha", religion: "int", "sleight-of-hand": "dex", stealth: "dex", survival: "wis",
};
export const titleCase = (s: string) => s.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export interface Equipment {
  index: string; name: string; cats: string[]; cp: number; weight: number;
  damage: string | null; damageType: string | null; versatile: string | null;
  range: { normal?: number; long?: number } | null; props: string[]; mastery: string | null;
  ac: { base: number; dex_bonus: boolean; max_bonus?: number } | null; strMin: number; stealthDis: boolean;
}
export interface Spell {
  index: string; name: string; level: number; school: string; classes: string[]; time: string; range: string;
  components: string[]; duration: string; concentration: boolean; ritual: boolean;
  attack: string | null; dc: string | null; desc: string; higher: string;
}
interface Bundle { desc: string; items: { index: string; name: string; qty: number }[]; cp: number }

export const BACKGROUNDS = backgrounds as { index: string; name: string; abilities: Ability[]; feat: string; featName: string; skills: string[]; tools: string[]; bundles: Bundle[] }[];
export const CLASSES = classes as { index: string; name: string; hitDie: number; saves: Ability[]; proficiencies: string[]; skillChoose: number; skillOptions: string[]; spellAbility: Ability | null; bundles: Bundle[] }[];
export const EQUIPMENT = equipment as unknown as Equipment[];
export const FEATURES = features as { index: string; name: string; cls: string; subclass: string | null; level: number; desc: string }[];
export const FEATS = feats as { index: string; name: string; type: string; desc: string }[];
export const LEVELS = levels as unknown as { cls: string; level: number; prof: number; features: string[]; cantrips: number; prepared: number; slots: number[]; spec: Record<string, unknown> | null }[];
export const SPECIES = species as { index: string; name: string; size: string; speed: number; traits: string[]; lineages: { index: string; name: string; traits: string[] }[] }[];
export const SPELLS = spells as unknown as Spell[];
export const TRAITS = traits as { index: string; name: string; desc: string }[];

// Two starting kits in the imported data don't match the published rules.
const fix = (cls: string, i: number, fn: (b: Bundle) => void) => {
  const b = CLASSES.find((c) => c.index === cls)?.bundles[i];
  if (b) fn(b);
};
fix("sorcerer", 0, (b) => { b.items = b.items.map((x) => (x.index === "leather-armor" ? { index: "spear", name: "Spear", qty: 1 } : x)); });
fix("bard", 0, (b) => { if (!b.items.some((x) => x.name === "Musical Instrument")) b.items.push({ index: "", name: "Musical Instrument", qty: 1 }); });
for (const b of BACKGROUNDS.find((x) => x.index === "soldier")?.bundles ?? [])
  b.items = b.items.map((x) => (x.name === "Choice" ? { index: "", name: "Gaming Set", qty: 1 } : x));

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
export function find<T extends { index: string; name: string }>(list: T[], q: string): T | undefined {
  const k = key(q);
  return list.find((x) => x.index === q) ?? list.find((x) => key(x.name) === k || key(x.index) === k);
}
