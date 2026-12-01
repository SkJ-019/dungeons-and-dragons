import { z } from "zod";

export interface ToolDef { name: string; description: string; parameters: Record<string, unknown> }
export interface ToolCall { id: string; name: string; args: unknown }
export type Entry =
  | { role: "user"; text: string }
  | { role: "model"; text: string; calls: ToolCall[]; raw?: { model: string; content: unknown } }
  | { role: "tool"; results: { id: string; name: string; result: unknown }[] };
export interface Reply { text: string; calls: ToolCall[]; raw: { model: string; content: unknown }; tokensIn: number; tokensOut: number }
export interface Request { system: string; entries: Entry[]; tools: ToolDef[]; maxTokens?: number; signal?: AbortSignal }

/** `retryable` means another model may succeed where this one didn't. */
export class ModelError extends Error {
  constructor(message: string, public readonly retryable: boolean, public readonly status = 0) { super(message); }
}

type Json = Record<string, unknown>;
/** JSON schema without the keywords some providers reject. */
export function toolSchema(schema: z.ZodType): Json {
  const strip = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(strip);
    if (!x || typeof x !== "object") return x;
    const out: Json = {};
    for (const [k, v] of Object.entries(x)) {
      if (["$schema", "additionalProperties", "default", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength"].includes(k)) continue;
      out[k] = k === "properties" ? Object.fromEntries(Object.entries(v as Json).map(([n, s]) => [n, strip(s)])) : strip(v);
    }
    return out;
  };
  return strip(z.toJSONSchema(schema, { io: "input" })) as Json;
}

async function post(url: string, headers: Record<string, string>, body: unknown, signal?: AbortSignal): Promise<Json> {
  let r: Response;
  try {
    r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(25_000)]) : AbortSignal.timeout(25_000) });
  } catch (e) { throw new ModelError(`Couldn't reach the model: ${(e as Error).message}`, true); }
  const text = await r.text();
  if (!r.ok) {
    // Auth and bad-request failures are specific to one provider, so trying the next one is still worthwhile.
    const msg = (() => { try { return JSON.parse(text)?.error?.message ?? text; } catch { return text; } })();
    throw new ModelError(`HTTP ${r.status}: ${String(msg).slice(0, 300)}`, true, r.status);
  }
  try { return JSON.parse(text); } catch { throw new ModelError("The model sent an unreadable reply.", true); }
}

interface GeminiPart { text?: string; thought?: boolean; functionCall?: { id?: string; name: string; args?: unknown } }
async function gemini(model: string, req: Request): Promise<Reply> {
  const id = `gemini:${model}`;
  const contents = req.entries.map((e) => {
    if (e.role === "user") return { role: "user", parts: [{ text: e.text }] };
    if (e.role === "tool") return { role: "user", parts: e.results.map((r) => ({ functionResponse: { name: r.name, id: r.id, response: { result: r.result } } })) };
    // Same model: replay verbatim so its thought signatures stay attached.
    if (e.raw?.model === id) return e.raw.content;
    return { role: "model", parts: [...(e.text ? [{ text: e.text }] : []), ...e.calls.map((c) => ({ functionCall: { name: c.name, id: c.id, args: c.args }, thoughtSignature: "skip_thought_signature_validator" }))] };
  });
  const j = await post(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { "x-goog-api-key": process.env.GEMINI_API_KEY! }, {
    systemInstruction: { parts: [{ text: req.system }] },
    contents,
    ...(req.tools.length ? { tools: [{ functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }] } : {}),
    generationConfig: { maxOutputTokens: req.maxTokens ?? 8192, thinkingConfig: { thinkingLevel: "low" } },
  }, req.signal);
  const cand = (j.candidates as { content?: { role: string; parts?: GeminiPart[] }; finishReason?: string }[] | undefined)?.[0];
  const parts = cand?.content?.parts ?? [];
  if (!parts.length) throw new ModelError(`Empty reply (${cand?.finishReason ?? (j.promptFeedback as Json | undefined)?.blockReason ?? "unknown"})`, true);
  const u = (j.usageMetadata ?? {}) as Record<string, number>;
  return {
    text: parts.filter((p) => p.text && !p.thought).map((p) => p.text).join("").trim(),
    calls: parts.flatMap((p, i) => (p.functionCall ? [{ id: p.functionCall.id ?? `call_${i}`, name: p.functionCall.name, args: p.functionCall.args ?? {} }] : [])),
    raw: { model: id, content: cand!.content },
    tokensIn: u.promptTokenCount ?? 0, tokensOut: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
  };
}

