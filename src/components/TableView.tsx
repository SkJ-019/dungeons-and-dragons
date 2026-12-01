"use client";
import Link from "next/link";
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { formatTime } from "@/lib/engine/character";
import { canLevel } from "@/lib/engine/levelup";
import type { Campaign, Character, FaceData, Item, JournalEntry, Message, Met, RollData, Scene, SceneMember } from "@/lib/engine/types";
import { Battle } from "./Battle";
import { DayArc, LANTERNS } from "./DayArc";
import { NpcFace, Portrait } from "./Face";
import { LevelUp } from "./LevelUp";
import { Sheet } from "./Sheet";

export interface TableData {
  me: string; campaign: Campaign; characters: Character[]; items: Item[]; scenes: Scene[]; members: SceneMember[]; messages: Message[];
  ooc: { id: number; user_id: string; body: string }[]; journal: (JournalEntry & { id: string })[]; summaries: { id: number; scene_id: string; day: number; body: string; created_at: string }[];
  met: Met[]; names: Record<string, string>; lastSeen: string | null;
}
export type Do = (a: Record<string, unknown>) => Promise<boolean>;
const TAB_NAMES = ["Sheet", "Friend", "Journal", "Chat"] as const;

export function TableView({ d, act, portrait, busy, error, now }: { d: TableData; act: Do; portrait: (f: File) => Promise<void>; busy: boolean; error: string; now: number }) {
  const [leveling, setLeveling] = useState(false);
  const [tab, setTab] = useState<(typeof TAB_NAMES)[number]>("Sheet"), [open, setOpen] = useState(false);
  const current = d.characters.filter((c) => !c.retired);
  const me = current.find((c) => c.owner_id === d.me)!, friend = current.find((c) => c.owner_id !== d.me);
  const color = (c?: Character) => LANTERNS[Math.max(0, current.findIndex((x) => x.id === c?.id)) % 2];
  const ready = canLevel(me);
  const stint = d.members.find((m) => m.character_id === me.id && !m.left_at);
  const scene = stint && d.scenes.find((s) => s.id === stint.scene_id);
  const waiting = me.day_done && me.day_done_at ? Date.parse(me.day_done_at) + d.campaign.catch_up_days * 86_400_000 : null;
  const locked = !!d.campaign.turn_lock && now - Date.parse(d.campaign.turn_locked_at ?? "") < 240_000;

  return (
    <div className="table">
      <header className="sky">
        <div className="name"><h1><Link href="/">{d.campaign.name}</Link></h1><p>Day {d.campaign.day}</p></div>
        <DayArc day={d.campaign.day} people={current.filter((c) => !c.dead).map((c) => ({ id: c.id, name: c.name, minute: c.minute, done: c.day_done }))} />
        <div className="end">
          {me.day_done ? (
            <>
              <span>{friend ? `Waiting for ${friend.name}` : "Day finished"}</span>
              {waiting && friend && <button className="btn quiet small" disabled={busy || now < waiting} title={now < waiting ? `Available ${new Date(waiting).toLocaleString()}` : undefined} onClick={() => act({ type: "catch_up", campaign: d.campaign.id })}>Move on</button>}
            </>
          ) : !me.dead && <button className="btn quiet small" disabled={busy || locked} onClick={() => { if (confirm("End your day here? You can still talk this evening, but nothing new starts until the next day.")) act({ type: "end_day", campaign: d.campaign.id }); }}>End my day</button>}
        </div>
      </header>

      <main className="page on-paper">
        {leveling && ready ? (
          <><div className="scenehead"><div><h2>Level up</h2><p>{me.xp} XP</p></div></div><div className="log">{error && <p className="err" role="alert">{error}</p>}<LevelUp c={me} onCancel={() => setLeveling(false)} onDone={async (picks) => { const ok = await act({ type: "level_up", campaign: d.campaign.id, picks }); if (ok) setLeveling(false); return ok; }} /></div><div /></>
        ) : scene ? <SceneView key={scene.id} {...{ d, act, busy, error, now, scene, me, stint: stint!, locked }} /> : <NoScene {...{ d, act, busy, error, me, friend }} />}
      </main>

      {open && <button className="scrim" aria-label="Close panel" onClick={() => setOpen(false)} />}
      <aside className={`side ${open ? "" : "closed"}`}>
        <div className="tabs" role="tablist">
          {TAB_NAMES.map((t) => <button key={t} role="tab" className={t === "Friend" ? "friend" : undefined} aria-selected={tab === t} aria-expanded={open} onClick={() => { setOpen(tab !== t || !open); setTab(t); }}>{t === "Friend" ? friend?.name ?? "Friend" : t}</button>)}
        </div>
        <div className="panel" role="tabpanel">
          {tab === "Sheet" && <>
            {ready && <button className="btn" disabled={busy || locked} onClick={() => { setLeveling(true); setOpen(false); }}>Level up to {me.level + 1}</button>}
            <Portrait c={me} color={color(me)} size="full" />
            <Sheet c={me} items={d.items} mine onEquip={(i, on) => act({ type: "equip", item: i.id, equipped: on })} />
            <label className="link upload">{me.portrait ? "Change portrait" : "Add a portrait"}<input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) portrait(f); e.target.value = ""; }} /></label>
          </>}
          {tab === "Friend" && (friend ? <><Portrait c={friend} color={color(friend)} size="full" /><Sheet c={friend} items={d.items} mine={false} /></> : <div className="stack"><p>Your friend hasn&apos;t made a character yet. Give them this campaign code:</p><h2>{d.campaign.join_code}</h2></div>)}
          {tab === "Journal" && <Journal d={d} />}
          {tab === "Chat" && <Chat d={d} act={act} />}
        </div>
      </aside>
    </div>
  );
}

