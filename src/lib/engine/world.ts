import bestiary from "@/data/bestiary.json";
import cast from "@/data/cast.json";

export interface Creature { slug: string; name: string; cr: number; habitat: string; ac: number; hp: number; base: string; look: string; actions: { name: string; desc: string }[]; harvest: Harvest[] }
export interface Harvest { dice: string; name: string; cp: number }
export const CREATURES = bestiary.creatures as Creature[];
export const ART_HARVEST = bestiary.art as Record<string, Harvest[]>;
export const CAST = cast as { name: string; role: string; manner: string; wants: string }[];

const XP: Record<string, number> = { "0": 10, "0.125": 25, "0.25": 50, "0.5": 100, "1": 200, "2": 450, "3": 700, "4": 1100, "5": 1800 };
// Total enemy CR each character can be asked to face, from simulated fights. Anyone alone gets a smaller share.
const SHARE = [0, 0.45, 0.8, 1.3, 1.9, 2.6, 3.2, 3.9, 4.6, 5.4, 6.2];
export const fairLimit = (levels: number[]) => levels.reduce((s, l) => s + (SHARE[l] ?? SHARE[10]), 0) * (levels.length === 1 ? 0.8 : 1);

export const xpForCr = (cr: number) => XP[String(cr)] ?? (cr > 5 ? Math.round(1800 * (cr / 5) ** 1.6) : 0);

/** A few unused townsfolk for the DM to draw on. The same scene and day always offers the same people. */
export function castFor(seed: string, taken: string[], count = 10) {
  let h = 2166136261;
  const next = () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return (h >>> 0) / 4294967296; };
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const used = new Set(taken.map((t) => t.toLowerCase()));
  const pool = CAST.filter((c) => !used.has(c.name.toLowerCase()));
  // Shuffle, then avoid offering several people with the same job.
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  const roles = new Set<string>();
  return pool.filter((c) => !roles.has(c.role) && roles.add(c.role)).slice(0, count);
}
