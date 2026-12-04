import { describe, expect, it } from "vitest";
import { attacks, buildCharacter } from "./character";
import { Fight, type Op } from "./combat";
import type { Rng } from "./dice";
import { canStop, current, feet, reachable, standing } from "./grid";
import { type GameState, Turn } from "./turn";
import type { Character, Item, Npc } from "./types";
import { CREATURES } from "./world";

const seeded = (seed: number): Rng => { let h = seed * 2654435761 + 1; return (n) => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % n) + 1; }; };
function hero(cls: string, name: string, id: string) {
  const sorc = cls === "sorcerer";
  const b = buildCharacter({ name, species: "orc", class: cls, background: "soldier", scores: sorc ? { str: 8, dex: 14, con: 13, int: 10, wis: 12, cha: 15 } : { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 }, boosts: sorc ? { dex: 2, con: 1 } : { str: 2, con: 1 }, skills: sorc ? ["arcana", "deception"] : ["perception", "survival"], classChoice: cls === "fighter" ? "defense" : null, classKit: 0, bgKit: 0, spells: sorc ? { class: ["fire-bolt", "acid-splash", "light", "mage-hand", "burning-hands", "chromatic-orb"] } : {} });
  return { c: { ...b.character, id, campaign_id: "k", owner_id: id } as Character, items: b.items.map((x, i) => ({ ...x, id: `${id}${i}`, campaign_id: "k", character_id: id })) as Item[] };
}
/** A sensible but unimaginative player: get in reach, use the best attack, end the turn. */
function play(f: Fight, t: Turn) {
  for (let n = 0; n < 300 && !f.over; n++) {
    const c = f.c, o = current(c), me = t.s.characters.find((x) => x.id === o.id)!;
    const foes = standing(c).filter((x) => x.side === "enemies").sort((a, b) => feet(o, a) - feet(o, b)), foe = foes[0];
    const go = (op: Op) => { try { f.act(o.id, op); return true; } catch { return false; } };
    if (me.conditions.includes("prone")) go({ op: "do", what: "stand" });
    if (me.class === "barbarian" && !me.conditions.includes("raging")) go({ op: "do", what: "rage" });
    if (me.hp <= me.max_hp / 2) go({ op: "do", what: "second wind" });
    if (f.over) return;
    if (me.class === "sorcerer") { if (!go({ op: "cast", spell: "chromatic-orb", slot: 1, target: foe.id })) go({ op: "cast", spell: "fire-bolt", slot: 0, target: foe.id }); }
    else {
      const w = attacks(me, t.s.items).filter((x) => !x.ranged).sort((a, b) => Number(b.damage.match(/d(\d+)/)?.[1] ?? 0) - Number(a.damage.match(/d(\d+)/)?.[1] ?? 0))[0];
      const spot = [...reachable(c, o, c.now.move).values()].filter((s) => canStop(c, o, s)).sort((a, b) => feet(a, foe) - feet(b, foe) || a.cost - b.cost)[0];
      if (feet(o, foe) > 5 && spot) go({ op: "move", x: spot.x, y: spot.y });
      if (!f.over && !go({ op: "attack", weapon: w.name, target: foe.id })) go({ op: "do", what: "dash" });
    }
    if (!f.over && current(f.c).id === o.id) go({ op: "end" });
  }
}
function winRate(team: string[], foes: string[], runs = 150) {
  let wins = 0, downs = 0;
  for (let s = 1; s <= runs; s++) {
    const hs = team.map((cl, i) => hero(cl, ["Ren", "Mio"][i], ["a", "b"][i]));
    const npcs = foes.map((slug, i): Npc => { const c = CREATURES.find((x) => x.slug === slug)!; return { id: `n${i}`, name: `${c.name} ${i}`, description: "", secret: "", attitude: "", location: "", srd: slug, ac: c.ac, hp: c.hp, max_hp: c.hp, conditions: [], dead: false }; });
    const t = new Turn({ campaign: { id: "k" }, scene: { id: "s", title: "", location: "", day: 1, minute: 480, combat: null }, characters: hs.map((h) => h.c), items: hs.flatMap((h) => h.items), npcs, lastId: 0, art: [], usedArt: [], met: [] } as unknown as GameState, seeded(s * 13));
    Fight.start(t, { setting: "meadow", distance: "near", enemies: npcs.map((n) => ({ name: n.name })), deadly: true });
    const f = new Fight(t); f.resume(); play(f, t);
    if (t.fightOver?.result === "victory") wins++;
    if (t.s.characters.some((c) => c.hp === 0)) downs++;
  }
  return { win: Math.round((100 * wins) / runs), someoneDown: Math.round((100 * downs) / runs) };
}

describe("balance at level 1", () => {
  it("is fair for two characters and for one alone", () => {
    const duo = ["sorcerer", "barbarian"], solo = ["sorcerer"];
    const table = {
      "duo, 2 burrbugs (CR 1/4)": winRate(duo, ["burrbug", "burrbug"]),
      "duo, 2 mosswolves (CR 1/2)": winRate(duo, ["mosswolf", "mosswolf"]),
      "duo, 3 mosswolves (CR 3/4)": winRate(duo, ["mosswolf", "mosswolf", "mosswolf"]),
      "duo, 1 thorn stag (CR 1/2)": winRate(duo, ["thorn-stag"]),
      "duo, 1 barkbear (CR 1)": winRate(duo, ["barkbear"]),
      "solo sorcerer, 1 burrbug (CR 1/8)": winRate(solo, ["burrbug"]),
      "solo sorcerer, 1 mosswolf (CR 1/4)": winRate(solo, ["mosswolf"]),
      "solo sorcerer, 2 mosswolves (CR 1/2)": winRate(solo, ["mosswolf", "mosswolf"]),
      "solo barbarian, 1 mosswolf (CR 1/4)": winRate(["barbarian"], ["mosswolf"]),
    };
    if (process.env.SHOW) throw new Error(JSON.stringify(table, null, 1));
    expect(table["duo, 2 burrbugs (CR 1/4)"].win).toBeGreaterThan(85);
    expect(table["duo, 2 mosswolves (CR 1/2)"].win).toBeGreaterThan(70);
    expect(table["solo sorcerer, 1 burrbug (CR 1/8)"].win).toBeGreaterThan(65);
  }, 120_000);
});
