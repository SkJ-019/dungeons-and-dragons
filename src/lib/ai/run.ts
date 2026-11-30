import { type ToolName, TOOLS, type Turn } from "../engine/turn";
import type { Message, RollData } from "../engine/types";
import { type Attempt, type Entry, generate, ModelError, type Reply, type Request, toolSchema } from "./models";

export const TOOL_DEFS = Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.desc, parameters: toolSchema(t.schema) }));
const MAX_ROUNDS = 6;

type Generate = (models: string[], req: Request, onAttempt: (a: Attempt) => void) => Promise<Reply>;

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
    else if (m.kind === "player") user(`[${who}] ${m.body}`);
    else if (m.kind === "pass") user(`[${who} holds back this turn.]`);
    else if (m.kind === "system") user(`(${m.body})`);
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
      if (!text) text = r.text;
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
