import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCharacter } from "../engine/character";
import { Turn } from "../engine/turn";
import type { Character } from "../engine/types";
import { chain, generate, resetCooldowns, type Reply, type Request } from "./models";
import { clean, fileForDm, runDm, TOOL_DEFS, transcript } from "./run";

function turn(dice: number[] = []) {
  const b = buildCharacter({ name: "Ren", species: "dwarf", class: "barbarian", background: "soldier", scores: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 }, boosts: { str: 2, con: 1 }, skills: ["perception", "survival"], classKit: 0, bgKit: 0 });
  const c = { ...b.character, id: "c1", campaign_id: "k", owner_id: "u", minute: 480, day_done: false } as Character;
  const q = [...dice];
  return new Turn({ campaign: { id: "k" }, scene: { id: "s", title: "t", location: "", day: 1, minute: 480 }, characters: [c], items: [], npcs: [], lastId: 0 } as never, () => q.shift()!);
}
const reply = (text: string, calls: [string, unknown][] = [], model = "m"): Reply => ({ text, calls: calls.map(([name, args], i) => ({ id: `x${i}`, name, args })), raw: { model, content: null }, tokensIn: 1, tokensOut: 1 });
function script(...replies: Reply[]) {
  const seen: Request[] = [];
  return { seen, generate: async (_m: string[], req: Request) => { seen.push(structuredClone(req)); const r = replies.shift(); if (!r) throw new Error("no more replies"); return r; } };
}
const run = (t: Turn, s: ReturnType<typeof script>) => runDm({ turn: t, system: "sys", context: "ctx", history: [], cue: "go", models: ["m"], onAttempt: () => {}, generate: s.generate });

describe("runDm", () => {
  it("finishes in one request when nothing is rolled", async () => {
    const t = turn(), s = script(reply("The rain stops.", [["advance_time", { minutes: 10 }]]));
    expect(await run(t, s)).toBe("The rain stops.");
    expect(t.s.scene.minute).toBe(490);
    expect(s.seen).toHaveLength(1);
  });
  it("feeds rolls back before accepting narration", async () => {
    const t = turn([18]), s = script(reply("You probably succeed!", [["roll_check", { character: "Ren", skill: "athletics", dc: 12, reason: "climb" }]]), reply("Ren hauls up."));
    expect(await run(t, s)).toBe("Ren hauls up.");
    expect(JSON.stringify(s.seen[1].entries)).toContain('"success":true');
  });
  it("keeps the first narration while fixing failed bookkeeping", async () => {
    const t = turn(), s = script(reply("Ren pays.", [["change_money", { character: "Ren", cp: -999999, reason: "x" }]]), reply("done"));
    expect(await run(t, s)).toBe("Ren pays.");
  });
  it("cuts rules notes and requests to roll, and keeps the story", () => {
    const text = "Three people sit around a fire. They haven't seen you.\n\nPlease roll a Dexterity (Stealth) check for Minrei and Ozias if you wish to slip past them unnoticed.\n\n*Note: Since Minrei and Ozias are wearing Chain Mail, these checks will be made with Disadvantage.*";
    expect(clean(text)).toBe("Three people sit around a fire. They haven't seen you.");
    expect(clean("\"Roll a die,\" she says. \"Make a wish.\"")).toContain("Roll a die");
    expect(clean("Note: everything")).toBe("Note: everything");
  });
  it("drops stray divider lines", async () => {
    expect(await run(turn(), script(reply("It ends.\n\n***")))).toBe("It ends.");
  });
  it("stops a model that never narrates", async () => {
    const t = turn(Array(20).fill(5));
    const s = script(...Array.from({ length: 5 }, () => reply("", [["roll_dice", { who: "x", dice: "1d6", reason: "y" }]])), reply("At last."));
    expect(await run(t, s)).toBe("At last.");
    expect(s.seen.at(-1)!.tools).toHaveLength(0);
  });
  it("rejects empty replies", async () => { await expect(run(turn(), script(reply("")))).rejects.toThrow(/empty/); });
});

describe("fileForDm", () => {
  it("files what the DM forgot, and can't roll, damage or award anything", async () => {
    const t = turn();
    const s = script(reply("", [["save_npc", { name: "Hob" }], ["award_xp", { character: "Ren", amount: 500, reason: "x" }], ["apply_damage", { target: "Ren", dice: "9", type: "x", reason: "x" }]]));
    await fileForDm({ turn: t, context: "", recent: "", narration: "Hob nods.", models: ["m"], onAttempt: () => {}, generate: s.generate });
    expect(t.s.npcs).toHaveLength(1);
    expect(t.s.characters[0]).toMatchObject({ xp: 0, hp: t.s.characters[0].max_hp });
    expect(s.seen[0].tools.some((x) => x.name === "roll_check")).toBe(false);
  });
});

describe("transcript", () => {
  it("labels speakers and merges neighbours", () => {
    const e = transcript([
      { kind: "dm", body: "A door.", data: {}, character_id: null },
      { kind: "player", body: "I knock", data: {}, character_id: "a" },
      { kind: "pass", body: "", data: {}, character_id: "b" },
    ], { a: "Ren", b: "Mio" });
    expect(e).toEqual([{ role: "model", text: "A door.", calls: [] }, { role: "user", text: "[Ren] I knock\n[Mio holds back this turn.]" }]);
  });
});

describe("models", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); resetCooldowns(); });
  it("skips providers with no key", () => {
    vi.stubEnv("GEMINI_API_KEY", ""); vi.stubEnv("MISTRAL_API_KEY", "k");
    expect(chain("gemini:a,mistral:b")).toEqual(["mistral:b"]);
  });
  it("falls back to the next model on a rate limit", async () => {
    vi.stubEnv("GEMINI_API_KEY", "k");
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => {
      urls.push(u);
      return urls.length === 1 ? new Response(JSON.stringify({ error: { message: "quota" } }), { status: 429 })
        : new Response(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ thought: true, text: "hmm" }, { text: "Hi" }, { functionCall: { name: "x", args: { a: 1 } } }] } }] }));
    });
    const tries: unknown[] = [];
    const r = await generate(["gemini:one", "gemini:two"], { system: "", entries: [], tools: [] }, (a) => tries.push(a));
    expect(r).toMatchObject({ text: "Hi", calls: [{ name: "x", args: { a: 1 } }], raw: { model: "gemini:two" } });
    expect(tries).toHaveLength(2);
    // The model that failed is now tried last.
    await generate(["gemini:one", "gemini:two"], { system: "", entries: [], tools: [] }, () => {});
    expect(urls.at(-1)).toContain("/two:");
  });
  it("explains a missing key", async () => { await expect(generate([], { system: "", entries: [], tools: [] }, () => {})).rejects.toThrow(/GEMINI_API_KEY/); });
  it("gives every tool an object schema", () => { for (const t of TOOL_DEFS) expect(t.parameters, t.name).toMatchObject({ type: "object" }); });
});
