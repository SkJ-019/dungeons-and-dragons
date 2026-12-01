import type { Rng } from "./dice";
import type { Item } from "./types";

export type Cell = "." | "#" | "~" | "o"; // open, wall, difficult, low cover (also difficult)
export type Side = "players" | "enemies";
export type Tactic = "brute" | "skirmisher" | "ranged" | "pack" | "coward";
export type Setting = "meadow" | "forest" | "cave" | "ruins" | "street" | "indoors" | "marsh" | "road" | "coast";
export const SETTINGS: Setting[] = ["meadow", "forest", "cave", "ruins", "street", "indoors", "marsh", "road", "coast"];

/** Everyone on the map. Players can read this, so it never holds enemy hit points or secrets. */
export interface Combatant {
  id: string; kind: "pc" | "npc"; side: Side; name: string; x: number; y: number; init: number; speed: number;
  tactic?: Tactic; band?: string; gone?: "fled" | "down";
  reaction: boolean; dodging?: boolean; disengaged?: boolean; spent?: string[];
}
export interface Effect { id: string; condition: string; dc: number; ability: string }
/** What the current combatant has left this turn. */
export interface Budget { move: number; action: boolean; bonus: boolean; attacks: number; light?: boolean; sneak?: boolean }
export interface Combat {
  round: number; idx: number; order: Combatant[]; rows: string[]; setting: Setting; now: Budget; effects: Effect[];
  turnAt: string;
  /** Thrown weapons, returned to their owners when the fight ends. */
  dropped: Item[];
}
export type Pos = { x: number; y: number };

export const key = (p: Pos) => `${p.x},${p.y}`;
export const feet = (a: Pos, b: Pos) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) * 5;
export const width = (c: Combat) => c.rows[0].length;
export const height = (c: Combat) => c.rows.length;
export const cell = (c: Combat, x: number, y: number): Cell => (c.rows[y]?.[x] as Cell) ?? "#";
export const standing = (c: Combat) => c.order.filter((o) => !o.gone);
export const at = (c: Combat, p: Pos) => standing(c).find((o) => o.x === p.x && o.y === p.y);
export const current = (c: Combat) => c.order[c.idx];
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

export interface Step { x: number; y: number; cost: number; prev: string | null }
/** Every cell the mover can get to. Enemies block; allies can be passed but not stopped on. */
export function reachable(c: Combat, who: Combatant, budget: number): Map<string, Step> {
  const out = new Map<string, Step>([[key(who), { x: who.x, y: who.y, cost: 0, prev: null }]]);
  const open = [out.get(key(who))!], done = new Set<string>();
  while (open.length) {
    open.sort((a, b) => a.cost - b.cost);
    const s = open.shift()!;
    if (done.has(key(s))) continue;
    done.add(key(s));
    for (const [dx, dy] of DIRS) {
      const n = { x: s.x + dx, y: s.y + dy }, k = cell(c, n.x, n.y);
      if (k === "#" || done.has(key(n))) continue;
      // No squeezing diagonally between two walls.
      if (dx && dy && cell(c, s.x + dx, s.y) === "#" && cell(c, s.x, s.y + dy) === "#") continue;
      const there = at(c, n);
      if (there && there.id !== who.id && there.side !== who.side) continue;
      const cost = s.cost + (k === "." && !there ? 5 : 10);
      const old = out.get(key(n));
      if (cost > budget || (old && old.cost <= cost)) continue;
      const step = { ...n, cost, prev: key(s) };
      out.set(key(n), step); open.push(step);
    }
  }
  return out;
}
export const canStop = (c: Combat, who: Combatant, p: Pos) => cell(c, p.x, p.y) !== "#" && !standing(c).some((t) => t.id !== who.id && t.x === p.x && t.y === p.y);
export function pathTo(map: Map<string, Step>, p: Pos): Step[] {
  const out: Step[] = [];
  for (let s = map.get(key(p)); s; s = s.prev ? map.get(s.prev) : undefined) out.unshift(s);
  return out;
}

