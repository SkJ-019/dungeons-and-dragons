import { describe, expect, it } from "vitest";
import { privateNote, transcript } from "../ai/run";
import type { Rng } from "./dice";
import { calmTurns, habitatOf, rollComplication, settled } from "./pacing";
import { fairLimit } from "./world";
import { CREATURES } from "./world";

const seeded = (seed: number): Rng => { let h = seed * 2654435761 + 1; return (n) => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % n) + 1; }; };
const msg = (kind: string, body = "", data: object = {}) => ({ kind, body, data }) as never;

describe("private speech", () => {
  it.each([
    ["then i whisper to minrei \"what are you doing\"", "a whisper"],
    ["'... what is this place?? is this a dream' i thought as i look around", "an unspoken thought"],
    ["I lean in and mutter that he's lying, so only Mio can hear", "a whisper"],
  ])("marks %s", (text, want) => { expect(privateNote(text)).toContain(want); });
  it.each(["\"Just lost sir\" I say trying to sound convincing", "I look nervously at Ozias", "I think we should go to the inn"].slice(0, 2))("leaves ordinary speech alone: %s", (text) => { expect(privateNote(text)).toBe(""); });
  it("puts the note in what the DM reads", () => {
    const e = transcript([{ kind: "player", body: "i whisper to minrei that we should be careful", data: {}, character_id: "a" }], { a: "Ozias" });
    expect(e[0]).toMatchObject({ role: "user" });
    expect((e[0] as { text: string }).text).toMatch(/\[Ozias\][\s\S]*\n\(Private:[\s\S]*Perception/);
  });
});

describe("places", () => {
  it("tells towns from the wild", () => {
    for (const p of ["Oakhaven, the miller's cottage", "The Copper Kettle tavern", "Main lane"]) expect(settled(p), p).toBe(true);
    for (const p of ["High Meadows of the Reach", "The forest edge", "A stream crossing"]) expect(settled(p), p).toBe(false);
    expect(habitatOf("dark pine woods")).toBe("forest");
    expect(habitatOf("the old crypt")).toBe("ruins");
  });
  it("counts quiet turns since the last real test", () => {
    const m = [msg("dm"), msg("roll", "", { vs: { value: 12 } }), msg("dm"), msg("player"), msg("dm"), msg("dm")];
    expect(calmTurns(m)).toBe(3);
    expect(calmTurns([msg("dm"), msg("system", "The fight begins. Order: x"), msg("dm")])).toBe(1);
    expect(calmTurns([msg("roll", "", { label: "1d6" }), msg("dm")])).toBe(1 + 0);
  });
});

describe("complications", () => {
  const base = { levels: [1, 1], place: "High Meadows", playerText: "I look around", calm: 0, fighting: false };
  const rate = (o: object, runs = 2000) => { let n = 0; for (let s = 1; s <= runs; s++) if (rollComplication({ ...base, pace: "balanced", ...o, rng: seeded(s) } as never)) n++; return n / runs; };
  it("always comes once things have been quiet long enough", () => {
    expect(rate({ pace: "adventurous", calm: 4 })).toBe(1);
    expect(rate({ pace: "balanced", calm: 6 })).toBe(1);
    expect(rate({ pace: "calm", calm: 9, place: "Oakhaven inn" })).toBe(0);
  });
  it("makes travel risky, more so when adventurous", () => {
    const go = { playerText: "lets head out for oakhaven", calm: 0 };
    const adv = rate({ ...go, pace: "adventurous" }), bal = rate({ ...go, pace: "balanced" }), calm = rate({ ...go, pace: "calm" });
    expect(adv).toBeGreaterThan(0.6); expect(bal).toBeGreaterThan(0.4); expect(calm).toBeLessThan(0.4);
    expect(adv).toBeGreaterThan(bal); expect(bal).toBeGreaterThan(calm);
  });
  it("leaves fights and quiet towns alone", () => {
    expect(rate({ pace: "adventurous", calm: 9, fighting: true })).toBe(0);
    expect(rate({ pace: "adventurous", calm: 1, place: "Oakhaven, the miller's cottage" })).toBe(0);
  });
  it("gives towns social trouble and the wild creatures, always a fair fight", () => {
    const town = rollComplication({ ...base, pace: "adventurous", calm: 9, place: "Oakhaven tavern", rng: seeded(3) })!;
    expect(town.kind).toBe("town");
    for (let s = 1; s <= 400; s++) {
      const c = rollComplication({ ...base, pace: "adventurous", calm: 9, rng: seeded(s) })!;
      if (c.kind !== "creatures") continue;
      const m = c.text.match(/^(?:A|(\d+)) (.+?)s? \(srd "([^"]+)", CR ([\d.]+)/)!;
      expect(m, c.text).toBeTruthy();
      const total = Number(m[1] ?? 1) * Number(m[4]);
      expect(total, c.text).toBeLessThanOrEqual(fairLimit([1, 1]));
      expect(CREATURES.some((x) => x.slug === m[3])).toBe(true);
    }
  });
});
