// Uploads the art library to Supabase.
// Run: node --env-file=.env.local scripts/import-art.mjs [--check]
// Reads assets/SPOILERS-library.json (one entry per image) and assets/players/*.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import sharp from "sharp";

const check = process.argv.includes("--check");
const ROOT = new URL("../assets/", import.meta.url);
const path = (p) => new URL(p, ROOT);
const IMG = /\.(png|jpe?g|webp)$/i;
const slugOf = (f) => basename(f, extname(f)).toLowerCase().replace(/[^a-z0-9]+/g, "-");
const files = (d) => (existsSync(path(d)) ? readdirSync(path(d)).filter((f) => IMG.test(f)).map((f) => join(d, f).replace(/\\/g, "/")) : []);
const lib = existsSync(path("SPOILERS-library.json")) ? JSON.parse(readFileSync(path("SPOILERS-library.json"), "utf8")) : [];

const srd = new Set(JSON.parse(readFileSync(new URL("../src/data/srd/monsters.json", import.meta.url))).map((m) => m.index));
const problems = [];
const slugs = new Set();
for (const a of lib) {
  const at = a.slug ?? a.file;
  if (!a.slug || slugs.has(a.slug)) problems.push(`${at}: missing or repeated slug`);
  slugs.add(a.slug);
  if (!a.file || !existsSync(path(a.file))) problems.push(`${at}: image not found (${a.file})`);
  if (!["monster", "npc"].includes(a.kind) || !["specific", "pool"].includes(a.mode)) problems.push(`${at}: bad kind or mode`);
  if (a.srd && !srd.has(a.srd)) problems.push(`${at}: no rulebook creature "${a.srd}"`);
  if (!a.name) problems.push(`${at}: needs a name`);
  if (a.mode === "specific" && !(a.name && a.look && a.lore && a.hook)) problems.push(`${at}: specific characters need name, hook, look and lore`);
  if (a.kind === "monster" && !(a.srd || (a.ac && a.max_hp))) problems.push(`${at}: monsters need srd, or ac and max_hp`);
}
const used = new Set(lib.map((a) => a.file));
const todo = [...files("monsters"), ...files("npcs")].filter((f) => !used.has(f));
// Counts only: names and lore stay out of the terminal so nothing is spoiled.
console.log(`${lib.length} in the library, ${todo.length} new image(s) with no entry yet, ${files("players").length} player portrait(s).`);
if (problems.length) { console.log(problems.join("\n")); process.exit(1); }
if (check) process.exit(0);

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
const must = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
// crop: [left, top, width, height] and token: [left, top, side], as fractions of the image (side is a fraction of its width).
async function upload(file, folder, { crop, token } = {}) {
  const src = await sharp(readFileSync(path(file)), { limitInputPixels: 80_000_000 }).rotate().toBuffer({ resolveWithObject: true });
  const { width: W, height: H } = src.info;
  const cut = (l, t, wd, h) => { const left = Math.max(0, Math.round(l)), top = Math.max(0, Math.round(t)); return sharp(src.data).extract({ left, top, width: Math.min(W - left, Math.round(wd)), height: Math.min(H - top, Math.round(h)) }); };
  const full = () => (crop ? cut(crop[0] * W, crop[1] * H, crop[2] * W, crop[3] * H) : sharp(src.data));
  const face = () => (token ? cut(token[0] * W, token[1] * H, token[2] * W, token[2] * W) : full());
  for (const [name, buf] of [
    ["full", await full().resize(768, 768, { fit: "inside", withoutEnlargement: true }).webp({ quality: 84 }).toBuffer()],
    ["token", await face().resize(256, 256, { fit: "cover", position: "top" }).webp({ quality: 82 }).toBuffer()],
  ]) must(await db.storage.from("art").upload(`${folder}/${name}.webp`, buf, { contentType: "image/webp", upsert: true }));
}
for (const a of lib) {
  const row = { slug: a.slug, kind: a.kind, mode: a.mode, name: a.name ?? a.slug, hook: a.hook ?? "", look: a.look ?? "", lore: a.lore ?? "", tags: a.tags ?? [], srd: a.srd ?? null, cr: a.cr ?? null, ac: a.ac ?? null, max_hp: a.max_hp ?? null, actions: a.actions ?? [], loot: a.loot ?? "" };
  const { id } = must(await db.from("art").upsert(row, { onConflict: "slug" }).select("id").single());
  await upload(a.file, `library/${id}`, a);
}
let portraits = 0;
for (const f of files("players")) {
  const rows = must(await db.from("characters").select("id,name").is("portrait", null).eq("retired", false)).filter((c) => slugOf(c.name) === slugOf(f));
  for (const c of rows) {
    const folder = `portraits/${c.id}/${Date.now().toString(36)}`;
    await upload(f, folder);
    must(await db.from("characters").update({ portrait: folder }).eq("id", c.id).select("id"));
    portraits++;
  }
}
console.log(`Uploaded ${lib.length} library image(s) and set ${portraits} portrait(s).`);
