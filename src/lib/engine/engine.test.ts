import { describe, expect, it } from "vitest";
import { armorInfo, attacks, bonusSkillCount, buildCharacter, type CharacterInput, formatCp, spellAllowances } from "./character";
import { combineAdv, cryptoRng, rollDice } from "./dice";
import { BACKGROUNDS, CLASSES, SPECIES, SPELLS, SKILLS, EQUIPMENT } from "./srd";
import { CLASS_CHOICES } from "./character";
import { type GameState, Turn } from "./turn";
import type { Character, Item } from "./types";

const fighter: CharacterInput = {
  name: "Ren", species: "human", class: "fighter", background: "soldier",
  scores: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 }, boosts: { str: 2, con: 1 },
  skills: ["perception", "survival"], bonusSkills: ["insight"], classChoice: "defense", originFeat: "alert", classKit: 0, bgKit: 0,
};
function make(over: Partial<Character> = {}, input = fighter) {
  const b = buildCharacter(input);
  const c = { ...b.character, id: "c1", campaign_id: "k", owner_id: "u1", minute: 480, day_done: false, day_done_at: null, downtime: null, last_seen_at: "", ...over } as Character;
  const items = b.items.map((i, n) => ({ ...i, id: `i${n}`, campaign_id: "k", character_id: "c1" })) as Item[];
  return { c, items };
}
function turn(over: Partial<Character> = {}, dice: number[] = [], input = fighter) {
  const { c, items } = make(over, input);
  const s: GameState = {
    campaign: { id: "k", day: 1 } as never, scene: { id: "s", title: "t", location: "l", day: 1, minute: 480 } as never, characters: [c], items, lastId: 0,
    npcs: [{ id: "n1", name: "Goblin", description: "", secret: "", attitude: "", location: "", srd: null, ac: 12, hp: 7, max_hp: 7, conditions: [], dead: false }],
  };
  const q = [...dice];
  return new Turn(s, (sides) => { const v = q.shift(); if (v === undefined) throw new Error("out of dice"); if (v > sides) throw new Error(`rolled ${v} on d${sides}`); return v; });
}

describe("dice", () => {
  it("adds modifiers and doubles only dice on a crit", () => {
    const q = [3, 4, 5, 6];
    expect(rollDice("2d6+3", () => q.shift()!, true).total).toBe(21);
  });
  it("rejects junk", () => { for (const x of ["", "abc", "999d6", "1d6;drop", "d", "1d6++2"]) expect(() => rollDice(x), x).toThrow(); });
  it("cancels advantage against disadvantage", () => { expect(combineAdv("advantage", "disadvantage", "advantage")).toBe("none"); });
  it("is fair", () => {
    const n = Array(20).fill(0); for (let i = 0; i < 40000; i++) n[cryptoRng(20) - 1]++;
    const chi = n.reduce((t, x) => t + (x - 2000) ** 2 / 2000, 0);
    expect(chi).toBeLessThan(60);
  });
});

