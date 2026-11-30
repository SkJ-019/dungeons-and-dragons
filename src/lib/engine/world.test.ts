import { describe, expect, it } from "vitest";
import { stateBlock } from "../ai/prompt";
import monsters from "@/data/srd/monsters.json";
import { buildCharacter } from "./character";
import { rollDice } from "./dice";
import { Turn } from "./turn";
import type { Character } from "./types";
import { ART_HARVEST, CAST, castFor, CREATURES, xpForCr } from "./world";

function turn(dice: number[] = []) {
  const b = buildCharacter({ name: "Ren", species: "dwarf", class: "barbarian", background: "soldier", scores: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 }, boosts: { str: 2, con: 1 }, skills: ["perception", "survival"], classKit: 0, bgKit: 0 });
  const c = { ...b.character, id: "c1", campaign_id: "k", owner_id: "u1" } as Character;
  const q = [...dice];
  return new Turn({ campaign: { id: "k", name: "n", premise: "" }, scene: { id: "s", title: "t", location: "l", day: 1, minute: 480 }, characters: [c, { ...c, id: "c2", owner_id: "u2", name: "Mio" }], items: [], npcs: [], lastId: 0, art: [], usedArt: [], met: [] } as never, () => { const v = q.shift(); if (v === undefined) throw new Error("out of dice"); return v; });
}

describe("bestiary", () => {
  it("has valid, unique, low-level entries", () => {
    expect(new Set(CREATURES.map((c) => c.slug)).size).toBe(CREATURES.length);
    for (const c of CREATURES) {
      expect(monsters.some((m) => m.index === c.base), c.slug).toBe(true);
      expect(c.cr, c.slug).toBeLessThanOrEqual(2);
      expect(c.ac > 4 && c.hp > 0 && c.actions.length > 0 && c.harvest.length > 0, c.slug).toBe(true);
      for (const h of c.harvest) expect(rollDice(h.dice, () => 1).total).toBeGreaterThan(0);
    }
    for (const list of Object.values(ART_HARVEST)) for (const h of list) expect(rollDice(h.dice, () => 1).total).toBeGreaterThan(0);
  });
  it("keeps farming income sane", () => {
    for (const c of CREATURES.filter((x) => x.cr <= 0.25)) expect(c.harvest.reduce((t, h) => t + h.cp * rollDice(h.dice, (s) => s).total, 0), c.slug).toBeLessThanOrEqual(500);
  });
  it("gives creatures their own stats, and splits XP once when they fall", () => {
    const t = turn();
    expect(t.call("save_npc", { name: "burrbug 1", srd: "burrbug" })).toMatchObject({ ok: true, result: { ac: 14, hp: "6/6" } });
    expect(t.call("apply_damage", { target: "burrbug 1", dice: "6", type: "fire", reason: "x" }).result).toMatchObject({ defeated: true, xp_already_awarded: 12, can_be_harvested: true });
    t.call("apply_damage", { target: "burrbug 1", dice: "6", type: "fire", reason: "x" });
    expect(t.s.characters.map((c) => c.xp)).toEqual([12, 12]);
  });
  it("harvests a kill once, with less on a failed check", () => {
    const t = turn([20, 2, 3, 1, 2]);
    t.call("save_npc", { name: "gnasher", srd: "field gnasher" });
    expect(t.call("harvest", { character: "Ren", creature: "gnasher" }).ok).toBe(false);
    t.call("apply_damage", { target: "gnasher", dice: "9", type: "x", reason: "x" });
    expect(t.call("harvest", { character: "Ren", creature: "gnasher" }).ok).toBe(true);
    expect(t.s.items.map((i) => [i.name, i.qty])).toEqual([["striped pelt", 1], ["vole meat", 2]]);
    expect(t.call("harvest", { character: "Ren", creature: "gnasher" }).ok).toBe(false);
    const f = turn([1]);
    f.call("save_npc", { name: "g", srd: "field-gnasher" }); f.call("apply_damage", { target: "g", dice: "9", type: "x", reason: "x" });
    f.call("harvest", { character: "Ren", creature: "g" });
    expect(f.s.items).toHaveLength(1);
  });
  it("matches the rulebook's XP", () => { for (const m of monsters.filter((x) => x.cr > 0 && x.cr <= 5)) expect(xpForCr(m.cr)).toBe(m.xp); });
});

describe("cast", () => {
  it("is varied, stable for a scene, and skips people already met", () => {
    expect(new Set(CAST.map((c) => c.name)).size).toBe(CAST.length);
    const a = castFor("scene:1", []);
    expect(a).toEqual(castFor("scene:1", []));
    expect(a).not.toEqual(castFor("scene:2", []));
    expect(new Set(a.map((c) => c.role)).size).toBe(a.length);
    expect(castFor("scene:1", [a[0].name]).some((c) => c.name === a[0].name)).toBe(false);
  });
  it("keeps the DM's context small", () => {
    expect(stateBlock({ state: turn().s, facts: [], others: [], summaries: [] }).length).toBeLessThan(9000);
  });
});
