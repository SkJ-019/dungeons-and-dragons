import { type ToolName, TOOLS, type Turn } from "../engine/turn";
import type { Message, RollData } from "../engine/types";
import { type Attempt, type Entry, generate, ModelError, type Reply, type Request, toolSchema } from "./models";

export const TOOL_DEFS = Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.desc, parameters: toolSchema(t.schema) }));
const MAX_ROUNDS = 6;

type Generate = (models: string[], req: Request, onAttempt: (a: Attempt) => void) => Promise<Reply>;

const WHISPER = /\b(whisper(s|ed|ing)?|under (my|his|her|their) breath|mutter(s|ed|ing)?|quietly (to|tell|say|ask)|lean(s|ed)? in (close )?(and|to)|so (only|that only) \w+ (can )?hear|without (the others|anyone|them) hearing|mouth(s|ed)? (the words|to))\b/i;
const THOUGHT = /\b(i (thought|think|wonder(ed)?|realize[d]?)|thinking to (myself|himself|herself|themselves)|(my|his|her|their) (inner )?thoughts?|to (myself|himself|herself|themselves))\b/i;
/** Tells the DM, every time, that some of what a player wrote can't be heard by anyone else. */
export function privateNote(body: string): string {
  const w = WHISPER.test(body), t = THOUGHT.test(body);
  if (!w && !t) return "";
  return `\n(Private: this message contains ${w && t ? "a whisper and an unspoken thought" : w ? "a whisper" : "an unspoken thought"}. ${t ? "Thoughts are known only to the thinker. " : ""}${w ? "A whisper is heard only by the person it's meant for; an NPC nearby could only catch it with a Wisdom (Perception) check against the speaker's Dexterity (Stealth), so don't have NPCs react to it unless you roll for it." : ""})`;
}

/** Removes things a narrator shouldn't say: dividers, rules notes, and requests for players to roll (they can't; the DM rolls). */
export function clean(text: string): string {
  const out = text.split(/\n{2,}/).filter((p) => !/^\W*(note|ooc|dm note|gm note|rules?)\b|\bplease roll\b|\b(roll|make) (a|an) [\w ()]{0,40}\b(check|save|saving throw)\b(?! to\b)|\bwith disadvantage\b.*\bchain mail\b|^\s*(\*{3,}|-{3,})\s*$/i.test(p.trim()));
  return out.join("\n\n").trim() || text.trim();
}

/** Turns the scene's messages into a transcript the model can read. */
export function transcript(messages: Pick<Message, "kind" | "body" | "data" | "character_id">[], names: Record<string, string>): Entry[] {
  const out: Entry[] = [];
  const user = (text: string) => {
    const last = out.at(-1);
    if (last?.role === "user") last.text += `\n${text}`; else out.push({ role: "user", text });
  };
  for (const m of messages) {
    const who = m.character_id ? names[m.character_id] ?? "Someone" : "";
    if (m.kind === "dm") { const last = out.at(-1); if (last?.role === "model") last.text += `\n\n${m.body}`; else out.push({ role: "model", text: m.body, calls: [] }); }
    else if (m.kind === "player") user(`[${who}] ${m.body}${privateNote(m.body)}`);
    else if (m.kind === "pass") user(`[${who} holds back this turn.]`);
    else if (m.kind === "system") { if (m.body) user(`(${m.body})`); }
    else { const d = m.data as RollData; user(`(Roll: ${d.who}, ${d.label}: ${d.total}${d.outcome ? `, ${d.outcome}` : ""})`); }
  }
  return out;
}

/** Runs the DM until it has narrated, applying tool calls to `turn` as it goes. */
export async function runDm(o: { turn: Turn; system: string; context: string; history: Entry[]; cue: string; models: string[]; onAttempt: (a: Attempt) => void; signal?: AbortSignal; generate?: Generate }): Promise<string> {
  const gen = o.generate ?? generate;
  const entries: Entry[] = [{ role: "user", text: o.context }, ...(o.history[0]?.role === "model" ? [] : [{ role: "model" as const, text: "Understood.", calls: [] }]), ...o.history];
  const last = entries.at(-1)!;
  if (last.role === "user") last.text += `\n\n${o.cue}`; else entries.push({ role: "user", text: o.cue });

  let models = o.models, text = "";
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const final = round === MAX_ROUNDS - 1;
    const r = await gen(models, { system: o.system, entries, tools: final ? [] : TOOL_DEFS, signal: o.signal }, o.onAttempt);
    // Stay on whichever model answered, so one turn isn't split between several.
    const at = models.indexOf(r.raw.model);
    if (at > 0) models = [models[at], ...models.filter((_, i) => i !== at)];

    const results = r.calls.map((c) => ({ id: c.id, name: c.name, ...o.turn.call(c.name, c.args) }));
    const rolled = r.calls.some((c) => TOOLS[c.name as ToolName]?.now);
    const failed = results.some((x) => !x.ok);

    if (!rolled && r.text) {
      // Narration with only bookkeeping: done, unless a call failed and needs correcting.
      if (!text) text = clean(r.text);
      if (!failed || final) return text;
    } else if (!r.calls.length) {
      throw new ModelError("The DM sent an empty reply.", false);
    }
    entries.push({ role: "model", text: r.text, calls: r.calls, raw: r.raw });
    entries.push({ role: "tool", results: results.map(({ id, name, result }) => ({ id, name, result })) });
    if (!rolled && text) {
      entries.push({ role: "user", text: "Your narration was saved and will be shown as written. Fix the failed bookkeeping calls only if it still matters; otherwise reply with the word done." });
    } else if (round === MAX_ROUNDS - 2) {
      entries.push({ role: "user", text: "Narrate the outcome now, in prose, with no more tool calls." });
    }
  }
  if (text) return text;
  throw new ModelError("The DM never finished narrating.", false);
}

const CLERK_TOOLS = new Set(["advance_time", "save_npc", "show_npc", "record_fact", "write_journal", "set_scene", "set_condition", "give_item", "remove_item", "change_money"]);
export const CLERK_RULES = `You are the record keeper for a roleplaying campaign. You get the campaign state and what just happened. File it with tool calls only; never write prose.
- save_npc for anyone named or likely to return who isn't saved yet. If someone clearly matches an ART LIBRARY entry, pass its slug as art, then show_npc.
- write_journal for each character present who learned of an important person, place, quest or clue.
- record_fact for lasting truths: deals, promises, places, deaths.
- set_scene if the location changed or isn't set. advance_time by how long this took (talking about 10 minutes).
- Items or money only if the narration clearly says they changed hands.
Record only what the text says. Make all calls at once. If there is nothing to file, reply with the word none.`;

/** When the DM narrates without filing anything, a cheaper model does the filing. Never fatal. */
export async function fileForDm(o: { turn: Turn; context: string; recent: string; narration: string; models: string[]; onAttempt: (a: Attempt) => void; signal?: AbortSignal; generate?: Generate }) {
  const r = await (o.generate ?? generate)([...o.models].reverse(), {
    system: CLERK_RULES, tools: TOOL_DEFS.filter((t) => CLERK_TOOLS.has(t.name)), maxTokens: 4096, signal: o.signal,
    entries: [{ role: "user", text: `${o.context}

PLAYERS DID
${o.recent || "(nothing yet)"}

THE DM NARRATED
${o.narration}` }],
  }, o.onAttempt);
  for (const c of r.calls) if (CLERK_TOOLS.has(c.name)) o.turn.call(c.name, c.args);
}
