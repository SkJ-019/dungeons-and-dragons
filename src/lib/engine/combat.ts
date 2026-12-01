import { type Blast, type MonsterAct, parseActions, parseSpell, type Strike } from "./abilities";
import { armorInfo, attacks, mod, profBonus, spellStats } from "./character";
import { type Adv, combineAdv, rollD20, rollDice } from "./dice";
import { type Budget, canSee, canStop, type Combat, type Combatant, coverBonus, current, feet, inArea, isEdge, key, makeMap, nearestFree, pathTo, type Pos, reachable, type Setting, standing, type Tactic } from "./grid";
import { type Ability, EQUIPMENT, find, SPELLS } from "./srd";
import { actionsOf, baseStats, type Turn } from "./turn";
import type { Character, Npc } from "./types";

// Total enemy CR each character can be asked to face, from simulated fights. Anyone alone gets a smaller share.
const SHARE = [0, 0.45, 0.8, 1.3, 1.9, 2.6, 3.2, 3.9, 4.6, 5.4, 6.2];
export const fairLimit = (levels: number[]) => levels.reduce((s, l) => s + (SHARE[l] ?? SHARE[10]), 0) * (levels.length === 1 ? 0.8 : 1);
const OUT = ["paralyzed", "stunned", "unconscious", "petrified", "incapacitated"];
const EASY = ["blinded", "paralyzed", "petrified", "restrained", "stunned", "unconscious"];
const PHYSICAL = ["bludgeoning", "piercing", "slashing"];
export const NO_BUDGET: Budget = { move: 0, action: false, bonus: false, attacks: 0 };

export type Op =
  | { op: "move"; x: number; y: number }
  | { op: "attack"; weapon: string; target: string; bonus?: boolean }
  | { op: "cast"; spell: string; slot: number; target?: string; x?: number; y?: number }
  | { op: "do"; what: "dash" | "disengage" | "dodge" | "stand" | "rage" | "second wind" | "action surge" | "escape" | "potion" }
  | { op: "end" } | { op: "flee" };

/** Runs a fight on top of a Turn. All dice, positions and limits live here; the DM only narrates. */
export class Fight {
  constructor(private t: Turn) {}
  get c(): Combat { const c = this.t.s.scene.combat; if (!c) throw new Error("There's no fight going on."); return c; }
  get over() { return !this.t.s.scene.combat; }

  // ---- setting up --------------------------------------------------------
  static start(t: Turn, o: { setting: Setting; distance: "close" | "near" | "far"; enemies: { name: string; tactic?: Tactic; shown_as?: string }[]; allies?: { name: string }[]; surprised?: "players" | "enemies" | "nobody"; deadly?: boolean; reason?: string }): Fight {
    if (t.s.scene.combat) throw new Error("A fight is already under way.");
    const npc = (name: string) => { const n = t.s.npcs.find((x) => x.name.toLowerCase() === name.trim().toLowerCase()); if (!n) throw new Error(`Nobody called "${name}" is saved. Use save_npc first.`); if (n.dead) throw new Error(`${n.name} is dead.`); return n; };
    const foes = [...new Set(o.enemies.map((e) => npc(e.name)))], friends = [...new Set((o.allies ?? []).map((a) => npc(a.name)))].filter((n) => !foes.includes(n));
    if (!foes.length) throw new Error("Name at least one enemy.");
    if (foes.length > 10) throw new Error("At most 10 enemies at once.");
    const danger = foes.reduce((s, n) => s + t.crOf(n), 0), limit = fairLimit(t.s.characters.filter((c) => !c.dead).map((c) => c.level)) + friends.reduce((s, n) => s + t.crOf(n) * 0.75, 0);
    if (danger > limit && !o.deadly) throw new Error(`Too dangerous: those enemies total CR ${danger}, and these characters can handle about ${limit.toFixed(2)}. Use fewer or weaker enemies, give them allies, or set deadly only if the players knowingly chose this.`);
    const rows = makeMap(o.setting, t.rng), taken: Pos[] = [], H = rows.length, W = rows[0].length;
    const place = (want: Pos) => { const p = nearestFree(rows, taken, want); taken.push(p); return p; };
    const gap = { close: 3, near: 6, far: 10 }[o.distance];
    const mid = (H - 1) / 2, px = Math.max(1, Math.floor((W - gap) / 2) - 1), ex = Math.min(W - 2, px + gap);
    const spread = (i: number, n: number) => Math.round(mid + (i - (n - 1) / 2) * 2);
    const pcs = t.s.characters.filter((c) => !c.dead);
    const roll = (m: number, name: string) => {
      const ad: Adv = (o.surprised === "players" && pcs.some((p) => p.name === name)) || (o.surprised === "enemies" && foes.some((f) => f.name === name)) ? "disadvantage" : "none";
      return rollD20(m, ad, t.rng).total;
    };
    const order: Combatant[] = [];
    const team = [...pcs, ...friends];
    pcs.forEach((p) => order.push({ id: p.id, kind: "pc", side: "players", name: p.name, ...place({ x: px, y: spread(team.indexOf(p), team.length) }), init: roll(mod(p.abilities.dex) + ([p.choices.feats].flat().includes("alert") ? profBonus(p.level) : 0), p.name), speed: p.speed, reaction: true }));
    friends.forEach((n) => order.push(Fight.npcToken(t, n, "players", place({ x: px - 1, y: spread(team.indexOf(n), team.length) }), roll(baseStats(n).dex, n.name), "brute")));
    foes.forEach((n, i) => { const e = o.enemies.find((x) => x.name.trim().toLowerCase() === n.name.toLowerCase())!; order.push(Fight.npcToken(t, n, "enemies", place({ x: ex + (i % 2), y: spread(i % 5, Math.min(5, foes.length)) }), roll(baseStats(n).dex, n.name), e.tactic ?? "brute", e.shown_as)); });
    order.sort((a, b) => b.init - a.init || (a.kind === "pc" ? -1 : 1));
    t.s.scene.combat = { round: 1, idx: -1, order, rows, setting: o.setting, now: { ...NO_BUDGET }, effects: [], turnAt: new Date().toISOString(), dropped: [] };
    for (const n of [...foes, ...friends]) if (n.art_id) t.t_show_npc({ name: n.name, shown_as: order.find((x) => x.id === n.id)!.name });
    t.note(`The fight begins. Order: ${order.map((x) => `${x.name} (${x.init})`).join(", ")}.`);
    return new Fight(t);
  }
  private static npcToken(t: Turn, n: Npc, side: Combatant["side"], p: Pos, init: number, tactic: Tactic, shown?: string): Combatant {
    return { id: n.id, kind: "npc", side, name: shown?.trim() || t.knownAs(n), ...p, init, speed: baseStats(n).speed, tactic, band: "unhurt", reaction: true, spent: [] };
  }

