import { describe, expect, it } from "vitest";
import monsters from "@/data/srd/monsters.json";
import { parseActions, parseSpell } from "./abilities";
import { attacks, buildCharacter, type CharacterInput, CLASS_CHOICES, spellAllowances } from "./character";
import { Fight, type Op } from "./combat";
import type { Rng } from "./dice";
import { canStop, type Combat, coverBonus, current, feet, inArea, makeMap, reachable, SETTINGS, standing } from "./grid";
import { CLASSES, SPELLS } from "./srd";
import { type GameState, Turn } from "./turn";
import type { Character, Item, Npc } from "./types";
import { CREATURES } from "./world";

const seeded = (seed: number): Rng => { let h = seed * 2654435761 + 1; return (n) => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % n) + 1; }; };
const FIGHTER: CharacterInput = { name: "Ren", species: "orc", class: "fighter", background: "soldier", scores: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 }, boosts: { str: 2, con: 1 }, skills: ["perception", "survival"], classChoice: "defense", classKit: 0, bgKit: 0 };
function hero(cls: string, name: string, id: string): { c: Character; items: Item[] } {
  const cl = CLASSES.find((x) => x.index === cls)!, skills = cl.skillOptions.filter((s) => !["athletics", "intimidation"].includes(s)).slice(0, cl.skillChoose);
  const classChoice = CLASS_CHOICES[cls]?.options[0].value ?? null;
  const spells = Object.fromEntries(spellAllowances({ class: cls, background: "soldier", classChoice: classChoice ?? undefined }).map((a) => [a.key, [0, 1].flatMap((lv) => [...SPELLS.filter((s) => s.level === lv && s.classes.includes(a.list))].sort((x, y) => Number(!!parseSpell(y)) - Number(!!parseSpell(x))).slice(0, lv ? a.level1 : a.cantrips).map((s) => s.index))]));
  const b = buildCharacter({ ...FIGHTER, name, class: cls, skills, expertise: cls === "rogue" ? skills.slice(0, 2) : [], classChoice, spells });
  return { c: { ...b.character, id, campaign_id: "k", owner_id: id } as Character, items: b.items.map((x, i) => ({ ...x, id: `${id}-${i}`, campaign_id: "k", character_id: id })) };
}
const npc = (name: string, srd: string | null, hp = 7, ac = 12): Npc => ({ id: name === "Goblin" ? "n-Goblin" : `n-${[...name].reduce((t, c) => t * 31 + c.charCodeAt(0), 7)}`, name, description: "", secret: "SECRET", attitude: "", location: "", srd, ac, hp, max_hp: hp, conditions: [], dead: false });
function setup(heroes: { c: Character; items: Item[] }[], npcs: Npc[], rng: Rng) {
  return new Turn({ campaign: { id: "k", name: "n", premise: "" }, scene: { id: "s", title: "t", location: "l", day: 1, minute: 480, combat: null }, characters: heroes.map((h) => h.c), items: heroes.flatMap((h) => h.items), npcs, lastId: 0, art: [], usedArt: [], met: [] } as unknown as GameState, rng);
}
/** A flat map with one hero and one goblin at chosen spots, hero to act. */
function duel(hx = 2, hy = 5, gx = 3, gy = 5, dice: number[] = [], over: Partial<Npc> = {}, h = hero("fighter", "Ren", "a")) {
  const t = setup([h], [{ ...npc("Goblin", "goblin-warrior", 30), ...over }], seeded(3));
  Fight.start(t, { setting: "meadow", distance: "near", enemies: [{ name: "Goblin" }], deadly: true });
  const c = t.s.scene.combat!;
  c.rows = Array.from({ length: 10 }, () => ".".repeat(14));
  c.order.sort((a) => (a.kind === "pc" ? -1 : 1));
  Object.assign(c.order[0], { x: hx, y: hy }); Object.assign(c.order[1], { x: gx, y: gy });
  const q = [...dice];
  (t as unknown as { rng: Rng }).rng = (n) => { const v = q.shift(); if (v === undefined) return Math.ceil(n / 2); return v; };
  t.messages.length = 0;
  const f = new Fight(t); f.resume();
  return { t, f, c, me: c.order[0], foe: c.order[1], id: "n-Goblin" };
}

