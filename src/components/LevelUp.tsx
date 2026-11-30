"use client";
import { useState } from "react";
import { mod } from "@/lib/engine/character";
import { applyLevel, type LevelInput, levelNeeds, spellChoices } from "@/lib/engine/levelup";
import { ABILITIES, ABILITY_NAMES, titleCase } from "@/lib/engine/srd";
import type { Character } from "@/lib/engine/types";

const toggle = (list: string[], v: string, max: number) => (list.includes(v) ? list.filter((x) => x !== v) : list.length < max ? [...list, v] : max === 1 ? [v] : list);
const Chip = ({ on, children, ...p }: { on: boolean; children: React.ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) => <button type="button" className="chip" aria-pressed={on} {...p}>{children}</button>;

export function LevelUp({ c, onDone, onCancel }: { c: Character; onDone: (picks: LevelInput) => Promise<boolean>; onCancel: () => void }) {
  const n = levelNeeds(c);
  const [hp, setHp] = useState<"average" | "roll">("average");
  const [boosts, setBoosts] = useState<Record<string, number>>({}), [options, setOptions] = useState<Record<string, string[]>>({});
  const [skills, setSkills] = useState<string[]>([]), [expertise, setExpertise] = useState<string[]>([]), [spells, setSpells] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  const picks: LevelInput = { hp, boosts, options, skills, expertise, spells };
  const problem = (() => { try { applyLevel(c, picks, () => 1); return ""; } catch (e) { return (e as { issues?: unknown }).issues ? "Some choices are incomplete." : (e as Error).message; } })();
  const spent = Object.values(boosts).reduce((a, b) => a + b, 0);
  const con = mod(c.abilities.con + (boosts.con ?? 0));

  return (
    <div className="empty" style={{ marginBlock: 0 }}>
      <h2>{c.name} reaches level {n.level}</h2>
      {n.subclass && <p>At level 3 you follow the {titleCase(n.subclass)} path, the one subclass the free rules include for your class.</p>}
      {n.gains.length > 0 && <div className="opt"><h3>New features</h3>{n.gains.map((g) => <details key={g.name}><summary>{g.name}</summary><p>{g.desc.replace(/\*\*/g, "")}</p></details>)}</div>}

      <div className="opt"><h3>Hit points</h3><div className="chips">
        <Chip on={hp === "average"} onClick={() => setHp("average")}>Take the average, {c.hit_die / 2 + 1 + con}</Chip>
        <Chip on={hp === "roll"} onClick={() => setHp("roll")}>Roll 1d{c.hit_die} {con >= 0 ? "+" : ""}{con}</Chip>
      </div></div>

      {n.asi && (
        <div className="opt"><h3>Ability increase</h3><p className="sys">{2 - spent} of 2 points left. Put both in one ability or split them.</p>
          <div className="chips">{ABILITIES.map((a) => {
            const v = boosts[a] ?? 0, full = c.abilities[a] + v >= 20;
            return <Chip key={a} on={v > 0} disabled={!v && (spent >= 2 || full)} onClick={() => setBoosts({ ...boosts, [a]: v && (v === 2 || spent >= 2 || full) ? 0 : v + 1 })}>{ABILITY_NAMES[a]} {c.abilities[a]}{v ? ` to ${c.abilities[a] + v}` : ""}</Chip>;
          })}</div>
        </div>
      )}
      {n.options.map((o) => (
        <div className="opt" key={o.key}><h3>{o.label}</h3><p className="sys">Choose {o.count}</p>
          <div className="chips">{o.options.map((x) => <Chip key={x.value} on={(options[o.key] ?? []).includes(x.value)} onClick={() => setOptions({ ...options, [o.key]: toggle(options[o.key] ?? [], x.value, o.count) })}>{x.label}</Chip>)}</div>
        </div>
      ))}
      {n.skills && <div className="opt"><h3>New skills</h3><p className="sys">Choose {n.skills.count}</p><div className="chips">{n.skills.pool.map((s) => <Chip key={s} on={skills.includes(s)} onClick={() => setSkills(toggle(skills, s, n.skills!.count))}>{titleCase(s)}</Chip>)}</div></div>}
      {n.expertise && <div className="opt"><h3>Expertise</h3><p className="sys">Choose {n.expertise.count}. Your proficiency bonus doubles for these.</p><div className="chips">{n.expertise.pool.map((s) => <Chip key={s} on={expertise.includes(s)} onClick={() => setExpertise(toggle(expertise, s, n.expertise!.count))}>{titleCase(s)}</Chip>)}</div></div>}
      {n.spells.map((g) => {
        const mine = spells[g.key] ?? [], others = Object.entries(spells).filter(([k]) => k !== g.key).flatMap(([, v]) => v);
        const list = spellChoices(c, g);
        return (
          <div className="opt" key={g.key}><h3>{g.label}</h3><p className="sys">Choose {g.count} ({mine.length} chosen)</p>
            {[...new Set(list.map((s) => s.level))].sort().map((lv) => (
              <div className="field" key={lv}>{!g.cantrip && <span>Level {lv}</span>}
                <div className="chips">{list.filter((s) => s.level === lv).map((s) => <Chip key={s.index} on={mine.includes(s.index)} title={s.desc} disabled={others.includes(s.index)} onClick={() => setSpells({ ...spells, [g.key]: toggle(mine, s.index, g.count) })}>{s.name}</Chip>)}</div>
              </div>
            ))}
          </div>
        );
      })}

      <div className="opt"><div className="row between">
        <span className="sys">{problem}</span>
        <span className="row">
          <button className="btn quiet" onClick={onCancel}>Not yet</button>
          <button className="btn" disabled={busy || !!problem} onClick={async () => { setBusy(true); if (!(await onDone(picks))) setBusy(false); }}>Reach level {n.level}</button>
        </span>
      </div></div>
    </div>
  );
}