  // ---- lookups -----------------------------------------------------------
  private pc(o: Combatant): Character { return this.t.s.characters.find((c) => c.id === o.id)!; }
  private npc(o: Combatant): Npc { return this.t.s.npcs.find((n) => n.id === o.id)!; }
  private body(o: Combatant): Character | Npc { return o.kind === "pc" ? this.pc(o) : this.npc(o); }
  private has(o: Combatant, k: string) { return this.body(o).conditions.includes(k); }
  private hurt(o: Combatant) { const b = this.body(o); return b.hp / b.max_hp; }
  private foes(o: Combatant) { return standing(this.c).filter((x) => x.side !== o.side && this.body(x).hp > 0); }
  private able(o: Combatant) { return !o.gone && this.body(o).hp > 0 && !OUT.some((k) => this.has(o, k)); }
  private ac(o: Combatant) { return o.kind === "pc" ? armorInfo(this.pc(o), this.t.s.items).ac : this.npc(o).ac; }
  find(id: string) { const o = this.c.order.find((x) => x.id === id || x.name.toLowerCase() === id.trim().toLowerCase()); if (!o || o.gone === "fled") throw new Error("They aren't in this fight."); return o; }
  isTurn(characterId: string) { return !this.over && current(this.c)?.id === characterId; }

  /** Refreshes what players can see about everyone's health, and ends the fight when a side is done. */
  sync() {
    if (this.over) return;
    for (const o of this.c.order) {
      const b = this.body(o);
      if (o.kind === "npc") {
        if (b.hp <= 0 || b.dead) o.gone = o.gone ?? "down";
        const r = b.hp / b.max_hp;
        o.band = b.hp <= 0 ? "down" : r >= 1 ? "unhurt" : r > 0.5 ? "hurt" : r > 0.25 ? "bloodied" : "barely standing";
      } else if (b.dead) o.gone = "down";
    }
    this.c.effects = this.c.effects.filter((e) => this.c.order.some((o) => o.id === e.id && !o.gone) && this.body(this.find(e.id)).conditions.includes(e.condition));
    const up = (s: Combatant["side"]) => standing(this.c).some((o) => o.side === s && this.body(o).hp > 0);
    const players = this.c.order.filter((o) => o.kind === "pc");
    if (!up("enemies")) this.finish("victory");
    else if (players.every((o) => o.gone === "fled")) this.finish("escaped");
    else if (players.every((o) => o.gone || this.pc(o).hp <= 0)) this.finish("defeat");
  }
  finish(result: string) {
    const c = this.t.s.scene.combat; if (!c) return;
    const gone = c.order.filter((o) => o.gone === "fled").map((o) => o.name);
    this.t.fightOver = { result, rounds: c.round, fled: gone, enemies: c.order.filter((o) => o.side === "enemies").map((o) => `${o.name}: ${o.gone ?? o.band}`) };
    for (const e of c.effects) { const o = c.order.find((x) => x.id === e.id); if (o) this.t.cond(this.body(o), e.condition, false); }
    for (const o of c.order) if (o.kind === "pc") this.t.cond(this.pc(o), "raging", false);
    // Thrown weapons are lost only if you had to run.
    if (result !== "escaped" && result !== "defeat") for (const d of c.dropped) this.t.returnItem(d);
    this.t.s.scene.combat = null;
    this.t.move(5);
    this.t.note(result === "victory" ? "The fight is over." : result === "escaped" ? "You got away." : result === "defeat" ? "Everyone is down." : "The fight stops.");
  }

