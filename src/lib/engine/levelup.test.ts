import { describe, expect, it } from "vitest";
import { armorInfo, attacks, bonusSkillCount, buildCharacter, CLASS_CHOICES, spellAllowances } from "./character";
import { applyLevel, canLevel, type LevelInput, levelNeeds, MAX_LEVEL, spellChoices } from "./levelup";
import { BACKGROUNDS, CLASSES, SPELLS } from "./srd";
import type { Character } from "./types";

function make(cls: string, species = "orc"): Character {
  const cl = CLASSES.find((c) => c.index === cls)!, bg = BACKGROUNDS.find((b) => b.index === "soldier")!;
  const skills = cl.skillOptions.filter((s) => !bg.skills.includes(s)).slice(0, cl.skillChoose);
  const classChoice = CLASS_CHOICES[cls]?.options[0].value ?? null;
  const spells = Object.fromEntries(spellAllowances({ class: cls, background: "soldier", classChoice: classChoice ?? undefined }).map((a) => [a.key, [0, 1].flatMap((lv) => SPELLS.filter((s) => s.level === lv && s.classes.includes(a.list)).slice(0, lv ? a.level1 : a.cantrips).map((s) => s.index))]));
  expect(bonusSkillCount(species)).toBe(0);
  const b = buildCharacter({ name: "T", species, class: cls, background: "soldier", scores: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 }, boosts: { str: 2, con: 1 }, skills, expertise: cls === "rogue" ? skills.slice(0, 2) : [], classChoice, classKit: 0, bgKit: 0, spells });
  return { ...b.character, id: "c", campaign_id: "k", owner_id: "u", xp: 1e6 } as Character;
}
function auto(c: Character): LevelInput {
  const n = levelNeeds(c), used: string[] = [], spells: Record<string, string[]> = {};
  for (const g of n.spells) { spells[g.key] = spellChoices(c, g).filter((s) => !used.includes(s.index)).slice(0, g.count).map((s) => s.index); used.push(...spells[g.key]); }
  return { hp: "average", boosts: n.asi ? (c.abilities.str <= 18 ? { str: 2 } : { con: 2 }) : {}, options: Object.fromEntries(n.options.map((o) => [o.key, o.options.slice(0, o.count).map((x) => x.value)])), skills: n.skills?.pool.slice(0, n.skills.count) ?? [], expertise: n.expertise?.pool.slice(0, n.expertise.count) ?? [], spells };
}
const up = (c: Character, to: number) => { while (c.level < to) { const { hpGain, ...f } = applyLevel(c, auto(c), () => 1); expect(hpGain).toBeGreaterThan(0); c = { ...c, ...f }; } return c; };

describe("level up", () => {
  it.each(CLASSES.map((c) => c.index))("takes a %s from 1 to the cap", (cls) => {
    const c = up(make(cls), MAX_LEVEL);
    expect(c.level).toBe(MAX_LEVEL);
    expect(c.hit_dice_left).toBe(MAX_LEVEL);
    expect(c.hp).toBe(c.max_hp);
    expect(c.choices.subclass).toBeTruthy();
    expect(new Set(c.spells).size).toBe(c.spells.length);
    expect(c.spells.every((s) => SPELLS.some((x) => x.index === s))).toBe(true);
    expect(canLevel(c)).toBe(false);
  });
  it("gives the right numbers", () => {
    const f = up(make("fighter"), 5);
    expect(f.max_hp).toBe(12 + 4 * 8); // d10 average 6 + Con 2
    expect(f.abilities.str).toBe(19);
    expect(f.uses["Action Surge"]).toMatchObject({ max: 1, reset: "short" });
    expect(attacks(f, [{ id: "i", character_id: "c", srd: "longsword", name: "Longsword", qty: 1, equipped: true } as never])[0].bonus).toBe(7);
    const w = up(make("wizard"), 3);
    expect(w.slots).toEqual({ "1": { max: 4, used: 0 }, "2": { max: 2, used: 0 } });
    const k = up(make("warlock"), 3);
    expect(k.slots).toEqual({ "2": { max: 2, used: 0 } });
    expect(k.spells).toContain("scorching-ray");
    expect(up(make("monk"), 6).speed).toBe(45);
    expect(up(make("barbarian"), 5).speed).toBe(40);
  });
  it("adds Constitution retroactively", () => {
    const c = up(make("fighter"), 3);
    const { max_hp } = applyLevel(c, { ...auto(c), boosts: { con: 2 } }, () => 1);
    expect(max_hp).toBe(c.max_hp + 6 + 3 + 3); // new level at +3, plus 1 for each earlier level
  });
  it("gives draconic sorcerers their scales", () => {
    const s = up(make("sorcerer"), 3);
    expect(armorInfo(s, []).ac).toBe(11); // 10 + Dex 1 + Cha 0
  });
  it("keeps spent resources spent", () => {
    const c = { ...make("wizard"), slots: { "1": { max: 2, used: 2 } } };
    expect(applyLevel(c, auto(c), () => 1).slots).toEqual({ "1": { max: 3, used: 2 } });
  });
  it("doesn't revive someone who is down", () => {
    const c = { ...make("fighter"), hp: 0 };
    expect(applyLevel(c, auto(c), () => 1).hp).toBe(0);
  });
  it.each([
    ["too little XP", { xp: 299 }, {}],
    ["an ability boost when there isn't one", {}, { boosts: { str: 2 } }],
    ["skipped spells", {}, { spells: {} }],
    ["a spell from the wrong list", {}, { spells: { spells: ["cure-wounds", "bless"] } }],
    ["the same spell twice", {}, { spells: { spells: ["sleep", "sleep"] } }],
    ["expertise in an untrained skill", {}, { expertise: ["stealth"] }],
    ["free skills", {}, { skills: ["stealth"] }],
  ])("rejects %s", (_n, over, pick) => {
    const c = { ...make("wizard"), ...over };
    expect(() => applyLevel(c, { ...(c.xp > 300 ? auto(c) : { hp: "average" as const }), ...pick } as LevelInput, () => 1)).toThrow();
  });
  it("rejects raising an ability above 20", () => {
    const c = { ...up(make("fighter"), 3), abilities: { str: 19, dex: 13, con: 15, int: 8, wis: 12, cha: 10 } };
    expect(() => applyLevel(c, { ...auto(c), boosts: { str: 2 } }, () => 1)).toThrow(/20/);
  });
});