function SceneView({ d, act, busy, error, now, scene, me, stint, locked }: { d: TableData; act: Do; busy: boolean; error: string; now: number; scene: Scene; me: Character; stint: SceneMember; locked: boolean }) {
  const [draft, setDraft] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const msgs = d.messages.filter((m) => m.scene_id === scene.id);
  const present = d.members.filter((m) => m.scene_id === scene.id && !m.left_at);
  const others = present.filter((m) => m.character_id !== me.id);
  const name = (id: string | null) => d.characters.find((c) => c.id === id)?.name ?? "Someone";
  const color = (id: string | null) => LANTERNS[Math.max(0, d.characters.filter((c) => !c.retired).findIndex((c) => c.id === id)) % 2];
  const running = (locked && d.campaign.turn_scene === scene.id) || (busy && stint.ready);
  const allReady = present.every((m) => m.ready);
  const begun = msgs.some((m) => m.kind === "dm");
  const quiet = now - Date.parse(scene.last_dm_at ?? scene.created_at) > 600_000;
  const lastId = msgs.at(-1)?.id;
  const fighting = !!scene.combat;
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [lastId, running, fighting]);

  const say = async () => { const body = draft.trim(); if (body && await act({ type: "say", scene: scene.id, body })) setDraft(""); };
  const key = (e: KeyboardEvent) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); say(); } };

  return (
    <div className={fighting ? "scene fight" : "scene"}>
      <div className="scenehead">
        <div><h2>{scene.title}</h2><p>{[scene.location, formatTime(scene.minute), others.length ? `with ${others.map((m) => name(m.character_id)).join(", ")}` : "on your own"].filter(Boolean).join(", ")}</p></div>
        <button className="btn quiet small" disabled={busy || locked || (me.hp <= 0 && !me.dead) || (!!scene.combat && !me.dead)} onClick={() => act({ type: "leave_scene", scene: scene.id })}>Leave scene</button>
      </div>
      <div className="log" ref={log} role="log" aria-live="polite">
        {msgs.map((m) => <Entry key={m.id} m={m} c={d.characters.find((c) => c.id === m.character_id)} color={color(m.character_id)} />)}
        {scene.status === "gathering" && <p className="sys">{others.length ? `${others.map((m) => name(m.character_id)).join(", ")} is here. Begin when you're both ready.` : "Waiting for your friend to join. You can also begin now and let them arrive later."}</p>}
        {running && <p className="thinking">{fighting && !stint.ready ? "Rolling" : "The dungeon master is thinking"}</p>}
        {!running && scene.error && <p className="err">{scene.error}</p>}
      </div>
      {fighting && error && <p className="err fighterr" role="alert">{error}</p>}
      {fighting ? (stint.ready && !running ? <div className="moves"><div className="row between"><span>The DM didn&apos;t answer.</span><button className="btn" disabled={busy || locked} onClick={() => act({ type: "run", scene: scene.id })}>Try again</button></div></div> : <Battle key={`${scene.combat!.round}:${scene.combat!.idx}`} {...{ d, scene, me, act, busy, locked, now }} />) : <div className="compose">
        {error && <p className="err" role="alert">{error}</p>}
        {scene.status === "gathering" ? <div><button className="btn" disabled={busy} onClick={() => act({ type: "begin_scene", scene: scene.id })}>Begin scene</button></div>
          : !begun ? <div className="row">{!running && <button className="btn" disabled={busy || locked} onClick={() => act({ type: "run", scene: scene.id })}>Ask the DM to open the scene</button>}</div>
          : stint.ready ? (
            <div className="row between">
              <span>{running ? "" : allReady ? "Everyone has acted." : `Waiting for ${others.filter((m) => !m.ready).map((m) => name(m.character_id)).join(", ")}.`}</span>
              {!running && (allReady || quiet) && <button className="btn" disabled={busy || locked} onClick={() => act({ type: "run", scene: scene.id })}>{allReady ? "Run the turn" : "Carry on without them"}</button>}
            </div>
          ) : (
            <>
              <textarea className="input" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={key} maxLength={4000} placeholder={`What does ${me.name} do or say?`} aria-label="Your action" disabled={running || me.dead} />
              <div className="row between">
                <span className={`sys ${me.day_done ? "evening" : "kbd"}`}>{me.day_done ? "Your day is over, so this is quiet evening time." : "Ctrl + Enter to send"}</span>
                <span className="row">
                  {others.length > 0 && <button className="btn quiet" disabled={busy || running || me.dead} onClick={() => act({ type: "pass", scene: scene.id })}>Hold back</button>}
                  <button className="btn" disabled={busy || running || me.dead || !draft.trim()} onClick={say}>Act</button>
                </span>
              </div>
            </>
          )}
      </div>}
    </div>
  );
}