describe("grid", () => {
  it("makes connected maps for every setting", () => {
    for (const s of SETTINGS) for (let i = 1; i < 40; i++) {
      const rows = makeMap(s, seeded(i));
      expect(rows).toHaveLength(10); expect(rows.every((r) => r.length === 14 && /^[.#~o]+$/.test(r))).toBe(true);
    }
  });
  it("counts rough ground double, walks round walls and not through enemies", () => {
    const { c, me, foe } = duel(0, 0, 1, 1);
    c.rows = [".~.", ".#.", "..."]; foe.x = 2; foe.y = 2;
    const m = reachable(c, me, 100);
    expect(m.get("1,0")!.cost).toBe(10);
    expect(m.get("2,1")!.cost).toBe(15);
    expect(m.has("1,1")).toBe(false);
    expect(m.has("2,2")).toBe(false);
  });
  it("measures distance, cover and areas", () => {
    const { c, me, foe } = duel(0, 0, 6, 0);
    expect(feet(me, foe)).toBe(30);
    c.rows[0] = "...o..........";
    expect(coverBonus(c, me, foe)).toBe(2);
    Object.assign(foe, { x: 2, y: 1 });
    expect(inArea(c, me, { x: 3, y: 1 }, "cone", 15).map((x) => x.id)).toContain(foe.id);
    Object.assign(foe, { x: 0, y: 3 });
    expect(inArea(c, me, { x: 3, y: 0 }, "cone", 15)).toHaveLength(0);
  });
});

describe("turn rules", () => {
  it("allows one attack per action, and no second", () => {
    const { f, t } = duel(2, 5, 3, 5, [15, 3, 3]);
    f.act("a", { op: "attack", weapon: "Greatsword", target: "n-Goblin" });
    expect(t.s.npcs[0].hp).toBe(30 - 9);
    expect(() => f.act("a", { op: "attack", weapon: "Greatsword", target: "n-Goblin" })).toThrow(/already used your action/);
    expect(() => f.act("a", { op: "do", what: "dodge" })).toThrow(/already used/);
  });
  it("gives two attacks at level 5, and Action Surge works once", () => {
    const h = hero("fighter", "Ren", "a"); h.c.level = 5; h.c.uses["Action Surge"] = { max: 1, used: 0, reset: "short" };
    const { f } = duel(2, 5, 3, 5, [], { hp: 300, max_hp: 300 }, h);
    const hit = () => f.act("a", { op: "attack", weapon: "Greatsword", target: "n-Goblin" });
    hit(); hit(); expect(hit).toThrow();
    f.act("a", { op: "do", what: "action surge" });
    hit(); hit(); expect(hit).toThrow();
    expect(() => f.act("a", { op: "do", what: "action surge" })).toThrow();
  });
  it("only lets you act on your turn", () => {
    const { f } = duel();
    expect(() => f.act("b", { op: "end" })).toThrow(/turn/);
  });
  it("enforces movement and range", () => {
    const { f, c, me } = duel(0, 5, 12, 5);
    expect(() => f.act("a", { op: "attack", weapon: "Greatsword", target: "n-Goblin" })).toThrow(/Move closer/);
    expect(() => f.act("a", { op: "move", x: 8, y: 5 })).toThrow(/can't reach/);
    f.act("a", { op: "move", x: 4, y: 5 });
    expect(me.x).toBe(4); expect(c.now.move).toBe(10);
    f.act("a", { op: "do", what: "dash" });
    expect(c.now.move).toBe(40);
  });
  it("provokes an opportunity attack when leaving reach, unless you disengage", () => {
    const a = duel(2, 5, 3, 5, [19, 4]);
    a.f.act("a", { op: "move", x: 0, y: 5 });
    expect(a.t.s.characters[0].hp).toBeLessThan(a.t.s.characters[0].max_hp);
    expect(a.foe.reaction).toBe(false);
    const b = duel(2, 5, 3, 5);
    b.f.act("a", { op: "do", what: "disengage" });
    b.f.act("a", { op: "move", x: 0, y: 5 });
    expect(b.foe.reaction).toBe(true);
  });
  it("spends ammunition and returns thrown weapons after a win", () => {
    const { f, t } = duel(2, 5, 6, 5, [19, 6, 1, 1], { hp: 3, max_hp: 3 });
    const before = t.s.items.find((i) => i.name === "Javelin")!.qty;
    f.act("a", { op: "attack", weapon: "Javelin", target: "n-Goblin" });
    expect(f.over).toBe(true);
    expect(t.s.items.find((i) => i.name === "Javelin")!.qty).toBe(before);
  });
  it("crits double the dice, and natural 1 always misses", () => {
    const { f, t } = duel(2, 5, 3, 5, [20, 6, 6, 6, 6]);
    f.act("a", { op: "attack", weapon: "Greatsword", target: "n-Goblin" });
    expect(t.s.npcs[0].hp).toBe(30 - 27);
    const b = duel(2, 5, 3, 5, [1], { ac: 1 });
    b.f.act("a", { op: "attack", weapon: "Greatsword", target: "n-Goblin" });
    expect(b.t.s.npcs[0].hp).toBe(30);
  });
  it("wins, awards XP once and clears the fight", () => {
    const { f, t } = duel(2, 5, 3, 5, [19, 6, 6], { hp: 1, max_hp: 1 });
    f.act("a", { op: "attack", weapon: "Greatsword", target: "n-Goblin" });
    expect(t.fightOver?.result).toBe("victory");
    expect(t.s.scene.combat).toBeNull();
    expect(t.s.characters[0].xp).toBe(50);
  });
  it("stops fleeing from the middle, and lets you leave at the edge", () => {
    const { f } = duel(5, 5, 12, 5);
    expect(() => f.act("a", { op: "flee" })).toThrow(/edge/);
    f.act("a", { op: "move", x: 0, y: 5 });
    f.act("a", { op: "flee" });
    expect(f.over).toBe(true);
  });
  it("rolls death saves for someone who's down, and ends in defeat when everyone is", () => {
    const { f, t } = duel(2, 5, 3, 5, [19, 19]);
    t.s.characters[0].hp = 1;
    f.act("a", { op: "end" });
    expect(t.s.characters[0].hp).toBe(0);
    expect(t.fightOver?.result).toBe("defeat");
  });
});

describe("spells", () => {
  it("reads every damage and healing spell without nonsense", () => {
    const ok = SPELLS.filter((s) => parseSpell(s));
    expect(ok.length).toBeGreaterThan(60);
    for (const s of ok) { const p = parseSpell(s)!; expect(p.dice, s.index).toMatch(/^\d+d\d+(\+\d+)?$/); if (p.how === "save") expect(p.ability, s.index).toBeTruthy(); if (p.shape !== "single") expect(p.size, s.index).toBeGreaterThan(0); }
  });
  it.each([
    ["fire-bolt", { how: "attack", dice: "1d10", range: 120 }], ["sacred-flame", { how: "save", ability: "dex", half: false, shape: "single" }], ["burning-hands", { how: "save", shape: "cone", size: 15, half: true }],
    ["thunderwave", { how: "save", shape: "cube", ability: "con" }], ["cure-wounds", { how: "heal", dice: "2d8", addMod: true }], ["healing-word", { how: "heal", time: "bonus" }], ["magic-missile", { how: "auto", count: 3 }],
    ["fireball", { how: "save", shape: "sphere", size: 20, dice: "8d6" }], ["chromatic-orb", { how: "attack", dice: "3d8" }], ["acid-splash", { how: "save", shape: "sphere", size: 5 }],
  ])("%s", (id, want) => { expect(parseSpell(SPELLS.find((s) => s.index === id)!)).toMatchObject(want); });
  it("leaves complicated spells to the DM", () => { for (const id of ["bless", "sleep", "fly", "charm-person"]) expect(parseSpell(SPELLS.find((s) => s.index === id)!), id).toBeNull(); });
  it("casts, spends the slot and the action", () => {
    const h = hero("sorcerer", "Ozi", "a"); h.c.spells = ["burning-hands", "fire-bolt"];
    const { f, t, c } = duel(2, 5, 4, 5, [3, 6, 6, 6], {}, h);
    f.act("a", { op: "cast", spell: "burning-hands", slot: 1, x: 4, y: 5 });
    expect(t.s.npcs[0].hp).toBe(30 - 18);
    expect(t.s.characters[0].slots["1"].used).toBe(1);
    expect(c.now.action).toBe(false);
    expect(() => f.act("a", { op: "cast", spell: "fire-bolt", slot: 0, target: "n-Goblin" })).toThrow(/action/);
  });
  it("doesn't waste a slot on an empty area or an unknown spell", () => {
    const h = hero("sorcerer", "Ozi", "a"); h.c.spells = ["burning-hands"];
    const { f, t } = duel(2, 5, 12, 5, [], {}, h);
    expect(() => f.act("a", { op: "cast", spell: "burning-hands", slot: 1, x: 3, y: 5 })).toThrow(/Nobody/);
    expect(() => f.act("a", { op: "cast", spell: "fireball", slot: 3, x: 3, y: 5 })).toThrow(/know/);
    expect(t.s.characters[0].slots["1"].used).toBe(0);
  });
});

describe("monsters", () => {
  it("reads an attack for nearly every creature", () => {
    for (const c of CREATURES.filter((x) => !["capling"].includes(x.slug))) expect(parseActions(c.actions).some((a) => a.kind === "strike"), c.slug).toBe(true);
    const some = monsters.filter((m) => m.cr <= 5), ok = some.filter((m) => parseActions(m.actions).some((a) => a.kind === "strike"));
    expect(ok.length / some.length).toBeGreaterThan(0.95);
    for (const m of monsters) for (const a of parseActions(m.actions)) if (a.kind === "strike") for (const d of a.damage) expect(d, m.index).toMatch(/^(\d+d\d+([+-]\d+)?|\d+)$/);
  });
  it.each([
    ["wolf", { bonus: 4, reach: 5, damage: ["1d6+2"], conditions: ["prone"] }], ["brown-bear", { bonus: 5, reach: 5 }], ["bandit-captain", { count: 2 }], ["spy", { damage: ["1d6+2", "2d6"] }],
  ])("%s", (id, want) => { expect(parseActions(monsters.find((m) => m.index === id)!.actions)[0]).toMatchObject(want); });
  it("only counts conditional goblin damage when it applies", () => { expect(parseActions(monsters.find((m) => m.index === "goblin-warrior")!.actions)[0]).toMatchObject({ damage: ["1d6+2"] }); });
  it("walks up and attacks by itself", () => {
    const { f, foe, me } = duel(2, 5, 9, 5);
    f.act("a", { op: "end" });
    expect(feet(foe, me)).toBeLessThanOrEqual(30);
    expect(current(f.c).id).toBe("a");
  });
  it("cowards run when hurt", () => {
    const { f, t, foe } = duel(2, 5, 11, 5);
    foe.tactic = "coward"; t.s.npcs[0].hp = 10;
    f.act("a", { op: "end" });
    expect(foe.gone === "fled" || f.over || foe.x > 11).toBe(true);
  });
});

describe("the DM's side", () => {
  it("starts fights only with saved enemies, once, and keeps secrets out of the public state", () => {
    const t = setup([hero("fighter", "Ren", "a")], [npc("Old Bram", "bandit", 11)], seeded(5));
    expect(t.call("start_combat", { setting: "road", enemies: [{ name: "Ghost" }], reason: "x" }).ok).toBe(false);
    expect(t.call("start_combat", { setting: "road", enemies: [{ name: "Old Bram", shown_as: "the masked man" }], reason: "x" }).ok).toBe(true);
    expect(t.call("start_combat", { setting: "road", enemies: [{ name: "Old Bram" }], reason: "x" }).ok).toBe(false);
    const pub = JSON.stringify([t.s.scene.combat, t.messages]);
    expect(pub).not.toMatch(/SECRET|Old Bram|"hp"|max_hp/);
    new Fight(t).resume();
    expect(JSON.stringify(t.messages)).not.toContain("Old Bram");
  });
  it("refuses unfair fights unless they were chosen", () => {
    const go = (extra: object) => setup([hero("sorcerer", "Ozi", "a")], [npc("w1", "mosswolf", 13), npc("w2", "mosswolf", 13)], seeded(2)).call("start_combat", { setting: "forest", enemies: [{ name: "w1" }, { name: "w2" }], reason: "x", ...extra });
    expect(go({}).ok).toBe(false);
    expect(go({ deadly: true }).ok).toBe(true);
    expect(go({ enemies: [{ name: "w1" }] }).ok).toBe(true);
  });
  it("can't attack for enemies, rest or skip time during a fight", () => {
    const { t } = duel();
    for (const [n, a] of [["npc_attack", { npc: "Goblin", target: "Ren", attack: "x", bonus: 1, damage: "1d4", damage_type: "x" }], ["advance_time", { minutes: 5 }], ["short_rest", { character: "Ren", hit_dice: 0 }]] as const) expect(t.call(n, a).ok, n).toBe(false);
  });
  it("can't give a player a second action", () => {
    const { t } = duel();
    expect(t.call("spend_action", { character: "Ren", what: "action" }).ok).toBe(true);
    expect(t.call("spend_action", { character: "Ren", what: "action" }).ok).toBe(false);
    expect(t.call("player_attack", { character: "Ren", attack: "Greatsword", target: "Goblin" }).ok).toBe(false);
  });
  it("charges an action for anything the DM resolves, once, and refuses when there's none", () => {
    const { t, c } = duel();
    expect(t.call("roll_check", { character: "Ren", skill: "intimidation", dc: 10, reason: "roar" }).ok).toBe(true);
    expect(c.now.action).toBe(false);
    expect(t.call("set_condition", { target: "Goblin", condition: "frightened", active: true }).ok).toBe(true);
    expect(c.now.bonus).toBe(true);
    const later = new Turn({ ...t.s, scene: { ...t.s.scene, combat: { ...t.s.scene.combat!, now: { move: 30, action: false, bonus: false, attacks: 0 } } } } as GameState);
    expect(later.call("roll_check", { character: "Ren", skill: "athletics", dc: 10, reason: "x" }).ok).toBe(false);
  });
  it("can end a fight by agreement", () => {
    const { t } = duel();
    expect(t.call("end_combat", { outcome: "The goblin surrenders." }).ok).toBe(true);
    expect(t.s.scene.combat).toBeNull();
  });
});

describe("fuzz", () => {
  it("never reaches an illegal state in 400 random fights", () => {
    const pick = <T,>(r: Rng, l: T[]) => l[r(l.length) - 1];
    const ends: Record<string, number> = {};
    for (let seed = 1; seed <= 400; seed++) {
      const r = seeded(seed), dice = seeded(seed * 7 + 1);
      const heroes = [hero(pick(r, CLASSES).index, "Ren", "a"), hero(pick(r, CLASSES).index, "Mio", "b")];
      const foes = Array.from({ length: r(4) }, (_, i) => { const c = pick(r, CREATURES); return npc(`Foe ${i}`, c.slug, c.hp, c.ac); });
      const t = setup(heroes, [...foes, npc("Pal", "guard", 11, 16)], dice);
      Fight.start(t, { setting: pick(r, SETTINGS), distance: pick(r, ["close", "near", "far"] as const), enemies: foes.map((f) => ({ name: f.name, tactic: pick(r, ["brute", "skirmisher", "ranged", "pack", "coward"] as const) })), allies: r(2) === 1 ? [{ name: "Pal" }] : [], surprised: pick(r, ["players", "enemies", "nobody"] as const), deadly: true });
      const f = new Fight(t); f.resume();
      let steps = 0;
      while (!f.over && steps++ < 400) {
        const c: Combat = f.c, o = current(c);
        expect(o.kind).toBe("pc");
        const me = t.s.characters.find((x) => x.id === o.id)!;
        expect(me.hp, `seed ${seed}`).toBeGreaterThan(0);
        const before = { move: c.now.move, action: c.now.action };
        const foesUp = standing(c).filter((x) => x.side === "enemies"), target = pick(r, foesUp), spell = pick(r, me.spells.length ? me.spells : ["none"]);
        const goal = [...reachable(c, o, c.now.move).values()].filter((s) => canStop(c, o, s)).sort((a, b) => feet(a, target) - feet(b, target))[0];
        const op: Op = pick<Op>(r, [
          { op: "move", x: r(14) - 1, y: r(10) - 1 }, { op: "move", x: goal.x, y: goal.y }, { op: "attack", weapon: pick(r, attacks(me, t.s.items)).name, target: target.id, bonus: r(5) === 1 },
          { op: "attack", weapon: pick(r, attacks(me, t.s.items)).name, target: target.id }, { op: "cast", spell, slot: SPELLS.find((s) => s.index === spell)?.level ? 1 : 0, target: r(3) === 1 ? "b" : target.id, x: target.x, y: target.y },
          { op: "do", what: pick(r, ["dash", "disengage", "dodge", "stand", "rage", "second wind", "action surge", "escape", "potion"] as const) }, { op: "end" }, { op: "end" }, { op: r(10) === 1 ? "flee" : "end" },
        ]);
        try { f.act(o.id, op); } catch (e) { expect((e as Error).message, `seed ${seed}`).not.toMatch(/undefined|null|not a function|Cannot read|Not a dice|out of range: /); expect(c.now.move).toBeLessThanOrEqual(before.move + 60); }
        if (f.over) break;
        const spots = standing(f.c).map((x) => `${x.x},${x.y}`);
        expect(new Set(spots).size, `seed ${seed} two on one square`).toBe(spots.length);
        for (const x of standing(f.c)) { expect(f.c.rows[x.y]?.[x.x], `seed ${seed}`).toMatch(/[.~o]/); }
        expect(f.c.now.move).toBeGreaterThanOrEqual(0);
        for (const ch of t.s.characters) { expect(ch.hp).toBeGreaterThanOrEqual(0); expect(ch.hp).toBeLessThanOrEqual(ch.max_hp); for (const s of Object.values(ch.slots)) expect(s.used).toBeLessThanOrEqual(s.max); }
        expect(t.s.items.every((i) => i.qty > 0)).toBe(true);
      }
      const end = t.fightOver?.result ?? "unfinished"; ends[end] = (ends[end] ?? 0) + 1;
      JSON.parse(JSON.stringify(t.changes()));
    }
    expect(ends.victory).toBeGreaterThan(60);
    expect(ends.unfinished ?? 0).toBeLessThan(20);
    console.log("fight outcomes", ends);
  }, 120_000);
});