describe("character creation", () => {
  it("builds a fighter correctly", () => {
    const { c, items } = make();
    expect(c.abilities.str).toBe(17);
    expect(c.max_hp).toBe(12); // d10 + Con 15 (+2)
    expect(armorInfo(c, items).ac).toBe(17); // chain mail 16 + Defense
    expect(attacks(c, items).find((a) => a.name === "Greatsword")).toMatchObject({ bonus: 5, damage: "2d6+3" });
    expect(c.skills).toHaveProperty("athletics");
  });
  it.each([
    ["cheated scores", { scores: { str: 18, dex: 18, con: 18, int: 18, wis: 18, cha: 18 } }],
    ["wrong boost ability", { boosts: { int: 2, con: 1 } }],
    ["too many boosts", { boosts: { str: 2, con: 2 } }],
    ["off-list skill", { skills: ["arcana", "perception"] }],
    ["duplicate skill", { bonusSkills: ["perception"] }],
    ["missing class choice", { classChoice: null }],
    ["expertise on a fighter", { expertise: ["perception", "insight"] }],
    ["bad kit", { classKit: 99 }],
    ["bad species", { species: "god" }],
  ])("rejects %s", (_n, o) => { expect(() => buildCharacter({ ...fighter, ...o } as CharacterInput)).toThrow(); });

  it("can build every species, class and background combination", () => {
    let n = 0;
    for (const sp of SPECIES) for (const cl of CLASSES) for (const bg of BACKGROUNDS) {
      const skills = cl.skillOptions.filter((s) => !bg.skills.includes(s) && s !== "insight").slice(0, cl.skillChoose);
      const taken = new Set([...skills, ...bg.skills]);
      const pool = sp.index === "elf" ? ["insight", "perception", "survival"] : Object.keys(SKILLS);
            const classChoice = CLASS_CHOICES[cl.index]?.options[0].value ?? null;
      const originFeat = sp.index === "human" ? (bg.feat === "alert" ? "skilled" : "alert") : null;
      const bonusSkills = pool.filter((s) => !taken.has(s)).slice(0, bonusSkillCount(sp.index, originFeat));
      const used: string[] = [], spells: Record<string, string[]> = {};
      for (const a of spellAllowances({ class: cl.index, background: bg.index, classChoice: classChoice ?? undefined, originFeat: originFeat ?? undefined })) {
        const take = (lv: number, k: number) => SPELLS.filter((s) => s.level === lv && s.classes.includes(a.list) && !used.includes(s.index)).slice(0, k).map((s) => s.index);
        spells[a.key] = [...take(0, a.cantrips), ...take(1, a.level1)]; used.push(...spells[a.key]);
      }
      const built = buildCharacter({
        name: "T", species: sp.index, lineage: sp.lineages[0]?.index, class: cl.index, background: bg.index, scores: fighter.scores,
        boosts: { [bg.abilities[0]]: 2, [bg.abilities[1]]: 1 }, skills, bonusSkills, expertise: cl.index === "rogue" ? skills.slice(0, 2) : [], classChoice, originFeat, classKit: 0, bgKit: 0, spells,
      });
      expect(built.character.hp).toBeGreaterThan(0);
      n++;
    }
    expect(n).toBe(432);
  });
});

