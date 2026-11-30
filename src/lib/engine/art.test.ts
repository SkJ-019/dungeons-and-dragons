import { describe, expect, it } from "vitest";
import { stateBlock } from "../ai/prompt";
import { buildCharacter } from "./character";
import { type GameState, Turn } from "./turn";
import type { Art, Character } from "./types";

const art = (o: Partial<Art>): Art => ({ id: "a1", slug: "bell-hag", kind: "monster", mode: "specific", name: "Old Tamsin", hook: "Collects bells.", look: "A stooped woman.", lore: "She drowned the choir.", tags: [], srd: "green-hag", cr: 3, ac: 15, max_hp: 60, actions: [{ name: "Toll", desc: "DC 12" }], loot: "a silver bell", ...o });
const pool = art({ id: "a2", slug: "guard-1", kind: "npc", mode: "pool", name: "guard-1", lore: "", tags: ["guard", "human"], srd: "guard", ac: null, max_hp: null, actions: [], cr: null });
function turn(over: Partial<GameState> = {}) {
  const b = buildCharacter({ name: "Ren", species: "dwarf", class: "barbarian", background: "soldier", scores: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 }, boosts: { str: 2, con: 1 }, skills: ["perception", "survival"], classKit: 0, bgKit: 0 });
  const c = { ...b.character, id: "c1", campaign_id: "k", owner_id: "u1" } as Character;
  return new Turn({ campaign: { id: "k", name: "n", premise: "" }, scene: { id: "s", title: "t", location: "l", day: 2, minute: 480 }, characters: [c, { ...c, id: "c2", owner_id: "u2", name: "Mio" }], items: [], npcs: [], lastId: 0, art: [art({}), pool], usedArt: [], met: [], ...over } as never);
}
const faces = (t: Turn) => t.messages.filter((m) => m.data && "npc" in m.data);

describe("art library", () => {
  it("brings in a specific character with their own stats and secret", () => {
    const t = turn();
    expect(t.call("save_npc", { name: "Tamsin", art: "bell-hag" })).toMatchObject({ ok: true, result: { ac: 15, hp: "60/60" } });
    expect(t.changes().npcs[0]).toMatchObject({ art_id: "a1", srd: "green-hag" });
    expect(t.changes().npcs[0].secret).toContain("drowned the choir");
  });
  it("uses each specific character once per campaign, pool faces freely", () => {
    expect(turn({ usedArt: ["a1"] }).call("save_npc", { name: "X", art: "bell-hag" }).ok).toBe(false);
    const t = turn();
    for (const name of ["Hob", "Bram"]) expect(t.call("save_npc", { name, art: "guard-1" }).ok).toBe(true);
    expect(t.call("save_npc", { name: "Y", art: "nope" }).ok).toBe(false);
  });
  it("keeps an NPC's face once set", () => {
    const t = turn();
    t.call("save_npc", { name: "Hob", art: "guard-1" });
    t.call("save_npc", { name: "Hob", art: "bell-hag" });
    expect(t.s.npcs[0].art_id).toBe("a2");
  });
  it("shows a face once, to everyone present, under the name they know", () => {
    const t = turn();
    t.call("save_npc", { name: "Tamsin", art: "bell-hag" });
    t.call("show_npc", { name: "Tamsin", shown_as: "the toll woman" });
    t.call("show_npc", { name: "Tamsin", shown_as: "the toll woman" });
    expect(faces(t)).toHaveLength(1);
    expect(t.changes().met).toHaveLength(2);
    t.call("show_npc", { name: "Tamsin" });
    expect(faces(t)).toHaveLength(1);
    expect(t.changes().met.every((m) => m.shown_as === "Tamsin")).toBe(true);
  });
  it("shows anyone named in the narration, but nobody unnamed", () => {
    const t = turn();
    t.call("save_npc", { name: "Tamsin", art: "bell-hag" });
    t.showNamed("A stooped figure waits.");
    expect(faces(t)).toHaveLength(0);
    t.showNamed("\"I'm Tamsin,\" she says.");
    expect(faces(t)).toHaveLength(1);
  });
  it("saves library characters the DM named but forgot to file", () => {
    const t = turn();
    t.saveNamed("A woman waves. \"Old Tamsin,\" she says.");
    t.showNamed("A woman waves. \"Old Tamsin,\" she says.");
    expect(t.s.npcs[0]).toMatchObject({ name: "Old Tamsin", art_id: "a1" });
    expect(faces(t)).toHaveLength(1);
    const v = turn();
    v.saveNamed("An old tamsin leaf. Old Tamsinwood lies east.");
    expect(v.s.npcs).toHaveLength(0);
    const u = turn({ usedArt: ["a1"] });
    u.saveNamed("Old Tamsin again.");
    expect(u.s.npcs).toHaveLength(0);
  });
  it("never puts secrets or art ids in what players can read", () => {
    const t = turn();
    t.call("save_npc", { name: "Tamsin", art: "bell-hag" });
    t.call("show_npc", { name: "Tamsin" });
    expect(JSON.stringify([t.messages, t.changes().met])).not.toMatch(/drowned|silver bell|bell-hag|"a1"/);
  });
  it("hides used characters from the DM's list", () => {
    const p = (used: string[]) => stateBlock({ state: turn({ usedArt: used }).s, facts: [], others: [], summaries: [] });
    expect(p([])).toContain("bell-hag");
    expect(p(["a1"])).not.toContain("bell-hag");
    expect(p(["a1"])).toContain("guard-1");
  });
});