/** Narration uses plain paragraphs with *emphasis*; nothing is inserted as HTML. */
function Prose({ text }: { text: string }) {
  return <>{text.split(/\n{2,}/).map((p, i) => <p key={i}>{p.split(/(\*[^*\n]+\*)/).map((s, j) => (/^\*[^*]+\*$/.test(s) ? <em key={j}>{s.slice(1, -1)}</em> : s))}</p>)}</>;
}

function Entry({ m, c, color }: { m: Message; c?: Character; color: string }) {
  const who = c?.name ?? "Someone";
  if (m.kind === "dm") return <div className="dm"><Prose text={m.body} /></div>;
  if (m.kind === "player") return <div className="say" style={{ "--lantern": color } as React.CSSProperties}><Portrait c={c} color={color} /><div><b>{who}</b>{m.body}</div></div>;
  if (m.kind === "pass") return <p className="sys">{who} holds back.</p>;
  if (m.kind === "system" && "npc" in m.data) { const f = m.data as FaceData; return <figure className="meet"><NpcFace id={f.npc} name={f.name} size="full" /><figcaption>{f.name}</figcaption></figure>; }
  if (m.kind === "system") return <p className="sys">{m.body}</p>;
  const r = m.data as RollData;
  const math = [r.rolls.length > 1 ? `rolled ${r.rolls.join(", ")}${r.adv && r.adv !== "none" ? ` with ${r.adv}` : ""}` : r.rolls.length ? `rolled ${r.rolls[0]}` : "", ...r.parts.filter((p) => p.label !== r.parts[0]?.label || r.vs).map((p) => `${p.label} ${p.value >= 0 ? "+" : ""}${p.value}`)].filter(Boolean).join(", ");
  return (
    <div className={`roll ${r.good === true ? "good" : r.good === false ? "bad" : ""}`}>
      <div className="die">{r.total}</div>
      <div><strong>{r.who}, {r.label}</strong><span>{[math, r.note].filter(Boolean).join(". ")}</span></div>
      <div className="out">{r.outcome}{r.vs && <span>{r.vs.label} {r.vs.value}</span>}</div>
    </div>
  );
}