  // ---- turn order --------------------------------------------------------
  /** Plays enemy turns until a player has to decide something, or the fight ends. */
  resume() {
    this.sync();
    if (this.over) return;
    if (this.c.idx === -1) this.next();
    for (let guard = 0; guard < 200 && !this.over; guard++) {
      const o = current(this.c);
      if (o.kind === "pc" && !o.gone && this.able(o)) return;
      if (o.kind === "npc" && this.able(o)) this.runNpc(o);
      if (this.over) return;
      this.endTurn();
    }
  }
  private next() {
    for (let i = 0; i < this.c.order.length * 2; i++) {
      this.c.idx++;
      if (this.c.idx >= this.c.order.length) { this.c.idx = 0; this.c.round++; }
      if (!current(this.c).gone) break;
    }
    this.begin(current(this.c));
  }
  private begin(o: Combatant) {
    const c = this.c;
    c.turnAt = new Date().toISOString();
    o.reaction = true; o.dodging = false; o.disengaged = false;
    const stuck = this.has(o, "restrained") || this.has(o, "grappled");
    c.now = { move: stuck ? 0 : o.speed, action: true, bonus: true, attacks: 0 };
    if (o.kind === "pc") {
      const p = this.pc(o);
      if (p.hp <= 0 && !p.dead && !p.conditions.includes("stable")) { this.t.t_death_save({ character: p.name }); this.sync(); }
    } else {
      o.spent = (o.spent ?? []).filter((s) => { const [, n] = s.split("|"); return Number(n) > 6 || this.t.rng(6) < Number(n); });
      if (this.has(o, "prone") && this.able(o)) { this.t.cond(this.body(o), "prone", false); this.t.touch(this.npc(o)); c.now.move = Math.max(0, c.now.move - Math.ceil(o.speed / 2)); }
    }
  }
  private endTurn() {
    const o = current(this.c);
    // A creature shakes off lingering effects with a save at the end of its own turn.
    for (const e of this.c.effects.filter((x) => x.id === o.id)) if (this.save(o, e.ability as Ability, e.dc, `Shake off ${e.condition}`)) { this.t.cond(this.body(o), e.condition, false); if (o.kind === "npc") this.t.touch(this.npc(o)); }
    this.sync();
    if (!this.over) this.next();
  }

  // ---- dice --------------------------------------------------------------
  private save(o: Combatant, ab: Ability, dc: number, why: string) {
    const b = this.body(o);
    const ad: Adv = ab === "dex" && o.dodging ? "advantage" : ab === "str" && b.conditions.includes("raging") ? "advantage" : "none";
    return this.t.t_roll_save({ target: b.name, ability: ab, dc, advantage: ad, reason: why, npc_bonus: o.kind === "npc" ? baseStats(this.npc(o))[ab] : undefined }).success;
  }
  private advantage(a: Combatant, b: Combatant, melee: boolean, extra: Adv[] = []): Adv {
    const list = [...extra], d = feet(a, b);
    if (["blinded", "frightened", "poisoned", "prone", "restrained"].some((k) => this.has(a, k))) list.push("disadvantage");
    if (EASY.some((k) => this.has(b, k))) list.push("advantage");
    if (this.has(b, "prone")) list.push(d <= 5 ? "advantage" : "disadvantage");
    if (b.dodging && this.able(b)) list.push("disadvantage");
    if (!melee && this.foes(a).some((f) => feet(a, f) <= 5 && this.able(f))) list.push("disadvantage");
    return combineAdv(...list);
  }
  private swing(a: Combatant, b: Combatant, name: string, bonus: number, adv: Adv, critOn = 20) {
    const cover = coverBonus(this.c, a, b), ac = this.ac(b) + cover;
    const r = rollD20(bonus, adv, this.t.rng);
    const crit = r.natural >= critOn || (r.natural !== 1 && r.total >= ac && feet(a, b) <= 5 && (this.has(b, "paralyzed") || this.has(b, "unconscious")));
    const hit = r.natural >= critOn || (r.natural !== 1 && r.total >= ac);
    this.t.log({ label: `${name} at ${b.name}`, who: a.name, rolls: r.rolls, adv, parts: [{ label: "Bonus", value: bonus }], total: r.total, vs: { label: cover ? "AC with cover" : "AC", value: ac }, outcome: crit ? "Critical hit" : hit ? "Hit" : "Miss", good: a.side === "players" ? hit : !hit }, a.kind === "pc" ? a.id : null);
    return { hit, crit };
  }
  private damage(a: Combatant, b: Combatant, name: string, dice: string, type: string, crit: boolean, opts: { half?: boolean; quiet?: boolean } = {}) {
    const d = rollDice(dice, this.t.rng, crit);
    let amount = Math.max(0, opts.half ? Math.floor(d.total / 2) : d.total);
    let note = `${type} damage to ${b.name}${opts.half ? ", halved" : ""}`;
    if (this.has(b, "raging") && PHYSICAL.includes(type)) { amount = Math.floor(amount / 2); note += ", rage halves it"; }
    this.t.log({ label: `${name} damage`, who: a.name, rolls: d.rolls, parts: [{ label: d.expr, value: d.total }], total: amount, note, good: a.side === "players" ? true : false }, a.kind === "pc" ? a.id : null);
    this.apply(b, amount, crit);
  }
  private apply(b: Combatant, amount: number, crit = false) {
    if (b.kind === "pc") this.t.hurtPc(this.pc(b), amount, crit);
    else this.t.hurtNpc(this.npc(b), amount);
    this.sync();
  }
  private afflict(o: Combatant, condition: string, dc: number, ability: Ability) {
    if (o.gone || this.over || this.body(o).hp <= 0) return;
    this.t.cond(this.body(o), condition, true);
    if (o.kind === "npc") this.t.touch(this.npc(o));
    if (condition !== "prone" && !this.c.effects.some((e) => e.id === o.id && e.condition === condition)) this.c.effects.push({ id: o.id, condition, dc, ability });
    this.t.note(`${o.name} is ${condition}.`);
  }

