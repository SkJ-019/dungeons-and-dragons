"use client";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { type CombatSpell, parseSpell } from "@/lib/engine/abilities";
import { attacks } from "@/lib/engine/character";
import { canSee, canStop, cell, type Combatant, current, feet, height, inArea, isEdge, key, type Pos, reachable, width } from "@/lib/engine/grid";
import { EQUIPMENT, SPELLS, titleCase } from "@/lib/engine/srd";
import type { Character, Scene } from "@/lib/engine/types";
import { LANTERNS } from "./DayArc";
import { NpcFace, Portrait } from "./Face";
import type { Do, TableData } from "./TableView";

type Armed = { kind: "weapon"; name: string; bonus?: boolean } | { kind: "spell"; spell: CombatSpell; slot: number } | null;
const BAND: Record<string, number> = { unhurt: 1, hurt: 0.75, bloodied: 0.45, "barely standing": 0.18, down: 0 };
const ROUGH: Record<string, string> = { meadow: "tall grass", forest: "undergrowth", cave: "rubble", ruins: "rubble", street: "mud", indoors: "clutter", marsh: "bog", road: "brush", coast: "wet sand" };
const SOLID: Record<string, string> = { meadow: "a boulder", forest: "a tree", cave: "rock", ruins: "a wall", street: "a building", indoors: "a wall", marsh: "a dead tree", road: "a tree", coast: "a rock" };

