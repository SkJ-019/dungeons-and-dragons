"use client";
import { useMemo, useState } from "react";
import { bonusSkillCount, buildCharacter, type CharacterInput, CLASS_CHOICES, mod, ORIGIN_FEATS, pointCost, spellAllowances, STANDARD_ARRAY, formatCp } from "@/lib/engine/character";
import { ABILITIES, type Ability, ABILITY_NAMES, BACKGROUNDS, CLASSES, SKILLS, SPECIES, SPELLS, titleCase, TRAITS } from "@/lib/engine/srd";

const Chip = ({ on, children, ...p }: { on: boolean; children: React.ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button type="button" className="chip" aria-pressed={on} {...p}>{children}</button>
);
const toggle = (list: string[], v: string, max: number) => (list.includes(v) ? list.filter((x) => x !== v) : list.length < max ? [...list, v] : list);
const kitText = (b: { items: { name: string; qty: number }[]; cp: number }) => [...b.items.map((i) => (i.qty > 1 ? `${i.qty} ${i.name}` : i.name)), b.cp ? formatCp(b.cp) : ""].filter(Boolean).join(", ");
const emptyScores = () => Object.fromEntries(ABILITIES.map((a, i) => [a, STANDARD_ARRAY[i]])) as Record<Ability, number>;

export function Builder({ onCreate, campaignName }: { onCreate: (c: CharacterInput) => Promise<void>; campaignName: string }) {
  const [pronouns, setPronouns] = useState("");
  const [name, setName] = useState(""), [concept, setConcept] = useState("");
  const [species, setSpecies] = useState("human"), [lineage, setLineage] = useState<string | null>(null);
  const [cls, setCls] = useState("fighter"), [bg, setBg] = useState("soldier");
  const [method, setMethod] = useState<"array" | "points">("array");
  const [scores, setScores] = useState(emptyScores);
  const [plus2, setPlus2] = useState<Ability | "spread">("spread"), [plus1, setPlus1] = useState<Ability | null>(null);
  const [skills, setSkills] = useState<string[]>([]), [bonusSkills, setBonus] = useState<string[]>([]), [expertise, setExpertise] = useState<string[]>([]);
  const [classChoice, setChoice] = useState<string | null>(null), [originFeat, setFeat] = useState<string | null>(null);
  const [classKit, setClassKit] = useState(0), [bgKit, setBgKit] = useState(0);
  const [spells, setSpells] = useState<Record<string, string[]>>({});
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false);

  const S = SPECIES.find((x) => x.index === species)!, C = CLASSES.find((x) => x.index === cls)!, B = BACKGROUNDS.find((x) => x.index === bg)!;
  const pickSpecies = (v: string) => { setSpecies(v); setLineage(null); setBonus([]); setFeat(null); setSpells({}); };
  const pickClass = (v: string) => { setCls(v); setSkills([]); setExpertise([]); setChoice(null); setClassKit(0); setSpells({}); };
  const pickBg = (v: string) => { setBg(v); setPlus2("spread"); setPlus1(null); setSkills((s) => s.filter((x) => !BACKGROUNDS.find((b) => b.index === v)!.skills.includes(x))); setBonus([]); setExpertise([]); setBgKit(0); setFeat(null); setSpells({}); };

  const boosts = useMemo(() => {
    if (plus2 === "spread") return Object.fromEntries(B.abilities.map((a) => [a, 1]));
    const other = plus1 && plus1 !== plus2 ? plus1 : B.abilities.find((a) => a !== plus2)!;
    return { [plus2]: 2, [other]: 1 };
  }, [plus2, plus1, B]);
  const bonusList = species === "elf" ? ["insight", "perception", "survival"] : species === "human" ? Object.keys(SKILLS) : [];
  const trained = [...skills, ...B.skills, ...bonusSkills];
  const groups = spellAllowances({ class: cls, background: bg, classChoice: classChoice ?? undefined, originFeat: originFeat ?? undefined });
  const input: CharacterInput = { name, pronouns, concept, species, lineage, class: cls, background: bg, scores, boosts, skills, bonusSkills, expertise: cls === "rogue" ? expertise : [], classChoice, originFeat, classKit, bgKit, spells };
  const preview = (() => { try { return { built: buildCharacter(input), problem: "" }; } catch (e) { return { built: null, problem: name.trim() ? ((e as { issues?: unknown }).issues ? "Some choices are incomplete." : (e as Error).message) : "Give your character a name." }; } })();

  const setScore = (a: Ability, v: number) => setScores((s) => {
    if (method === "points") return { ...s, [a]: v };
    // Swap, so the standard array always stays complete.
    const other = ABILITIES.find((x) => s[x] === v)!;
    return { ...s, [other]: s[a], [a]: v };
  });
  const submit = async () => {
    setErr(""); setBusy(true);
    try { await onCreate(input); } catch (e) { setErr((e as Error).message); setBusy(false); }
  };

  return (
    <main className="builder">
      <header><h1>Who were you, and who are you now?</h1><p className="hint">Your character for {campaignName}</p></header>

      <section>
        <label className="field"><span>Name</span><input className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} /></label>
        <label className="field"><span>Pronouns</span><input className="input" value={pronouns} maxLength={30} placeholder="they/them" onChange={(e) => setPronouns(e.target.value)} /></label>
        <label className="field"><span>Their life before, and how they think</span><textarea className="input" value={concept} maxLength={1500} onChange={(e) => setConcept(e.target.value)} placeholder="A night-shift nurse who hoards sugar packets and can't leave a puzzle alone" /><small>The dungeon master reads this, so put in anything you&apos;d like to matter.</small></label>
      </section>

      <section>
        <h2>Species</h2>
        <div className="chips">{SPECIES.map((s) => <Chip key={s.index} on={species === s.index} onClick={() => pickSpecies(s.index)}>{s.name}</Chip>)}</div>
        <p className="hint">{S.size}, speed {S.speed} ft. {S.traits.map((t) => TRAITS.find((x) => x.index === t)?.name).filter(Boolean).join(", ")}</p>
        {S.lineages.length > 0 && <div className="chips" aria-label="Lineage">{S.lineages.map((l) => <Chip key={l.index} on={lineage === l.index} onClick={() => setLineage(l.index)}>{l.name.replace(/^.*: /, "")}</Chip>)}</div>}
        {species === "human" && <div className="field"><span>Extra origin feat</span><div className="chips">{ORIGIN_FEATS.filter((f) => f.index !== B.feat).map((f) => <Chip key={f.index} on={originFeat === f.index} title={f.desc} onClick={() => { setFeat(f.index); setBonus([]); setSpells({}); }}>{f.name}</Chip>)}</div></div>}
      </section>

      <section>
        <h2>Class</h2>
        <div className="chips">{CLASSES.map((c) => <Chip key={c.index} on={cls === c.index} onClick={() => pickClass(c.index)}>{c.name}</Chip>)}</div>
        <p className="hint">Hit die d{C.hitDie}. Saves: {C.saves.map((s) => ABILITY_NAMES[s]).join(", ")}. {C.proficiencies.join(", ")}</p>
        {CLASS_CHOICES[cls] && <div className="field"><span>{CLASS_CHOICES[cls].label}</span><div className="chips">{CLASS_CHOICES[cls].options.map((o) => <Chip key={o.value} on={classChoice === o.value} onClick={() => { setChoice(o.value); setSpells({}); }}>{o.label}</Chip>)}</div></div>}
      </section>

      <section>
        <h2>Background</h2>
        <div className="chips">{BACKGROUNDS.map((b) => <Chip key={b.index} on={bg === b.index} onClick={() => pickBg(b.index)}>{b.name}</Chip>)}</div>
        <p className="hint">Feat: {B.featName}. Skills: {B.skills.map(titleCase).join(", ")}. {B.tools.join(", ")}</p>
      </section>

      <section>
        <h2>Abilities</h2>
        <div className="chips">
          <Chip on={method === "array"} onClick={() => { setMethod("array"); setScores(emptyScores()); }}>Standard array</Chip>
          <Chip on={method === "points"} onClick={() => { setMethod("points"); setScores(Object.fromEntries(ABILITIES.map((a) => [a, 8])) as Record<Ability, number>); }}>Point buy</Chip>
        </div>
        {method === "points" && <p className="hint">{27 - pointCost(ABILITIES.map((a) => scores[a]))} of 27 points left</p>}
        <div className="scores">
          {ABILITIES.map((a) => {
            const total = scores[a] + ((boosts as Record<string, number>)[a] ?? 0), m = mod(total);
            return (
              <label key={a}><span>{ABILITY_NAMES[a]}</span>
                <select className="input" value={scores[a]} onChange={(e) => setScore(a, Number(e.target.value))}>{(method === "array" ? STANDARD_ARRAY : [8, 9, 10, 11, 12, 13, 14, 15]).map((v) => <option key={v}>{v}</option>)}</select>
                <output>{total} <small>({m >= 0 ? "+" : ""}{m})</small></output>
              </label>
            );
          })}
        </div>
        <div className="field"><span>{B.name} bonus</span>
          <div className="chips">
            <Chip on={plus2 === "spread"} onClick={() => setPlus2("spread")}>+1 to each of {B.abilities.map((a) => a.toUpperCase()).join(", ")}</Chip>
            {B.abilities.map((a) => <Chip key={a} on={plus2 === a} onClick={() => { setPlus2(a); setPlus1(null); }}>+2 {ABILITY_NAMES[a]}</Chip>)}
          </div>
          {plus2 !== "spread" && <div className="chips">{B.abilities.filter((a) => a !== plus2).map((a) => <Chip key={a} on={!!(boosts as Record<string, number>)[a]} onClick={() => setPlus1(a)}>+1 {ABILITY_NAMES[a]}</Chip>)}</div>}
        </div>
      </section>

      <section>
        <h2>Skills</h2>
        <p className="hint">Choose {C.skillChoose} from {C.name} ({skills.length} chosen)</p>
        <div className="chips">{C.skillOptions.map((s) => <Chip key={s} on={skills.includes(s)} disabled={B.skills.includes(s) || bonusSkills.includes(s)} onClick={() => { setSkills(toggle(skills, s, C.skillChoose)); setExpertise([]); }}>{titleCase(s)}</Chip>)}</div>
        {bonusList.length > 0 && <><p className="hint">Choose {bonusSkillCount(species, originFeat)} more from {S.name}</p><div className="chips">{bonusList.map((s) => <Chip key={s} on={bonusSkills.includes(s)} disabled={skills.includes(s) || B.skills.includes(s)} onClick={() => { const n = bonusSkillCount(species, originFeat); setBonus(n === 1 ? [s] : toggle(bonusSkills, s, n)); setExpertise([]); }}>{titleCase(s)}</Chip>)}</div></>}
        {cls === "rogue" && <><p className="hint">Expertise: choose 2 you&apos;re trained in</p><div className="chips">{trained.map((s) => <Chip key={s} on={expertise.includes(s)} onClick={() => setExpertise(toggle(expertise, s, 2))}>{titleCase(s)}</Chip>)}</div></>}
      </section>

      {groups.map((g) => {
        const picked = spells[g.key] ?? [];
        const others = Object.entries(spells).filter(([k]) => k !== g.key).flatMap(([, v]) => v);
        return (
          <section key={g.key}>
            <h2>{g.label}</h2>
            {([[0, g.cantrips, "cantrips"], [1, g.level1, "level 1 spells"]] as const).filter(([, n]) => n > 0).map(([lv, n, label]) => {
              const here = picked.filter((p) => SPELLS.find((s) => s.index === p)!.level === lv);
              return (
                <div className="field" key={lv}><span>Choose {n} {label} ({here.length} chosen)</span>
                  <div className="chips">{SPELLS.filter((s) => s.level === lv && s.classes.includes(g.list)).map((s) => (
                    <Chip key={s.index} on={picked.includes(s.index)} title={s.desc} disabled={others.includes(s.index)} onClick={() => setSpells({ ...spells, [g.key]: [...picked.filter((p) => !here.includes(p)), ...toggle(here, s.index, n)] })}>{s.name}</Chip>
                  ))}</div>
                </div>
              );
            })}
          </section>
        );
      })}

      <section>
        <h2>Starting equipment</h2>
        {([[C.bundles, classKit, setClassKit, C.name], [B.bundles, bgKit, setBgKit, B.name]] as const).map(([list, v, set, label]) => (
          <fieldset key={label} style={{ border: 0, padding: 0, margin: 0 }} className="stack"><legend>{label}</legend>
            {list.map((b, i) => <label key={i} className="row" style={{ flexWrap: "nowrap" }}><input type="radio" name={label} checked={v === i} onChange={() => set(i)} /><span>{kitText(b)}</span></label>)}
          </fieldset>
        ))}
      </section>

      <div className="savebar">
        {err && <p className="err" role="alert">{err}</p>}
        <div className="row between">
          <span className="hint">{preview.built ? `${preview.built.character.hp} HP, ${formatCp(preview.built.character.cp)}` : preview.problem}</span>
          <button className="btn" disabled={busy || !preview.built} onClick={submit}>Create character</button>
        </div>
      </div>
    </main>
  );
}