  // ---- moving ------------------------------------------------------------
  private walk(o: Combatant, path: Pos[]) {
    let free: Pos = { x: o.x, y: o.y };
    // Someone stopped in an ally's square falls back to the last empty one.
    const settle = () => { if (!canStop(this.c, o, o)) { o.x = free.x; o.y = free.y; } };
    for (let i = 1; i < path.length && !this.over; i++) {
      if (!o.disengaged) {
        for (const f of this.foes(o)) {
          if (!f.reaction || !this.able(f) || feet(f, o) > this.reachOf(f) || feet(f, path[i]) <= this.reachOf(f)) continue;
          f.reaction = false;
          this.t.note(`${f.name} strikes as ${o.name} moves away.`);
          this.opportunity(f, o);
          if (this.over) return;
          if (this.body(o).hp <= 0) { settle(); return; }
        }
      }
      o.x = path[i].x; o.y = path[i].y;
      if (canStop(this.c, o, o)) free = { x: o.x, y: o.y };
    }
  }
  private reachOf(o: Combatant) {
    if (o.kind === "pc") return 5;
    return Math.max(0, ...this.acts(o).map((a) => (a.kind === "strike" ? a.reach : 0)));
  }
  private opportunity(a: Combatant, b: Combatant) {
    if (a.kind === "pc") {
      const w = attacks(this.pc(a), this.t.s.items).filter((x) => !x.ranged).sort((x, y) => y.bonus - x.bonus)[0];
      if (w) this.weapon(a, b, w.name, {});
    } else { const s = this.acts(a).find((x): x is Strike => x.kind === "strike" && x.reach > 0); if (s) this.strike(a, b, s); }
  }

