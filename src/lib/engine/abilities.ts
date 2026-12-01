// Reads monster actions and spell text into something the combat engine can resolve.
import type { Ability, Spell } from "./srd";

export const CONDITIONS = ["prone", "poisoned", "restrained", "grappled", "blinded", "deafened", "frightened", "charmed", "paralyzed", "stunned", "incapacitated", "unconscious"];
const ABIL: Record<string, Ability> = { strength: "str", str: "str", dexterity: "dex", dex: "dex", constitution: "con", con: "con", intelligence: "int", int: "int", wisdom: "wis", wis: "wis", charisma: "cha", cha: "cha" };
const A = "(strength|dexterity|constitution|intelligence|wisdom|charisma|str|dex|con|int|wis|cha)";
const conditionsIn = (t: string) => CONDITIONS.filter((c) => new RegExp(`\\b(${c}|${c.replace(/ned$/, "n")})\\b`, "i").test(t));

export interface Strike { kind: "strike"; name: string; bonus: number; reach: number; range: number; long: number; damage: string[]; type: string; count: number; dc?: number; ability?: Ability; conditions: string[]; pull?: number }
export interface Blast { kind: "blast"; name: string; dc: number; ability: Ability; damage: string | null; half: boolean; type: string; conditions: string[]; range: number; shape: "single" | "sphere" | "cone" | "line"; size: number; recharge: number }
export type MonsterAct = Strike | Blast;

const TYPES = "acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder";
/** "7 (2d6) Poison" and "1d4+2 piercing" both become clean dice. */
const damageIn = (t: string) => [...t.matchAll(new RegExp(`(\\d+d\\d+(?:\\s*[+-]\\s*\\d+)?|\\b\\d+)\\)?\\s+(${TYPES})\\b`, "gi"))].map((m) => ({ dice: m[1].replace(/\s+/g, ""), type: m[2].toLowerCase() }));
const COUNT: Record<string, number> = { two: 2, three: 3, four: 4 };

export function parseActions(list: { name: string; desc: string }[]): MonsterAct[] {
  const out: MonsterAct[] = [];
  const multi = list.find((a) => /^multiattack$/i.test(a.name))?.desc ?? "";
  for (const a of list) {
    if (/^multiattack$/i.test(a.name)) continue;
    const t = a.desc, hit = t.match(/\+(\d+)/), dmg = damageIn(t);
    const isStrike = /\b(melee|ranged|reach)\b/i.test(t) && hit && (dmg.length > 0);
    const dcm = t.match(/DC (\d+)/i), ab = t.match(new RegExp(`DC \\d+ ${A}|${A} saving throw|\\(DC \\d+ ${A}\\)`, "i"));
    const ability = ab ? ABIL[(ab[1] ?? ab[2] ?? ab[3] ?? "").toLowerCase()] : undefined;
    const recharge = Number(a.name.match(/recharge (\d)/i)?.[1] ?? (/\/day/i.test(a.name) ? 7 : 0));
    const name = a.name.replace(/\s*\(.*\)/, "");
    if (isStrike) {
      const r = t.match(/range (\d+)(?:\/(\d+))?/i) ?? t.match(/ranged[^.]*?(\d+)\s*ft/i);
      const melee = /\b(melee|reach)\b/i.test(t);
      const reach = melee ? Number(t.match(/reach (\d+)/i)?.[1] ?? 5) : 0;
      const range = r ? Number(r[1]) : /\branged\b/i.test(t) ? 60 : 0;
      const word = t.match(/\b(two|three|four) attacks\b/i)?.[1] ?? (new RegExp(`\\b${name}\\b`, "i").test(multi) || /attacks/i.test(multi) ? multi.match(/makes (two|three|four)/i)?.[1] : undefined);
      // Extra dice that only apply sometimes ("if it moved 20 ft") are left to the DM.
      const always = t.split(/, plus \d* ?\(?\d+d\d+\)? ?\w* damage if|\bif (it|he|she) moved|; \+|doubled against/i)[0];
      const sure = damageIn(always);
      const cond = conditionsIn(t.replace(/advantage.*$/i, ""));
      out.push({ kind: "strike", name, bonus: Number(hit[1]), reach, range, long: Number(r?.[2] ?? range), damage: (sure.length ? sure : dmg).map((d) => d.dice), type: (sure[0] ?? dmg[0]).type, count: COUNT[word?.toLowerCase() ?? ""] ?? 1, dc: dcm ? Number(dcm[1]) : undefined, ability, conditions: cond });
    } else if (dcm && ability) {
      const shape = /cone/i.test(t) ? "cone" : /\bline\b/i.test(t) ? "line" : /each creature within|radius|burst|square|sphere|creatures? within \d+ ft/i.test(t) && !/one creature/i.test(t) ? "sphere" : "single";
      const size = Number((shape === "cone" ? t.match(/(\d+)[- ]?(?:ft|foot|feet)[-. ]*cone/i) : shape === "line" ? t.match(/(\d+)[- ]?(?:ft|foot|feet)/i) : t.match(/(\d+)[- ]?(?:ft|foot|feet)/i))?.[1] ?? 5);
      const d = dmg[0];
      const conditions = conditionsIn(t);
      if (!d && !conditions.length) continue;
      out.push({ kind: "blast", name, dc: Number(dcm[1]), ability, damage: d?.dice ?? null, type: d?.type ?? "", half: /\bhalf\b(?! cover)/i.test(t), conditions, range: shape === "single" ? Math.max(5, size) : shape === "sphere" ? 0 : size, shape, size, recharge });
    }
  }
  return out;
}