function openAiStyle(provider: string, url: string, keyName: string) {
  return async (model: string, req: Request): Promise<Reply> => {
    // Mistral requires 9-character alphanumeric call ids, so ids are rewritten consistently for this request.
    const ids = new Map<string, string>();
    const cid = (x: string) => { if (!ids.has(x)) ids.set(x, `c${String(ids.size).padStart(8, "0")}`); return ids.get(x)!; };
    const messages: Json[] = [{ role: "system", content: req.system }];
    req.entries.forEach((e) => {
      if (e.role === "user") messages.push({ role: "user", content: e.text });
      else if (e.role === "model") messages.push({ role: "assistant", content: e.text, ...(e.calls.length ? { tool_calls: e.calls.map((c) => ({ id: cid(c.id), type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) } : {}) });
      else for (const r of e.results) messages.push({ role: "tool", tool_call_id: cid(r.id), name: r.name, content: JSON.stringify(r.result) });
    });
    const j = await post(url, { authorization: `Bearer ${process.env[keyName]}` }, {
      model, messages, max_tokens: req.maxTokens ?? 8192,
      ...(req.tools.length ? { tools: req.tools.map((t) => ({ type: "function", function: t })), tool_choice: "auto" } : {}),
    }, req.signal);
    const m = (j.choices as { message?: { content?: string; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[] | undefined)?.[0]?.message;
    if (!m || (!m.content && !m.tool_calls?.length)) throw new ModelError("Empty reply", true);
    const u = (j.usage ?? {}) as Record<string, number>;
    return {
      text: (typeof m.content === "string" ? m.content : "").trim(),
      calls: (m.tool_calls ?? []).map((c) => { let args: unknown = {}; try { args = JSON.parse(c.function.arguments || "{}"); } catch { args = { _unreadable: true }; } return { id: c.id, name: c.function.name, args }; }),
      raw: { model: `${provider}:${model}`, content: null }, tokensIn: u.prompt_tokens ?? 0, tokensOut: u.completion_tokens ?? 0,
    };
  };
}

const PROVIDERS: Record<string, { key: string; run: (model: string, req: Request) => Promise<Reply> }> = {
  gemini: { key: "GEMINI_API_KEY", run: gemini },
  mistral: { key: "MISTRAL_API_KEY", run: openAiStyle("mistral", "https://api.mistral.ai/v1/chat/completions", "MISTRAL_API_KEY") },
  openrouter: { key: "OPENROUTER_API_KEY", run: openAiStyle("openrouter", "https://openrouter.ai/api/v1/chat/completions", "OPENROUTER_API_KEY") },
};

// The free tier allows about 20 requests a day for each Flash model, so several share the load before the lite ones.
const DEFAULT_CHAIN = "gemini:gemini-4-hydrogen,gemini:gemini-3.8-flash,gemini:gemini-3.7-flash,gemini:gemini-3.6-flash,gemini:gemini-3.5-flash,gemini:gemini-3-flash-preview,gemini:gemini-3.5-flash-lite,gemini:gemini-3.1-flash-lite,mistral:mistral-large-latest,openrouter:openrouter/free";
/** Models in order of preference, skipping providers with no key. */
export function chain(list = process.env.DM_MODELS || DEFAULT_CHAIN): string[] {
  return list.split(",").map((s) => s.trim()).filter((s) => { const p = PROVIDERS[s.split(":")[0]]; return p && !!process.env[p.key]; });
}

export type Attempt = { model: string; tokensIn?: number; tokensOut?: number; error?: string };
// Models that just failed go to the back of the queue for a while, so a busy one doesn't slow every turn.
const coolUntil = new Map<string, number>();
export const resetCooldowns = () => coolUntil.clear();
const cooldown = (status: number) => (status === 429 ? 10 * 60_000 : status === 400 || status === 401 || status === 403 || status === 404 ? 30 * 60_000 : 3 * 60_000);
/** Tries each model in turn and reports every attempt. */
export async function generate(models: string[], req: Request, onAttempt: (a: Attempt) => void): Promise<Reply> {
  if (!models.length) throw new ModelError("No AI key is set up. Add GEMINI_API_KEY to .env.local and restart.", false);
  let last: ModelError | undefined;
  const cooling = (m: string) => (coolUntil.get(m) ?? 0) > Date.now();
  const queue = [...models.filter((x) => !cooling(x)), ...models.filter(cooling)], began = Date.now();
  while (queue.length) {
    // After half a minute of failures, stop hoping for a better model and use the quick ones.
    const quick = Date.now() - began > 30_000 ? queue.findIndex((x) => /lite/.test(x)) : -1;
    const m = queue.splice(Math.max(0, quick), 1)[0];
    if (req.signal?.aborted) break;
    const i = m.indexOf(":");
    try {
      const r = await PROVIDERS[m.slice(0, i)].run(m.slice(i + 1), req);
      coolUntil.delete(m);
      onAttempt({ model: m, tokensIn: r.tokensIn, tokensOut: r.tokensOut });
      return r;
    } catch (e) {
      last = e instanceof ModelError ? e : new ModelError((e as Error).message, false);
      coolUntil.set(m, Date.now() + cooldown(last.status));
      onAttempt({ model: m, error: last.message });
      if (!last.retryable) throw last;
    }
  }
  throw new ModelError(`Every model failed. Last error: ${last?.message ?? "timed out"}`, false);
}
