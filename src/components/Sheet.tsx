import { armorInfo, attacks, formatCp, formatTime, mod, passivePerception, saveMod, skillMod, spellStats, XP_FOR_LEVEL } from "@/lib/engine/character";
import { ABILITIES, EQUIPMENT, SPELLS, titleCase } from "@/lib/engine/srd";
import type { Character, Item } from "@/lib/engine/types";

const sign = (n: number) => (n >= 0 ? `+${n}` : `${n}`);

export function Sheet({ c, items, mine, onEquip }: { c: Character; items: Item[]; mine: boolean; onEquip?: (i: Item, on: boolean) => void }) {
  const own = items.filter((i) => i.character_id === c.id), ai = armorInfo(c, items), st = spellStats(c);
  const next = XP_FOR_LEVEL[c.level + 1];
  return (
    <>
      <div>
        <h2>{c.name}</h2>
        <p>Level {c.level} {titleCase((c.lineage ?? c.species).replace(/^(elven-lineage|draconic-ancestor|gnomish-lineage|giant-ancestry|fiendish-legacy)-/, ""))} {c.lineage ? titleCase(c.species) : ""} {titleCase(c.class)}</p>
        <p>{c.day_done ? "Day finished" : formatTime(c.minute)}{c.inspiration ? ", inspired" : ""}</p>
      </div>
      {c.dead && <p className="err">{c.name} has died.</p>}
      <div className="hp">
        <div className="row between"><strong>{c.hp} of {c.max_hp} HP{c.temp_hp ? ` (+${c.temp_hp} temporary)` : ""}</strong>{c.hp === 0 && !c.dead && <span>Death saves: {c.death_saves.s} passed, {c.death_saves.f} failed</span>}</div>
        <div className="bar" role="meter" aria-valuenow={c.hp} aria-valuemin={0} aria-valuemax={c.max_hp} aria-label="Hit points"><i style={{ width: `${(100 * c.hp) / c.max_hp}%` }} /></div>
        {(c.conditions.length > 0 || c.concentration) && <p>{[...c.conditions.map(titleCase), c.concentration && `Concentrating on ${c.concentration}`].filter(Boolean).join(", ")}</p>}
      </div>
      <div className="vitals">
        <div><b>{ai.ac}</b>Armor</div><div><b>{sign(mod(c.abilities.dex))}</b>Initiative</div><div><b>{c.speed}</b>Speed</div><div><b>{passivePerception(c)}</b>Passive</div><div><b>{c.hit_dice_left}</b>Hit dice</div>
      </div>
      <div className="abil">{ABILITIES.map((a) => <div key={a}><small>{a.toUpperCase()}</small><b>{sign(mod(c.abilities[a]))}</b><small>{c.abilities[a]}</small></div>)}</div>
      <p>Saves: {ABILITIES.filter((a) => c.saves.includes(a)).map((a) => `${a.toUpperCase()} ${sign(saveMod(c, a))}`).join(", ")}</p>
      <div><h3>Skills</h3><ul className="list">{Object.keys(c.skills).sort().map((s) => <li key={s}><span>{titleCase(s)}{c.skills[s] === "expert" ? " (expert)" : ""}</span><span>{sign(skillMod(c, s))}</span></li>)}</ul></div>
      <div><h3>Attacks</h3><ul className="list">{attacks(c, items).map((a) => <li key={a.name}><span>{a.name}</span><span>{sign(a.bonus)} to hit, {a.damage} {a.type}</span></li>)}</ul></div>
      {c.spells.length > 0 && (
        <div><h3>Spells</h3>
          {st && <p>Attack {sign(st.attack)}, save DC {st.dc}</p>}
          {Object.entries(c.slots).map(([l, s]) => <p key={l}>Level {l} slots: {s.max - s.used} of {s.max}</p>)}
          {c.spells.map((i) => { const s = SPELLS.find((x) => x.index === i); return s && <details key={i}><summary>{s.name}{s.level ? "" : " (cantrip)"}</summary><p>{s.time}, {s.range}, {s.duration}{"\n"}{s.desc}</p></details>; })}
        </div>
      )}
      {Object.keys(c.uses).length > 0 && <div><h3>Limited uses</h3><ul className="list">{Object.entries(c.uses).map(([k, u]) => <li key={k}><span>{k}</span><span>{u.max - u.used} of {u.max}</span></li>)}</ul></div>}
      <div><h3>Features</h3>{c.features.map((f, i) => <details key={i}><summary>{f.name}</summary><p>{f.desc.replace(/\*\*/g, "")}</p></details>)}</div>
      <div><h3>Pack</h3>
        <p>{formatCp(c.cp)}</p>
        <ul className="list">{own.map((i) => {
          const e = EQUIPMENT.find((x) => x.index === i.srd), wearable = mine && e && (e.ac || e.damage);
          return <li key={i.id} title={i.description}><span>{i.qty > 1 ? `${i.qty} ` : ""}{i.name}</span>{wearable && onEquip ? <button className="link" onClick={() => onEquip(i, !i.equipped)}>{i.equipped ? "Put away" : "Equip"}</button> : i.equipped ? <span>Equipped</span> : null}</li>;
        })}</ul>
      </div>
      <p>{c.xp} XP{next ? `, ${Math.max(0, next - c.xp)} to level ${c.level + 1}` : ""}</p>
    </>
  );
}