describe("turn", () => {
  it("rolls checks with the right modifiers and logs them", () => {
    const t = turn({}, [14]);
    const r = t.call("roll_check", { character: "ren", skill: "Perception", dc: 15, reason: "listen" });
    expect(r).toMatchObject({ ok: true, result: { total: 17, success: true } });
    expect(t.messages[0].data).toMatchObject({ outcome: "Success", vs: { value: 15 } });
  });
  it("applies weapon damage and kills", () => {
    const t = turn({}, [15, 6, 6]);
    expect(t.call("player_attack", { character: "Ren", attack: "Greatsword", target: "Goblin" }).result).toMatchObject({ hit: true, damage: 15, defeated: true });
    expect(t.changes().npcs[0]).toMatchObject({ hp: 0, dead: true });
    expect(t.call("player_attack", { character: "Ren", attack: "Greatsword", target: "Goblin" }).ok).toBe(false);
  });
  it("misses on a natural 1 and refuses weapons the character lacks", () => {
    expect(turn({}, [1]).call("player_attack", { character: "Ren", attack: "Flail", target: "Goblin" }).result).toEqual({ hit: false });
    expect(turn().call("player_attack", { character: "Ren", attack: "Vorpal Sword", target: "Goblin" }).ok).toBe(false);
  });
  it("won't let the DM act for a player character", () => {
    expect(turn().call("npc_attack", { npc: "Ren", target: "Goblin", attack: "x", bonus: 1, damage: "1d6", damage_type: "x" }).ok).toBe(false);
  });
  it("drops, stabilises and kills by the rules", () => {
    const t = turn({ hp: 5 }, [15, 6, 10, 12, 10]);
    t.call("npc_attack", { npc: "Goblin", target: "Ren", attack: "Scimitar", bonus: 4, damage: "1d6", damage_type: "slashing" });
    expect(t.s.characters[0]).toMatchObject({ hp: 0, dead: false });
    expect(t.call("roll_check", { character: "Ren", skill: "stealth", dc: 5, reason: "x" }).ok).toBe(false);
    for (let i = 0; i < 3; i++) t.call("death_save", { character: "Ren" });
    expect(t.s.characters[0].conditions).toContain("stable");
    const k = turn({ hp: 0 }, [1, 5]);
    k.call("death_save", { character: "Ren" }); k.call("death_save", { character: "Ren" });
    expect(k.s.characters[0].dead).toBe(true);
  });
  it("dies outright from massive damage", () => {
    const t = turn({ hp: 1 }, []);
    t.call("apply_damage", { target: "Ren", dice: "30", type: "fall", reason: "cliff" });
    expect(t.s.characters[0].dead).toBe(true);
  });
  it("never overspends money, items or features", () => {
    const t = turn({ cp: 100 });
    expect(t.call("change_money", { character: "Ren", cp: -101, reason: "x" }).ok).toBe(false);
    expect(t.call("remove_item", { character: "Ren", name: "Javelin", qty: 9 }).ok).toBe(false);
    expect(t.call("remove_item", { character: "Ren", name: "Javelin", qty: 8 }).ok).toBe(true);
    expect(t.changes().items_deleted).toHaveLength(1);
    expect(t.call("use_feature", { character: "Ren", feature: "Second Wind", amount: 3 }).ok).toBe(false);
    expect(t.s.characters[0].cp).toBe(100);
  });
  it("spends ammunition", () => {
    const t = turn({}, [2]);
    const before = t.s.items.find((i) => i.name.startsWith("Arrow"))!.qty;
    expect(EQUIPMENT.find((e) => e.index === "shortbow")!.props).toContain("ammunition");
    expect(t.call("player_attack", { character: "Ren", attack: "Shortbow", target: "Goblin" }).ok).toBe(true);
    expect(t.s.items.find((i) => i.name.startsWith("Arrow"))!.qty).toBe(before - 1);
  });
  it("stops the clock at the end of the day", () => {
    const t = turn();
    t.call("advance_time", { minutes: 1400 });
    expect(t.s.scene.minute).toBe(1439);
    expect(t.s.characters[0].minute).toBe(1439);
  });
  it("tracks spell slots", () => {
    const t = turn({ spells: ["magic-missile"], slots: { "1": { max: 1, used: 0 } } });
    expect(t.call("cast_spell", { character: "Ren", spell: "Magic Missile", slot: 1 }).ok).toBe(true);
    expect(t.call("cast_spell", { character: "Ren", spell: "Magic Missile", slot: 1 }).ok).toBe(false);
    expect(t.call("cast_spell", { character: "Ren", spell: "Wish", slot: 9 }).ok).toBe(false);
  });
  it("rejects unknown tools and bad arguments without throwing", () => {
    const t = turn();
    expect(t.call("make_rich", {}).ok).toBe(false);
    expect(t.call("award_xp", { character: "Ren", amount: 1e9, reason: "x" }).ok).toBe(false);
    expect(t.call("heal", { target: "Nobody", dice: "1d4", reason: "x" }).ok).toBe(false);
  });
  it("leaves the original state alone until committed", () => {
    const { c, items } = make();
    const s = { campaign: { id: "k" }, scene: { id: "s", minute: 480, day: 1 }, characters: [c], items, npcs: [], lastId: 0 } as unknown as GameState;
    new Turn(s).call("advance_time", { minutes: 60 });
    expect(s.scene.minute).toBe(480);
  });
  it("formats money", () => { expect(formatCp(1234)).toBe("12 gp 3 sp 4 cp"); });
});