/** Cells strictly between two points, on a straight line. */
export function between(a: Pos, b: Pos): Pos[] {
  const out: Pos[] = [], n = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
  for (let i = 1; i < n; i++) out.push({ x: Math.round(a.x + ((b.x - a.x) * i) / n), y: Math.round(a.y + ((b.y - a.y) * i) / n) });
  return out;
}
export const canSee = (c: Combat, a: Pos, b: Pos) => between(a, b).every((p) => cell(c, p.x, p.y) !== "#");
/** +2 AC when low cover or another creature is in the way. Being adjacent ignores it. */
export const coverBonus = (c: Combat, a: Pos, b: Pos) => (between(a, b).some((p) => cell(c, p.x, p.y) === "o" || at(c, p)) ? 2 : 0);
/** Creatures inside an area centred on a point, or a cone/line starting from the caster. */
export function inArea(c: Combat, from: Pos, target: Pos, shape: "sphere" | "cone" | "cube" | "line", size: number): Combatant[] {
  const cells = size / 5;
  return standing(c).filter((o) => {
    if (shape === "sphere") return feet(o, target) <= size && canSee(c, target, o);
    if (o.x === from.x && o.y === from.y) return false;
    const dx = target.x - from.x, dy = target.y - from.y, len = Math.hypot(dx, dy) || 1;
    const ox = o.x - from.x, oy = o.y - from.y;
    const along = (ox * dx + oy * dy) / len, off = Math.abs(ox * dy - oy * dx) / len;
    if (along <= 0 || feet(o, from) > size || !canSee(c, from, o)) return false;
    return shape === "cone" ? off <= along / 2 + 0.5 : shape === "line" ? off <= 0.6 : off <= cells / 2;
  });
}

const SCATTER: Record<Setting, { wall: number; rough: number; cover: number; border?: boolean; edges?: boolean }> = {
  meadow: { wall: 1, rough: 8, cover: 4 }, forest: { wall: 14, rough: 14, cover: 4 }, cave: { wall: 10, rough: 8, cover: 5, border: true },
  ruins: { wall: 12, rough: 10, cover: 9 }, street: { wall: 2, rough: 2, cover: 8, edges: true }, indoors: { wall: 3, rough: 0, cover: 12, border: true },
  marsh: { wall: 3, rough: 34, cover: 4 }, road: { wall: 5, rough: 8, cover: 5 }, coast: { wall: 5, rough: 18, cover: 6 },
};
export const W = 14, H = 10;

/** A random battlefield for a kind of place. Open ground is always one connected area. */
export function makeMap(setting: Setting, rng: Rng): string[] {
  const s = SCATTER[setting];
  for (let tries = 0; tries < 30; tries++) {
    const g = Array.from({ length: H }, (_, y) => Array.from({ length: W }, (_, x): Cell => ((s.border && (x === 0 || y === 0 || x === W - 1 || y === H - 1)) || (s.edges && (y === 0 || y === H - 1)) ? "#" : ".")));
    const put = (k: Cell, n: number) => { for (let i = 0; i < n; i++) { const x = rng(W) - 1, y = rng(H) - 1; if (g[y][x] === ".") g[y][x] = k; } };
    put("#", s.wall); put("~", s.rough); put("o", s.cover);
    if (connected(g)) return g.map((r) => r.join(""));
  }
  return Array.from({ length: H }, () => ".".repeat(W));
}
function connected(g: Cell[][]) {
  const open: string[] = [];
  g.forEach((r, y) => r.forEach((k, x) => { if (k !== "#") open.push(`${x},${y}`); }));
  const seen = new Set([open[0]]), q = [open[0]];
  while (q.length) {
    const [x, y] = q.pop()!.split(",").map(Number);
    for (const [dx, dy] of DIRS.slice(0, 4)) { const k = `${x + dx},${y + dy}`; if (g[y + dy]?.[x + dx] && g[y + dy][x + dx] !== "#" && !seen.has(k)) { seen.add(k); q.push(k); } }
  }
  return seen.size === open.length;
}
/** The open, empty cell closest to where someone should stand. */
export function nearestFree(rows: string[], taken: Pos[], want: Pos): Pos {
  let best: Pos | null = null, bd = Infinity;
  rows.forEach((r, y) => [...r].forEach((k, x) => {
    if (k === "#" || taken.some((t) => t.x === x && t.y === y)) return;
    const d = Math.hypot(x - want.x, y - want.y) + (k === "." ? 0 : 0.4);
    if (d < bd) { bd = d; best = { x, y }; }
  }));
  if (!best) throw new Error("There's no room left on the map.");
  return best;
}
export const isEdge = (c: Combat, p: Pos) => {
  // With a walled border, the outermost open ring counts as the way out.
  const walled = c.rows[0].split("").every((k) => k === "#");
  const m = walled ? 1 : 0;
  const sideWalled = c.rows.every((r) => r[0] === "#");
  const n = sideWalled ? 1 : 0;
  return p.x <= n || p.x >= width(c) - 1 - n || p.y <= m || p.y >= height(c) - 1 - m;
};