  // ---- players -----------------------------------------------------------
  /** One player decision. Throws a readable message if it isn't allowed. */
  act(characterId: string, op: Op) {
    const c = this.c, o = current(c);
    if (!o || o.id !== characterId) throw new Error(`It's ${o?.name ?? "someone else"}'s turn.`);
    const p = this.pc(o);
    if (!this.able(o)) throw new Error(`${p.name} can't act right now.`);
    const needAction = () => { if (!c.now.action) throw new Error("You've already used your action this turn."); };
    const needBonus = () => { if (!c.now.bonus) throw new Error("You've already used your bonus action this turn."); };
    switch (op.op) {
      case "move": {
        if (this.has(o, "prone")) throw new Error("Stand up first.");
        const map = reachable(c, o, c.now.move), s = map.get(key(op));
        if (!s || !canStop(c, o, op) || (op.x === o.x && op.y === o.y)) throw new Error("You can't reach that square.");
        c.now.move -= s.cost;
        this.walk(o, pathTo(map, op));
        break;
      }
      case "attack": {
        const b = this.find(op.target);
        if (b.gone || b.side === o.side) throw new Error("Choose an enemy.");
        const w = attacks(p, this.t.s.items).find((x) => x.name.toLowerCase() === op.weapon.toLowerCase());
        if (!w) throw new Error(`${p.name} isn't carrying that.`);
        const e = EQUIPMENT.find((x) => x.index === this.t.s.items.find((i) => i.character_id === p.id && i.name === w.name)?.srd);
        this.inRange(o, b, e, w.ranged);
        let offhand = false;
        if (op.bonus) {
          needBonus();
          const unarmed = w.name === "Unarmed strike" && p.class === "monk";
          offhand = !unarmed;
          if (!unarmed && !(c.now.light && e?.props.includes("light"))) throw new Error("A bonus attack needs a light weapon after attacking with another light weapon.");
          if (offhand) { const qty = this.t.s.items.filter((i) => i.character_id === p.id && EQUIPMENT.find((x) => x.index === i.srd)?.props.includes("light")).reduce((n, i) => n + i.qty, 0); if (qty < 2) throw new Error("You need a second light weapon."); }
          c.now.bonus = false;
        } else if (c.now.attacks > 0) c.now.attacks--;
        else { needAction(); c.now.action = false; c.now.attacks = this.attacksPerAction(p) - 1; }
        if (e?.props.includes("light")) c.now.light = true;
        if (e?.props.includes("ammunition")) this.t.spendAmmo(p, e.index);
        this.weapon(o, b, w.name, { offhand });
        // A thrown weapon leaves your hand.
        if (!this.over && e?.props.includes("thrown") && feet(o, b) > 5) { const it = this.t.s.items.find((i) => i.character_id === p.id && i.name === w.name); if (it) { this.t.note(`The ${w.name.toLowerCase()} lands by ${b.name}; you can pick it up after the fight.`); c.dropped.push({ ...it, qty: 1 }); this.t.takeItem(it, 1); } }
        break;
      }
      case "cast": this.cast(o, p, op, needAction, needBonus); break;
      case "do": this.special(o, p, op.what, needAction, needBonus); break;
      case "flee": {
        if (!isEdge(c, o)) throw new Error("Get to the edge of the map to leave the fight.");
        if (c.now.move < 5) throw new Error("You need movement left to leave.");
        if (!o.disengaged && this.foes(o).some((f) => feet(f, o) <= this.reachOf(f) && this.able(f))) throw new Error("An enemy is right on you. Disengage or move clear first.");
        o.gone = "fled"; this.t.note(`${o.name} gets away.`); this.sync();
        if (!this.over) this.endTurn();
        break;
      }
      case "end": this.endTurn(); break;
    }
    this.sync();
    this.resume();
  }
  private attacksPerAction(p: Character) { return p.level >= 5 && ["barbarian", "fighter", "monk", "paladin", "ranger"].includes(p.class) ? 2 : 1; }
  private inRange(a: Combatant, b: Combatant, e: (typeof EQUIPMENT)[number] | undefined, ranged: boolean) {
    const d = feet(a, b), reach = e?.props.includes("reach") ? 10 : 5, long = e?.range?.long ?? 0;
    if (!canSee(this.c, a, b)) throw new Error("Something solid is in the way.");
    if (ranged || (e?.props.includes("thrown") && d > reach)) { if (d > (long || e?.range?.normal || reach)) throw new Error(`${b.name} is out of range (${d} ft).`); }
    else if (d > reach) throw new Error(`${b.name} is ${d} ft away. Move closer.`);
  }
  private weapon(a: Combatant, b: Combatant, name: string, o: { offhand?: boolean }) {
    const p = this.pc(a), w = attacks(p, this.t.s.items).find((x) => x.name === name)!;
    const e = EQUIPMENT.find((x) => x.index === this.t.s.items.find((i) => i.character_id === p.id && i.name === name)?.srd);
    const d = feet(a, b), reach = e?.props.includes("reach") ? 10 : 5, melee = !w.ranged && d <= reach;
    const normal = e?.range?.normal && (w.ranged || e.props.includes("thrown")) ? e.range.normal : reach;
    const adv = this.advantage(a, b, melee, [!melee && e?.range?.long && d > normal && d > reach ? "disadvantage" : "none"]);
    const { hit, crit } = this.swing(a, b, name, w.bonus, adv, p.choices.subclass === "champion" ? 19 : 20);
    if (!hit) return;
    let dice = w.damage;
    // The off hand doesn't add the ability bonus, unless it's negative or they trained for it.
    if (o.offhand && ![p.choices["fighting style"]].flat().includes("two-weapon-fighting")) dice = dice.replace(/\+\d+$/, "");
    if (p.conditions.includes("raging") && melee) dice += `+${p.level >= 9 ? 3 : 2}`;
    const ally = standing(this.c).some((x) => x.id !== a.id && x.side === a.side && this.able(x) && feet(x, b) <= 5);
    if (p.class === "rogue" && current(this.c)?.id === a.id && !this.c.now.sneak && (w.ranged || e?.props.includes("finesse")) && adv !== "disadvantage" && (adv === "advantage" || ally)) { dice += `+${Math.ceil(p.level / 2)}d6`; this.c.now.sneak = true; this.t.note("Sneak Attack."); }
    this.damage(a, b, name, dice, w.type, crit);
  }
  private special(o: Combatant, p: Character, what: string, needAction: () => void, needBonus: () => void) {
    const now = this.c.now;
    const cunning = p.class === "rogue" && p.level >= 2;
    const spend = () => { if (cunning && now.bonus) now.bonus = false; else { needAction(); now.action = false; } };
    switch (what) {
      case "dash": spend(); now.move += this.has(o, "restrained") || this.has(o, "grappled") ? 0 : o.speed; this.t.note(`${p.name} dashes.`); break;
      case "disengage": spend(); o.disengaged = true; this.t.note(`${p.name} disengages.`); break;
      case "dodge": needAction(); now.action = false; o.dodging = true; this.t.note(`${p.name} dodges.`); break;
      case "stand": {
        if (!this.has(o, "prone")) throw new Error("You're already standing.");
        const cost = Math.ceil(o.speed / 2); if (now.move < cost) throw new Error("Not enough movement to stand.");
        now.move -= cost; this.t.cond(p, "prone", false); break;
      }
      case "rage": needBonus(); if (p.conditions.includes("raging")) throw new Error("You're already raging."); this.t.t_use_feature({ character: p.name, feature: "Rage", amount: 1 }); now.bonus = false; this.t.cond(p, "raging", true); break;
      case "second wind": { needBonus(); this.t.t_use_feature({ character: p.name, feature: "Second Wind", amount: 1 }); now.bonus = false; this.t.t_heal({ target: p.name, dice: `1d10+${p.level}`, reason: "Second Wind" }); break; }
      case "action surge": if (now.action) throw new Error("Use your action first."); this.t.t_use_feature({ character: p.name, feature: "Action Surge", amount: 1 }); now.action = true; break;
      case "escape": {
        const e = this.c.effects.find((x) => x.id === o.id && ["grappled", "restrained"].includes(x.condition)) ?? (this.has(o, "grappled") || this.has(o, "restrained") ? { condition: this.has(o, "grappled") ? "grappled" : "restrained", dc: 12 } : null);
        if (!e) throw new Error("Nothing is holding you.");
        needAction(); now.action = false;
        const skill = (["athletics", "acrobatics"] as const).map((s) => ({ s, m: mod(p.abilities[s === "athletics" ? "str" : "dex"]) + (p.skills[s] ? profBonus(p.level) : 0) })).sort((a, b) => b.m - a.m)[0].s;
        if (this.t.t_roll_check({ character: p.name, skill, ability: undefined, dc: e.dc, advantage: "none", reason: "Break free" }).success) { this.t.cond(p, e.condition, false); now.move = o.speed; }
        break;
      }
      case "potion": {
        const it = this.t.s.items.find((i) => i.character_id === p.id && /healing/i.test(i.name) && /potion/i.test(i.name));
        if (!it) throw new Error("You don't have a healing potion.");
        needBonus(); now.bonus = false;
        this.t.takeItem(it, 1); this.t.t_heal({ target: p.name, dice: "2d4+2", reason: it.name }); break;
      }
      default: throw new Error("You can't do that.");
    }
  }
  private cast(o: Combatant, p: Character, op: Extract<Op, { op: "cast" }>, needAction: () => void, needBonus: () => void) {
    const sp = find(SPELLS, op.spell), cs = sp && parseSpell(sp), st = spellStats(p), c = this.c;
    if (!sp || !p.spells.includes(sp.index)) throw new Error(`${p.name} doesn't know that spell.`);
    if (!cs || !st) throw new Error("Describe how you use this spell and the DM will run it.");
    if (cs.time === "bonus") needBonus(); else needAction();
    const area = cs.shape !== "single";
    let targets: Combatant[], point: Pos;
    if (area) {
      if (op.x === undefined || op.y === undefined) throw new Error("Choose where to aim it.");
      point = { x: op.x, y: op.y };
      if (cs.shape === "sphere" && (feet(o, point) > Math.max(cs.range, 5) || !canSee(c, o, point))) throw new Error("You can't aim there.");
      targets = inArea(c, o, point, cs.shape as "sphere", cs.size).filter((x) => this.body(x).hp > 0);
      if (!targets.length) throw new Error("Nobody would be caught in that.");
    } else {
      const b = this.find(op.target ?? "");
      if (cs.how === "heal" ? b.side !== o.side : b.side === o.side) throw new Error(cs.how === "heal" ? "Choose an ally." : "Choose an enemy.");
      if (b.gone && cs.how !== "heal") throw new Error("They're already out of the fight.");
      if (b.kind === "pc" && this.pc(b).dead) throw new Error(`${b.name} is dead.`);
      if (b.id !== o.id && feet(o, b) > Math.max(5, cs.range)) throw new Error(`${b.name} is out of range.`);
      if (b.id !== o.id && !canSee(c, o, b)) throw new Error("You can't see them.");
      targets = [b];
    }
    // Spends the slot, and refuses if there isn't one.
    this.t.t_cast_spell({ character: p.name, spell: sp.name, slot: op.slot, ritual: false, free_use: false });
    if (cs.time === "bonus") c.now.bonus = false; else c.now.action = false;
    const up = sp.level ? op.slot - sp.level : 0;
    let dice = cs.dice;
    const scale = (n: number) => dice.replace(/^(\d+)d/, (_, k) => `${Number(k) + n}d`);
    if (!sp.level) { const tier = p.level >= 5 ? 1 : 0; if (sp.index !== "eldritch-blast") dice = scale(tier * Number(dice.match(/^(\d+)d/)?.[1] ?? 0)); }
    else if (up > 0 && cs.perSlot && cs.perSlot !== "dart") dice = scale(up * Number(cs.perSlot.match(/^(\d+)d/)?.[1] ?? 0));
    if (cs.addMod) dice += `+${Math.max(0, mod(p.abilities[st.ability]))}`;
    if (cs.how === "heal") { const b = targets[0]; if (b.gone === "down" && b.kind === "npc") throw new Error("They can't be healed."); this.t.t_heal({ target: this.body(b).name, dice, reason: sp.name }); return; }
    if (cs.how === "auto") { const darts = cs.count + up; for (let i = 0; i < darts && !this.over && !targets[0].gone; i++) this.damage(o, targets[0], sp.name, dice, cs.type, false); return; }
    if (cs.how === "attack") {
      const beams = sp.index === "eldritch-blast" && p.level >= 5 ? 2 : 1;
      for (let i = 0; i < beams && !this.over && !targets[0].gone; i++) {
        const { hit, crit } = this.swing(o, targets[0], sp.name, st.attack, this.advantage(o, targets[0], sp.attack === "melee", []));
        if (hit) this.damage(o, targets[0], sp.name, dice, cs.type, crit);
      }
      return;
    }
    for (const b of targets) {
      if (this.over) return;
      const good = this.save(b, cs.ability!, st.dc, sp.name);
      if (!good || cs.half) this.damage(o, b, sp.name, dice, cs.type, false, { half: good });
      if (!good && !this.over) for (const k of cs.conditions) this.afflict(b, k, st.dc, cs.ability!);
    }
  }

