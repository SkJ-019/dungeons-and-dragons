export type Rng = (sides: number) => number;

/** Unbiased die roll from the platform's cryptographic generator. */
export const cryptoRng: Rng = (sides) => {
  const limit = Math.floor(0x100000000 / sides) * sides;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return (buf[0] % sides) + 1;
};

export interface DiceResult { expr: string; rolls: number[]; total: number }

const TERM = /([+-]?)(?:(\d*)d(\d+)|(\d+))/g;

/** Rolls expressions like "2d6+3" or "1d8+1d4-1". Crits double the dice, not the modifier. */
export function rollDice(input: string, rng: Rng = cryptoRng, crit = false): DiceResult {
  const expr = input.toLowerCase().replace(/\s+/g, "");
  if (!/^[+-]?(\d*d\d+|\d+)([+-](\d*d\d+|\d+))*$/.test(expr)) throw new Error(`Not a dice expression: "${input}"`);
  const rolls: number[] = [];
  let total = 0;
  for (const [, sign, n, sides, flat] of expr.matchAll(TERM)) {
    const s = sign === "-" ? -1 : 1;
    if (flat !== undefined) { total += s * Number(flat); continue; }
    const count = Number(n || 1) * (crit ? 2 : 1), d = Number(sides);
    if (count < 1 || count > 100 || d < 2 || d > 1000) throw new Error(`Dice out of range: "${input}"`);
    for (let i = 0; i < count; i++) { const r = rng(d); rolls.push(r); total += s * r; }
  }
  return { expr, rolls, total };
}

export type Adv = "none" | "advantage" | "disadvantage";
export function rollD20(mod: number, adv: Adv, rng: Rng = cryptoRng) {
  const rolls = adv === "none" ? [rng(20)] : [rng(20), rng(20)];
  const natural = adv === "disadvantage" ? Math.min(...rolls) : Math.max(...rolls);
  return { rolls, natural, total: natural + mod };
}

export function combineAdv(...advs: (Adv | undefined)[]): Adv {
  const a = advs.includes("advantage"), d = advs.includes("disadvantage");
  return a === d ? "none" : a ? "advantage" : "disadvantage";
}
