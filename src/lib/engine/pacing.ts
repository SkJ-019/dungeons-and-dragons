// Decides, with dice, when the world pushes back. The DM writes the scene; this makes sure scenes happen.
import type { Rng } from "./dice";
import type { Message, RollData } from "./types";
import { CREATURES, fairLimit } from "./world";

export type Pace = "calm" | "balanced" | "adventurous";
export const PACES: { value: Pace; label: string; hint: string }[] = [
  { value: "calm", label: "Calm", hint: "Mostly slice of life. Trouble now and then." },
  { value: "balanced", label: "Balanced", hint: "A mix of quiet days and danger." },
  { value: "adventurous", label: "Adventurous", hint: "Something is always stirring. Travel is rarely safe." },
];
/** After this many DM replies with no real test, something happens. Travel also rolls a die. */
const RULES: Record<Pace, { every: number; travel: number; wild: number; strength: number }> = {
  calm: { every: 10, travel: 2, wild: 0, strength: 0.5 },
  balanced: { every: 6, travel: 3, wild: 1, strength: 0.75 },
  adventurous: { every: 4, travel: 4, wild: 2, strength: 0.95 },
};

const SETTLED = /\b(village|town|city|inn|tavern|mill|shop|market|house|cottage|home|hall|guild|temple|chapel|castle|keep|camp|square|lane|street|bakery|smithy|forge|stable|room|kitchen|cellar|oakhaven)\b/i;
const HABITATS: [RegExp, string][] = [
  [/\b(cave|cavern|tunnel|mine|underground)\b/i, "caves"], [/\b(ruin|crypt|tomb|graveyard|abandoned)\b/i, "ruins"], [/\b(marsh|swamp|bog|fen|wetland)\b/i, "marsh"],
  [/\b(river|stream|lake|ford|bank|bridge)\b/i, "river"], [/\b(coast|beach|shore|harbor|cliff|sea)\b/i, "coast"], [/\b(forest|wood|woods|grove|thicket|pine)\b/i, "forest"],
  [/\b(hill|mountain|crag|ridge|pass)\b/i, "hills"], [/\b(farm|field|orchard|barley|wheat)\b/i, "farmland"], [/\b(road|track|path|trail|crossroads)\b/i, "road"], [/\b(meadow|grass|plain|clover)\b/i, "meadow"],
];
const TRAVEL = /\b(head (out|off|to|for|toward|towards|down)|set (out|off)|travel|journey|walk (to|toward|towards|down|along)|follow (the|this) (path|road|stream|track|river)|continue (on|down|along|the path|walking)|keep walking|make (our|my) way|go to|leave for|on the road|explore|wander|cross the)\b/i;

export const settled = (place: string) => SETTLED.test(place);
export function habitatOf(place: string): string {
  for (const [re, h] of HABITATS) if (re.test(place)) return h;
  return "meadow";
}
/** DM replies since anything actually tested the characters: a check that could fail, a save or a fight. */
export function calmTurns(messages: Pick<Message, "kind" | "body" | "data">[]): number {
  let n = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.kind === "roll" && (m.data as RollData).vs) return n;
    if (m.kind === "system" && /^The fight begins/.test(m.body)) return n;
    if (m.kind === "dm") n++;
  }
  return n;
}