  // ---- enemies -----------------------------------------------------------
  private acts(o: Combatant): MonsterAct[] {
    const n = this.npc(o), parsed = parseActions(actionsOf({ ...n, dead: false }, this.t.s.art));
    if (parsed.some((a) => a.kind === "strike")) return parsed;
    return [...parsed, { kind: "strike", name: "Strike", bonus: 3, reach: 5, range: 0, long: 0, damage: ["1d4+1"], type: "bludgeoning", count: 1, conditions: [] }];
  }
  private strike(a: Combatant, b: Combatant, s: Strike) {
    const melee = s.reach > 0 && feet(a, b) <= s.reach;
    const pack = /pack/.test(a.tactic ?? "") && standing(this.c).some((x) => x.id !== a.id && x.side === a.side && feet(x, b) <= 5 && this.able(x));
    const { hit, crit } = this.swing(a, b, s.name, s.bonus, this.advantage(a, b, melee, [pack ? "advantage" : "none", !melee && feet(a, b) > s.range ? "disadvantage" : "none"]));
    if (!hit) return;
    this.damage(a, b, s.name, s.damage.join("+"), s.type, crit);
    if (this.over || b.gone || this.body(b).hp <= 0) return;
    for (const k of s.conditions) {
      if (this.has(b, k)) continue;
      const dc = s.dc ?? 11, ab = s.ability ?? "str";
      if (!s.dc || !s.ability || !this.save(b, ab, dc, `${s.name}: ${k}`)) this.afflict(b, k, dc, ab);
    }
  }
  private blast(a: Combatant, s: Blast, aim: Combatant) {
    a.spent = [...(a.spent ?? []), ...(s.recharge ? [`${s.name}|${s.recharge}`] : [])];
    this.t.note(`${a.name} uses ${s.name}.`);
    const hit = s.shape === "single" ? [aim] : s.shape === "sphere" ? inArea(this.c, a, a, "sphere", s.size) : inArea(this.c, a, aim, s.shape, s.size);
    for (const b of hit.filter((x) => x.side !== a.side && this.body(x).hp > 0)) {
      if (this.over) return;
      const good = this.save(b, s.ability, s.dc, s.name);
      if (s.damage && (!good || s.half)) this.damage(a, b, s.name, s.damage, s.type, false, { half: good });
      if (!good && !this.over) for (const k of s.conditions) if (!this.has(b, k)) this.afflict(b, k, s.dc, s.ability);
    }
  }
  private runNpc(o: Combatant) {
    const c = this.c, foes = this.foes(o);
    if (!foes.length) return;
    const held = this.has(o, "grappled") || this.has(o, "restrained");
    if (held && this.t.rng(20) >= 12) { for (const k of ["grappled", "restrained"]) this.t.cond(this.body(o), k, false); this.t.touch(this.npc(o)); this.t.note(`${o.name} breaks free.`); c.now.action = false; return; }
    const scared = this.has(o, "frightened") || (o.tactic === "coward" && this.hurt(o) <= 0.5) || (o.tactic === "skirmisher" && this.hurt(o) <= 0.25);
    if (scared && !held) { this.runAway(o, foes); return; }
    const acts = this.acts(o), strikes = acts.filter((a): a is Strike => a.kind === "strike");
    const ready = acts.filter((a): a is Blast => a.kind === "blast" && !(o.spent ?? []).some((s) => s.split("|")[0] === a.name));
    const score = (f: Combatant) => feet(o, f) + (o.tactic === "skirmisher" ? this.hurt(f) * 25 : 0) + (o.tactic === "pack" && standing(c).some((x) => x.side === o.side && x.id !== o.id && feet(x, f) <= 5) ? -15 : 0);
    const target = [...foes].sort((a, b) => score(a) - score(b))[0];

    const shot = strikes.filter((s) => s.range > 0).sort((a, b) => b.range - a.range)[0], blade = strikes.filter((s) => s.reach > 0).sort((a, b) => avg(b) * b.count - avg(a) * a.count)[0];
    const wantsRange = !!shot && (o.tactic === "ranged" || !blade);
    if (wantsRange) this.stepTo(o, (p) => { const near = Math.min(...foes.map((f) => feet(p, f))); return canSee(c, p, target) && feet(p, target) <= shot.range ? Math.min(near, 30) : -feet(p, target); });
    else if (feet(o, target) > (blade?.reach ?? 5)) {
      this.stepTo(o, (p) => (feet(p, target) <= (blade?.reach ?? 5) ? 1000 : 0) - this.walkDistance(o, p, target));
      if (this.over || this.body(o).hp <= 0) return;
    }
    // Specials are worth using when they catch someone; saved effects beat a plain hit.
    const b = ready.find((s) => (s.shape === "single" ? feet(o, target) <= s.range && canSee(c, o, target) : (s.shape === "sphere" ? inArea(c, o, o, "sphere", s.size) : inArea(c, o, target, s.shape, s.size)).some((x) => x.side !== o.side && this.body(x).hp > 0)) && (s.recharge > 0 || !strikes.length));
    if (b) { c.now.action = false; this.blast(o, b, target); return; }
    const pick = blade && feet(o, target) <= blade.reach ? blade : shot && feet(o, target) <= shot.long && canSee(c, o, target) ? shot : null;
    if (pick) {
      c.now.action = false;
      for (let i = 0; i < pick.count && !this.over; i++) {
        const t = target.gone || this.body(target).hp <= 0 ? this.foes(o).find((f) => feet(o, f) <= Math.max(pick.reach, pick.range) && canSee(c, o, f)) : target;
        if (!t) break;
        this.strike(o, t, pick);
      }
    } else if (!held) { c.now.action = false; c.now.move += o.speed; this.stepTo(o, (p) => -this.walkDistance(o, p, target)); }
  }
  /** Walking distance to a foe, so enemies go round walls instead of getting stuck on them. */
  private distances = new Map<string, Map<string, number>>();
  private walkDistance(o: Combatant, p: Pos, target: Combatant) {
    const k = `${this.c.round}:${this.c.idx}:${target.id}:${target.x},${target.y}`;
    let m = this.distances.get(k);
    if (!m) {
      const ghost = { ...target, side: o.side };
      m = new Map([...reachable({ ...this.c, order: this.c.order.filter((x) => x.id !== o.id && x.side === o.side).concat(ghost) }, ghost, 1000)].map(([q, s]) => [q, s.cost]));
      this.distances.set(k, m);
    }
    return m.get(key(p)) ?? 999;
  }
  private stepTo(o: Combatant, value: (p: Pos) => number) {
    const map = reachable(this.c, o, this.c.now.move);
    let best: { p: Pos; v: number; cost: number } | null = null;
    for (const s of map.values()) { if (!canStop(this.c, o, s)) continue; const v = value(s); if (!best || v > best.v || (v === best.v && s.cost < best.cost)) best = { p: s, v, cost: s.cost }; }
    if (!best || (best.p.x === o.x && best.p.y === o.y)) return;
    this.c.now.move -= best.cost;
    this.walk(o, pathTo(map, best.p));
  }
  private runAway(o: Combatant, foes: Combatant[]) {
    const c = this.c;
    if (foes.some((f) => feet(f, o) <= 5)) o.disengaged = true; else c.now.move += o.speed;
    c.now.action = false;
    this.stepTo(o, (p) => Math.min(...foes.map((f) => feet(p, f))) + (isEdge(c, p) ? 40 : 0));
    if (!this.over && isEdge(c, o) && !foes.some((f) => feet(f, o) <= 5) && this.body(o).hp > 0) { o.gone = "fled"; this.t.note(`${o.name} runs off.`); this.sync(); }
  }