export function Battle({ d, scene, me, act, busy, locked, now }: { d: TableData; scene: Scene; me: Character; act: Do; busy: boolean; locked: boolean; now: number }) {
  const c = scene.combat!, now_ = current(c), mine = now_?.id === me.id, o = c.order.find((x) => x.id === me.id);
  const free = mine && !busy && !locked && me.hp > 0;
  const weapons = useMemo(() => attacks(me, d.items).map((w) => ({ ...w, e: EQUIPMENT.find((e) => e.index === d.items.find((i) => i.character_id === me.id && i.name === w.name)?.srd), worn: d.items.some((i) => i.character_id === me.id && i.name === w.name && i.equipped) })), [me, d.items]);
  const spells = useMemo(() => me.spells.flatMap((i) => { const s = SPELLS.find((x) => x.index === i), p = s && parseSpell(s); return p ? [p] : []; }), [me.spells]);
  const [picked, setPicked] = useState<Armed>(null), [aim, setAim] = useState<Pos | null>(null), [talk, setTalk] = useState(false), [draft, setDraft] = useState("");
  const board = useRef<HTMLDivElement>(null);
  const first = weapons.find((w) => w.worn) ?? weapons[0];
  // Until you choose something else, clicking an enemy uses the weapon in your hand.
  const armed: Armed = picked ?? (first ? { kind: "weapon", name: first.name } : null);
  const canSwing = c.now.action || c.now.attacks > 0;
  const prone = me.conditions.includes("prone");
  const moves = useMemo(() => (free && o && !prone ? reachable(c, o, c.now.move) : null), [free, o, prone, c]);
  const send = async (op: Record<string, unknown>) => { setAim(null); const ok = await act({ type: "fight", scene: scene.id, do: op }); if (ok && op.op !== "move") setPicked(null); };
  const color = (id: string) => LANTERNS[Math.max(0, d.characters.filter((x) => !x.retired).findIndex((x) => x.id === id)) % 2];

  useEffect(() => {
    // On small screens the map scrolls; keep whoever is acting in view.
    const b = board.current, t = c.order[c.idx];
    if (b && t) b.scrollTo({ left: (b.scrollWidth * (t.x + 0.5)) / width(c) - b.clientWidth / 2, top: (b.scrollHeight * (t.y + 0.5)) / height(c) - b.clientHeight / 2, behavior: "smooth" });
  }, [c]);

  const targetable = (t: Combatant): string | null => {
    if (!free || !o || !armed || t.gone) return null;
    const dist = feet(o, t);
    if (armed.kind === "weapon") {
      if (t.side === o.side || (armed.bonus ? !c.now.bonus : !canSwing)) return null;
      const w = weapons.find((x) => x.name === armed.name); if (!w || !canSee(c, o, t)) return null;
      const reach = w.e?.props.includes("reach") ? 10 : 5, far = w.ranged || w.e?.props.includes("thrown") ? w.e?.range?.long ?? w.e?.range?.normal ?? reach : reach;
      return dist <= Math.max(reach, far) ? "attack" : null;
    }
    if (armed.spell.time === "bonus" ? !c.now.bonus : !c.now.action) return null;
    if (armed.spell.shape !== "single") return null;
    if ((armed.spell.how === "heal") !== (t.side === o.side)) return null;
    return t.id === o.id || (dist <= Math.max(5, armed.spell.range) && canSee(c, o, t)) ? "cast" : null;
  };
  const area = armed?.kind === "spell" && armed.spell.shape !== "single" ? armed.spell : null;
  const areaReady = !!area && free && (area.time === "bonus" ? c.now.bonus : c.now.action);
  const caught = areaReady && aim && o ? inArea(c, o, aim, area.shape as "sphere", area.size) : [];
  const inBlast = (p: Pos) => { if (!areaReady || !aim || !o) return false; const ghost = { ...o, id: "?", x: p.x, y: p.y }; return inArea({ ...c, order: [ghost] }, o, aim, area.shape as "sphere", area.size).length > 0; };

  const tap = (t: Combatant) => {
    if (areaReady) { aimAt(t); return; }
    const how = targetable(t);
    if (how === "attack" && armed?.kind === "weapon") send({ op: "attack", weapon: armed.name, target: t.id, bonus: armed.bonus });
    else if (how === "cast" && armed?.kind === "spell") send({ op: "cast", spell: armed.spell.spell.index, slot: armed.slot, target: t.id });
  };
  // The first tap shows what an area spell would hit; the second, on the same spot, casts it.
  const aimAt = (p: Pos) => {
    if (aim && aim.x === p.x && aim.y === p.y && caught.length && armed?.kind === "spell") send({ op: "cast", spell: armed.spell.spell.index, slot: armed.slot, x: p.x, y: p.y });
    else setAim({ x: p.x, y: p.y });
  };
  const slotFor = (s: CombatSpell) => (s.spell.level === 0 ? 0 : Number(Object.entries(me.slots).filter(([l, v]) => Number(l) >= s.spell.level && v.used < v.max).map(([l]) => l).sort()[0] ?? -1));
  const W = width(c), H = height(c);
  const uses = (k: string) => { const u = me.uses[k]; return u && u.used < u.max; };
  const potion = d.items.some((i) => i.character_id === me.id && /potion/i.test(i.name) && /healing/i.test(i.name));
  const held = me.conditions.includes("grappled") || me.conditions.includes("restrained");
  const cunning = me.class === "rogue" && me.level >= 2 && c.now.bonus;
  const lights = weapons.filter((w) => w.e?.props.includes("light"));
  const stale = now - Date.parse(c.turnAt) > 300_000;
  const say = async (e: FormEvent) => { e.preventDefault(); const body = draft.trim(); if (body && await act({ type: "say", scene: scene.id, body })) { setDraft(""); setTalk(false); } };
  const isArmed = (a: Armed) => JSON.stringify(a?.kind === "spell" ? [a.spell.spell.index, a.slot] : a) === JSON.stringify(armed?.kind === "spell" ? [armed.spell.spell.index, armed.slot] : armed);

  return (
    <>
      <div className="arena">
        <ol className="order" aria-label={`Round ${c.round}, turn order`}>
          <li className="round">Round {c.round}</li>
          {c.order.map((x, i) => <li key={x.id} aria-current={i === c.idx ? "step" : undefined} className={`${x.side} ${x.gone ? "gone" : ""}`}>{x.name}{x.gone === "fled" ? ", fled" : x.gone === "down" ? ", down" : x.kind === "npc" && x.band !== "unhurt" ? `, ${x.band}` : ""}</li>)}
        </ol>
        <div className="board" ref={board}>
          <div className={`map ${c.setting} ${areaReady ? "aiming" : ""}`} style={{ gridTemplateColumns: `repeat(${W}, 1fr)`, aspectRatio: `${W} / ${H}` }}>
            {Array.from({ length: H }, (_, y) => Array.from({ length: W }, (_, x) => {
              const k = cell(c, x, y), step = moves?.get(key({ x, y })), go = !!step && step.cost > 0 && !!o && canStop(c, o, { x, y });
              const cls = `sq ${k === "#" ? "wall" : k === "~" ? "rough" : k === "o" ? "cover" : ""} ${inBlast({ x, y }) ? "blast" : ""}`;
              const what = k === "#" ? SOLID[c.setting] : k === "~" ? ROUGH[c.setting] : k === "o" ? "low cover" : "";
              if (areaReady && k !== "#") return <button key={`${x},${y}`} className={cls} aria-label={`Aim at column ${x + 1}, row ${y + 1}`} onClick={() => aimAt({ x, y })} />;
              return go ? <button key={`${x},${y}`} className={`${cls} go`} title={`${step.cost} ft${what ? `, ${what}` : ""}`} aria-label={`Move to column ${x + 1}, row ${y + 1}, ${step.cost} feet${what ? `, ${what}` : ""}`} onClick={() => send({ op: "move", x, y })} /> : <i key={`${x},${y}`} className={cls} title={what || undefined} />;
            }))}
            {c.order.filter((x) => x.gone !== "fled").map((x) => {
              const pc = d.characters.find((q) => q.id === x.id), hp = pc ? pc.hp / pc.max_hp : BAND[x.band ?? "unhurt"] ?? 1;
              const how = targetable(x), hit = caught.some((q) => q.id === x.id), face = d.met.some((m) => m.npc_id === x.id);
              const label = `${x.name}${pc ? `, ${pc.hp} of ${pc.max_hp} hit points` : `, ${x.band}`}${how ? `, ${how}` : ""}`;
              return (
                <button key={x.id} className={`tok ${x.side} ${x.id === now_?.id ? "turn" : ""} ${how ? "can" : ""} ${hit ? "hit" : ""} ${x.gone || (pc && pc.hp <= 0) ? "down" : ""}`} style={{ left: `${(100 * x.x) / W}%`, top: `${(100 * x.y) / H}%`, width: `${100 / W}%`, height: `${100 / H}%`, "--hp": hp } as React.CSSProperties} disabled={!how && !areaReady} aria-label={label} title={label} onClick={() => tap(x)}>
                  {pc ? <Portrait c={pc} color={color(pc.id)} /> : face ? <NpcFace id={x.id} name={x.name} size="token" /> : <span className="token initial">{x.name.replace(/^the /i, "")[0]?.toUpperCase()}{x.name.match(/\d+$/)?.[0] ?? ""}</span>}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="moves">
        {!mine ? (
          <div className="row between">
            <span>{me.hp <= 0 && !me.dead ? `${me.name} is down: ${me.death_saves.s} saves, ${me.death_saves.f} failures. ` : ""}{busy || locked ? "Resolving the turn" : `${now_?.name ?? "Someone"}'s turn`}</span>
            {now_?.kind === "pc" && stale && <button className="btn quiet" disabled={busy || locked} onClick={() => send({ op: "skip" })}>{now_.name} holds their ground</button>}
          </div>
        ) : talk ? (
          <form className="stack" onSubmit={say}>
            <textarea className="input" autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={4000} aria-label="What you try" placeholder="Kick the table at them, talk them down, use a spell in a clever way" />
            <div className="row"><button className="btn" disabled={busy || locked || !draft.trim()}>Try it</button><button type="button" className="btn quiet" onClick={() => setTalk(false)}>Back</button></div>
          </form>
        ) : (
          <>
            <div className="turnbar"><p className="budget"><strong>Your turn</strong><span className={c.now.move ? "" : "spent"}>{c.now.move} ft</span><span className={c.now.action ? "" : "spent"}>Action</span><span className={c.now.bonus ? "" : "spent"}>Bonus action</span>{c.now.attacks > 0 && <span>{c.now.attacks} more attack</span>}</p><button className="btn small" disabled={!free} onClick={() => send({ op: "end" })}>End turn</button></div>
            <div className="kit" role="group" aria-label="Attacks">
              {weapons.map((w) => <button key={w.name} className="chip" aria-pressed={isArmed({ kind: "weapon", name: w.name })} disabled={!free || !canSwing} onClick={() => setPicked({ kind: "weapon", name: w.name })}>{w.name} <small>{w.bonus >= 0 ? "+" : ""}{w.bonus}, {w.damage}</small></button>)}
              {me.class === "monk" && <button className="chip" aria-pressed={isArmed({ kind: "weapon", name: "Unarmed strike", bonus: true })} disabled={!free || !c.now.bonus} onClick={() => setPicked({ kind: "weapon", name: "Unarmed strike", bonus: true })}>Bonus strike</button>}
              {c.now.light && c.now.bonus && lights.map((w) => <button key={`off-${w.name}`} className="chip" aria-pressed={isArmed({ kind: "weapon", name: w.name, bonus: true })} disabled={!free} onClick={() => setPicked({ kind: "weapon", name: w.name, bonus: true })}>{w.name} <small>off hand</small></button>)}
              {spells.map((s) => { const slot = slotFor(s), able = slot >= 0 && (s.time === "bonus" ? c.now.bonus : c.now.action); return <button key={s.spell.index} className="chip spell" aria-pressed={isArmed({ kind: "spell", spell: s, slot })} disabled={!free || !able} title={s.spell.desc} onClick={() => { setPicked({ kind: "spell", spell: s, slot }); setAim(null); }}>{s.spell.name} <small>{s.spell.level ? (slot >= 0 ? `level ${slot} slot` : "no slots") : "cantrip"}</small></button>; })}
            </div>
            {area && areaReady && <p className="sys">{aim ? (caught.length ? `Would catch ${caught.map((x) => x.name).join(", ")}. Tap the same spot to cast.` : "Nobody's there. Tap somewhere else.") : `Tap where to aim ${area.spell.name}.`}</p>}
            <div className="kit">
              <button className="btn quiet small" disabled={!free || (!c.now.action && !cunning)} onClick={() => send({ op: "do", what: "dash" })}>Dash</button>
              <button className="btn quiet small" disabled={!free || (!c.now.action && !cunning)} onClick={() => send({ op: "do", what: "disengage" })}>Disengage</button>
              <button className="btn quiet small" disabled={!free || !c.now.action} onClick={() => send({ op: "do", what: "dodge" })}>Dodge</button>
              {prone && <button className="btn quiet small" disabled={!free} onClick={() => send({ op: "do", what: "stand" })}>Stand up</button>}
              {held && <button className="btn quiet small" disabled={!free || !c.now.action} onClick={() => send({ op: "do", what: "escape" })}>Break free</button>}
              {uses("Rage") && !me.conditions.includes("raging") && <button className="btn quiet small" disabled={!free || !c.now.bonus} onClick={() => send({ op: "do", what: "rage" })}>Rage</button>}
              {uses("Second Wind") && me.hp < me.max_hp && <button className="btn quiet small" disabled={!free || !c.now.bonus} onClick={() => send({ op: "do", what: "second wind" })}>Second Wind</button>}
              {uses("Action Surge") && !c.now.action && <button className="btn quiet small" disabled={!free} onClick={() => send({ op: "do", what: "action surge" })}>Action Surge</button>}
              {potion && me.hp < me.max_hp && <button className="btn quiet small" disabled={!free || !c.now.bonus} onClick={() => send({ op: "do", what: "potion" })}>Drink potion</button>}
              {o && isEdge(c, o) && <button className="btn quiet small" disabled={!free || c.now.move < 5} onClick={() => { if (confirm("Leave the fight?")) send({ op: "flee" }); }}>Flee</button>}
              <button className="btn quiet small" disabled={!free} onClick={() => setTalk(true)}>Something else</button>
            </div>
            {me.spells.length > spells.length && <p className="sys rest">For {me.spells.filter((i) => !spells.some((s) => s.spell.index === i)).map(titleCase).slice(0, 4).join(", ")}, use Something else.</p>}
          </>
        )}
      </div>
    </>
  );
}