export interface CombatSpell {
  spell: Spell; how: "attack" | "save" | "auto" | "heal"; time: "action" | "bonus"; range: number;
  dice: string; perSlot: string | null; type: string; ability?: Ability; half: boolean; conditions: string[];
  shape: "single" | "sphere" | "cone" | "cube" | "line"; size: number; addMod: boolean; count: number;
}
/** Spells the engine can resolve itself. Anything else goes through the DM. */
export function parseSpell(s: Spell): CombatSpell | null {
  const t = s.desc, first = t.split(/Using a Higher|Cantrip Upgrade/i)[0];
  const time = /bonus/i.test(s.time) ? "bonus" : /^action/i.test(s.time) ? "action" : null;
  if (!time || /regenerat|animate|summon/i.test(s.name)) return null;
  const range = /touch/i.test(s.range) ? 5 : /self/i.test(s.range) ? 0 : Number(s.range.match(/(\d+) feet/)?.[1] ?? 0);
  const up = (s.higher + t).match(/increases? by (\d+d\d+)/i)?.[1] ?? null;
  const base = { spell: s, time, range, perSlot: s.level ? up : null, conditions: [] as string[], half: false, shape: "single" as CombatSpell["shape"], size: 0, addMod: false, count: 1, type: "" } as const;
  const heal = first.match(/regains? (?:a number of )?Hit Points equal to (\d+d\d+)( plus your spellcasting ability modifier)?/i);
  if (heal) return /up to|each/i.test(first.slice(0, 60)) ? null : { ...base, conditions: [], how: "heal", dice: heal[1], addMod: !!heal[2] };
  if (s.index === "magic-missile") return { ...base, conditions: [], how: "auto", dice: "1d4+1", type: "force", count: 3, perSlot: "dart" };
  const d = [...first.matchAll(new RegExp(`(\\d+d\\d+(?:\\s*\\+\\s*\\d+)?) (${TYPES}) damage`, "gi"))][0] ?? (/(\d+d\d+) damage of the chosen type/i.test(first) ? first.match(/(\d+d\d+) (damage)/i) : null);
  const dice = d?.[1]?.replace(/\s+/g, "") ?? Object.values((s as unknown as { dmg?: { damage_at_slot_level?: Record<string, string> } }).dmg?.damage_at_slot_level ?? {})[0];
  const type = d?.[2] && d[2] !== "damage" ? d[2].toLowerCase() : "magic";
  if (s.attack || /make a (ranged|melee) spell attack/i.test(first)) return dice ? { ...base, conditions: [], how: "attack", dice, type, range: range || 5 } : null;
  const save = first.match(new RegExp(`${A} saving throw`, "i"));
  if (save && dice) {
    const area = first.match(/(\d+)-foot(?:-radius)?[- ](Cone|Cube|Sphere|Line|Cylinder|Emanation)/i) ?? first.match(/(\d+)-foot-radius,? .*?(Cylinder)/i);
    const word = area?.[2]?.toLowerCase();
    const shape: CombatSpell["shape"] = word === "cone" ? "cone" : word === "cube" ? "cube" : word === "line" ? "line" : area ? "sphere" : "single";
    return { ...base, how: "save", dice, type, ability: ABIL[save[1].toLowerCase()], half: /half as much|half (the )?damage/i.test(first), shape, size: Number(area?.[1] ?? 0), conditions: conditionsIn(first).filter((c) => ["prone", "poisoned", "restrained", "blinded"].includes(c)) };
  }
  return null;
}