  // ---- the DM ------------------------------------------------------------
  /** Takes part of the current player's turn when the DM resolves something they described. */
  spend(characterId: string, what: "action" | "bonus action" | "reaction") {
    const o = this.find(characterId);
    if (what === "reaction") { if (!o.reaction) throw new Error(`${o.name} has no reaction left.`); o.reaction = false; return; }
    if (current(this.c).id !== o.id) throw new Error(`It isn't ${o.name}'s turn.`);
    const k = what === "action" ? "action" : "bonus";
    if (!this.c.now[k]) throw new Error(`${o.name} has already used their ${what}.`);
    this.c.now[k] = false;
  }
  place(name: string, x: number, y: number) {
    const o = this.find(name), p = nearestFree(this.c.rows, standing(this.c).filter((s) => s.id !== o.id), { x, y });
    o.x = p.x; o.y = p.y;
  }
  /** The fight as the DM reads it. */
  describe(): string {
    const c = this.c, o = current(c);
    return [`FIGHT, round ${c.round}. ${c.setting}, grid ${c.rows[0].length}x${c.rows.length}, 5 ft squares, (0,0) top left. ${o ? `${o.name}'s turn: ${c.now.action ? "action" : "no action"}, ${c.now.bonus ? "bonus action" : "no bonus action"}, ${c.now.move} ft of movement left.` : ""}`,
      ...c.order.map((x) => `- ${x.name} (${x.side}${x.gone ? `, ${x.gone}` : ""}) at ${x.x},${x.y}${x.kind === "npc" ? `, ${x.band}` : ""}${x.dodging ? ", dodging" : ""}`),
      `Map (# wall, ~ rough, o low cover):\n${c.rows.join("\n")}`].join("\n");
  }
}
const avg = (s: Strike) => s.damage.reduce((t, d) => { const m = d.match(/(\d+)d(\d+)/); return t + (m ? (Number(m[1]) * (Number(m[2]) + 1)) / 2 : 0) + Number(d.match(/[+-]\d+$/)?.[0] ?? (m ? 0 : d)); }, 0);