function NoScene({ d, act, busy, error, me, friend }: { d: TableData; act: Do; busy: boolean; error: string; me: Character; friend?: Character }) {
  const [title, setTitle] = useState("");
  const first = !d.journal.length && !d.messages.length;
  const joinable = d.scenes.filter((s) => s.open_to_join && s.status !== "closed" && s.day === d.campaign.day);
  const since = d.lastSeen ? Date.parse(d.lastSeen) : 0;
  const recap = d.summaries.filter((s) => Date.parse(s.created_at) > since);
  const start = (together: boolean) => (e?: FormEvent) => { e?.preventDefault(); act({ type: "start_scene", campaign: d.campaign.id, title: title.trim() || (first ? "Arrival" : "A new moment"), together }); };
  return (
    <>
      <div className="scenehead"><div><h2>Between scenes</h2><p>{me.day_done ? "Your day is finished" : `${formatTime(me.minute)}, day ${d.campaign.day}`}</p></div></div>
      <div className="log">
        <div className="empty">
          {error && <p className="err" role="alert">{error}</p>}
          {recap.length > 0 && <div className="recap"><h3>Since you were last here</h3>{recap.map((s) => <p key={s.id}>{s.body}</p>)}</div>}
          {me.dead ? <><h2>{me.name}&apos;s story has ended.</h2><p>Their deeds stay part of this world. You can enter it again as someone new.</p><div><button className="btn" disabled={busy} onClick={() => { if (confirm(`Say goodbye to ${me.name} and make a new character?`)) act({ type: "retire", campaign: d.campaign.id }); }}>Make a new character</button></div></> : me.day_done ? (
            <><h2>The day is done.</h2><p>{friend ? `Day ${d.campaign.day + 1} opens when ${friend.name} finishes day ${d.campaign.day}. You have up to ${d.campaign.catch_up_days} days to wait before you can move on.` : "The next day opens on its own."}</p></>
          ) : (
            <>
              <h2>{first ? "It starts with a light you don't recognise." : "Where next?"}</h2>
              {joinable.map((s) => <div className="opt" key={s.id}><p><strong>{s.title}</strong>{s.location ? `, ${s.location}` : ""}, {formatTime(s.minute)}{s.status === "gathering" ? ". Not started yet." : ""}</p><div><button className="btn" disabled={busy} onClick={() => act({ type: "join_scene", scene: s.id })}>Join this scene</button></div></div>)}
              <form className="opt" onSubmit={start(true)}>
                <label className="field"><span>What are you doing?</span><input className="input" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder={first ? "Arrival" : "Looking for work at the docks"} /></label>
                <div className="row"><button className="btn" disabled={busy}>Play together</button><button type="button" className="btn quiet" disabled={busy} onClick={() => start(false)()}>Play alone</button></div>
                <p className="sys">Scenes you play alone are private. {friend ? `${friend.name} won't see them.` : ""}</p>
              </form>
              {!first && (
                <div className="opt"><p>Or skip the rest of your day and spend it on something simple.</p>
                  <div className="row">{[["rest", "Rest"], ["work", "Work"], ["train", "Train"], ["craft", "Craft"]].map(([v, l]) => <button key={v} className="btn quiet small" disabled={busy} onClick={() => { if (confirm(`Skip the rest of day ${d.campaign.day}?`)) act({ type: "downtime", campaign: d.campaign.id, activity: v }); }}>{l}</button>)}</div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
      <div />
    </>
  );
}

function Journal({ d }: { d: TableData }) {
  const kinds = [["quest", "Quests"], ["person", "People"], ["place", "Places"], ["note", "Notes"]] as const;
  if (!d.journal.length && !d.met.length) return <p>Your journal fills in as your character learns things.</p>;
  return <>{d.met.length > 0 && <div><h3>Faces</h3><div className="faces">{d.met.map((f) => <figure key={f.character_id + f.npc_id}><a href={`/api/image/npc/${f.npc_id}`} target="_blank" rel="noreferrer"><NpcFace id={f.npc_id} name={f.shown_as} size="token" /></a><figcaption>{f.shown_as}</figcaption></figure>)}</div></div>}{kinds.map(([k, label]) => { const list = d.journal.filter((j) => j.kind === k); return list.length ? <div key={k}><h3>{label}</h3>{list.map((j) => <details key={j.id}><summary>{j.name}</summary><p>{j.body}</p></details>)}</div> : null; })}
    {d.summaries.length > 0 && <div><h3>The story so far</h3>{d.summaries.map((s) => <details key={s.id}><summary>Day {s.day}</summary><p>{s.body}</p></details>)}</div>}</>;
}

function Chat({ d, act }: { d: TableData; act: Do }) {
  const [t, setT] = useState("");
  const send = async (e: FormEvent) => { e.preventDefault(); const body = t.trim(); if (body && await act({ type: "ooc", campaign: d.campaign.id, body })) setT(""); };
  return (
    <div className="chat">
      <p>Talk out of character. The dungeon master doesn&apos;t read this.</p>
      {d.ooc.map((m) => <p key={m.id}><b>{d.names[m.user_id] ?? "?"}</b>{m.body}</p>)}
      <form className="row" style={{ flexWrap: "nowrap" }} onSubmit={send}><input className="input" value={t} maxLength={1000} onChange={(e) => setT(e.target.value)} aria-label="Message" /><button className="btn" disabled={!t.trim()}>Send</button></form>
    </div>
  );
}