const pick = <T,>(rng: Rng, list: T[]) => list[rng(list.length) - 1];
const WILD_PEOPLE = [
  "Two bandits block the way ahead and demand a toll; a third waits out of sight with a crossbow. (Use rulebook bandits.)",
  "A traveler sits by the road with a bleeding leg, begging for help. It's bait: their friends are hidden nearby and plan to rob whoever stops. (Rulebook bandits, or a real victim if the characters see through nothing; decide with a Wisdom (Insight) check.)",
  "Hunters from a nearby village accuse the characters of poaching in their woods and want payment or an apology. They're tense, armed and outnumber nobody, but they won't back down easily.",
];
const HAZARDS = [
  "The ground gives way: a hidden gully or sinkhole. Each character makes a Dexterity save (DC 12) or falls 10 feet (1d6 damage) and has to climb out.",
  "The way forward is cut by fast, deep water or a collapsed path. Getting across needs a Strength (Athletics) check (DC 12) or a clever idea; failing costs an hour and a soaking, or worse.",
  "The weather turns hard and fast: lashing rain or bitter wind. A Wisdom (Survival) check (DC 12) finds shelter; otherwise they lose an hour and are cold and miserable, with disadvantage on their next ability check.",
  "The characters realize they've lost the path. A Wisdom (Survival) check (DC 13) gets them back; failing costs two hours, and night or something worse may catch them.",
];
const SIGNS = [
  "Fresh tracks and a half-eaten carcass: something big hunts here, and it's close. If the characters linger or follow, it finds them.",
  "An overturned cart, its owner gone and its cargo half-looted. Whatever did it might still be watching. Searching turns up something worth a little coin and a clue.",
  "Smoke rises from a camp nearby: people who don't want to be found. They can be avoided with a Dexterity (Stealth) check (DC 12) or met, and they aren't friendly.",
];
const TOWN = [
  "A pickpocket goes for one character's purse: make a Wisdom (Perception) check against their Dexterity (Sleight of Hand) +4. On a failure, a few coins are gone before anyone notices.",
  "A local guard stops the characters. Strangers who appeared out of nowhere are news, and the guard wants names, business and a reason not to make trouble.",
  "Someone in the room recognizes one character's gear or face as belonging to someone they hate, and starts something: insults first, maybe fists.",
  "A shopkeeper or innkeeper overcharges them badly, betting they don't know local prices. They can pay, haggle, or make a scene.",
  "A frightened local asks the characters for help with a real problem nobody else will touch: something stealing livestock, a missing child, a debt collector. It pays, a little, and it's dangerous.",
  "A rival adventurer, a rank above them, mocks the newcomers in public and offers a bet they can't do a guild job faster.",
];

export interface Complication { kind: "creatures" | "people" | "hazard" | "sign" | "town"; text: string }

/** Rolls for trouble this turn. Returns what happens, or nothing. */
export function rollComplication(o: { pace: Pace; levels: number[]; place: string; playerText: string; calm: number; fighting: boolean; rng: Rng }): Complication | null {
  if (o.fighting || !o.levels.length) return null;
  const r = RULES[o.pace], town = settled(o.place);
  const travelling = TRAVEL.test(o.playerText);
  const due = o.calm >= r.every || (travelling && o.rng(6) <= r.travel) || (!town && o.rng(6) <= r.wild && o.calm >= 2);
  if (!due) return null;
  if (town && !travelling) return { kind: "town", text: pick(o.rng, TOWN) };
  const roll = o.rng(20);
  if (roll <= 11) return { kind: "creatures", text: creatures(o.levels, travelling ? "road" : habitatOf(o.place), habitatOf(o.place), r.strength, o.rng) };
  if (roll <= 14) return { kind: "people", text: pick(o.rng, WILD_PEOPLE) };
  if (roll <= 17) return { kind: "hazard", text: pick(o.rng, HAZARDS) };
  return { kind: "sign", text: pick(o.rng, SIGNS) };
}

function creatures(levels: number[], a: string, b: string, strength: number, rng: Rng): string {
  const budget = fairLimit(levels) * strength;
  const fits = CREATURES.filter((c) => c.cr <= budget && c.cr > 0 && (c.habitat.includes(a) || c.habitat.includes(b) || c.habitat.includes(a.replace("road", "meadow"))));
  const pool = fits.length ? fits : CREATURES.filter((c) => c.cr > 0 && c.cr <= budget);
  const c = pick(rng, pool);
  const count = Math.max(1, Math.min(4, Math.floor(budget / c.cr)));
  const n = count > 1 ? Math.max(1, count - (rng(3) - 1)) : 1;
  return `${n === 1 ? `A ${c.name}` : `${n} ${c.name}s`} (srd "${c.slug}", CR ${c.cr} each) ${n === 1 ? "notices" : "notice"} the characters and ${/pack|wolf/.test(c.slug) ? "close in to hunt them" : c.cr >= 0.5 ? "come straight at them" : "attack"}. ${c.look} It fits a fair fight for this party. They can try to avoid it with stealth, speed, food or a clever idea; otherwise save each one with save_npc and call start_combat.`;
}
