"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { act, supabase } from "@/lib/client/supabase";
import { emailFor } from "@/lib/names";
import { type Pace, PACES } from "@/lib/engine/pacing";

function PacePick({ value }: { value: Pace }) {
  return (
    <fieldset className="stack pace"><legend>How eventful should it be?</legend>
      {PACES.map((p) => <label key={p.value} className="row"><input type="radio" name="pace" value={p.value} defaultChecked={p.value === value} /><span><strong>{p.label}.</strong> {p.hint}</span></label>)}
    </fieldset>
  );
}

type Camp = { id: string; name: string; day: number; premise: string; pace: Pace; created_by: string };

export function Home() {
  const [user, setUser] = useState<string | null | undefined>();
  useEffect(() => {
    const sb = supabase();
    sb.auth.getUser().then(({ data }) => setUser(data.user?.id ?? null));
    const { data } = sb.auth.onAuthStateChange((_e, s) => setUser(s?.user.id ?? null));
    return () => data.subscription.unsubscribe();
  }, []);
  return (
    <main className="entry">
      <header>
        <h1>Lanternfall</h1>
        <p className="lead">Two people from our world wake up in another one. Play your characters together or apart, and the dungeon master keeps the world turning.</p>
      </header>
      {user === undefined ? <p>Checking who you are…</p> : user ? <Campaigns me={user} /> : <Auth />}
      <footer className="hint"><small>This work includes material from the System Reference Document 5.2.1 by Wizards of the Coast LLC, available at <a href="https://www.dndbeyond.com/srd">dndbeyond.com/srd</a> and licensed under the <a href="https://creativecommons.org/licenses/by/4.0/legalcode">Creative Commons Attribution 4.0 International License</a>.</small></footer>
    </main>
  );
}

function Auth() {
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const signIn = async (name: string, password: string) => {
    const { error } = await supabase().auth.signInWithPassword({ email: emailFor(name), password });
    if (error) throw new Error(/invalid/i.test(error.message) ? "That name and password don't match." : error.message);
  };
  const submit = (fresh: boolean) => async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setErr(""); setBusy(true);
    const f = new FormData(e.currentTarget);
    const name = String(f.get("username")).trim().toLowerCase(), password = String(f.get("password"));
    try {
      if (fresh) {
        const r = await fetch("/api/signup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: name, password, invite: f.get("invite") }) });
        if (!r.ok) throw new Error((await r.json()).error);
      }
      await signIn(name, password);
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <>
      {err && <p className="err" role="alert">{err}</p>}
      <div className="split">
        <form className="stack" onSubmit={submit(false)}>
          <h2>Sign in</h2>
          <label className="field"><span>Name</span><input className="input" name="username" autoComplete="username" required /></label>
          <label className="field"><span>Password</span><input className="input" name="password" type="password" autoComplete="current-password" required /></label>
          <button className="btn" disabled={busy}>Sign in</button>
        </form>
        <form className="stack" onSubmit={submit(true)}>
          <h2>Create an account</h2>
          <label className="field"><span>Invite code</span><input className="input" name="invite" required /></label>
          <label className="field"><span>Name</span><input className="input" name="username" autoComplete="username" required pattern="[A-Za-z0-9_]{3,20}" /><small>3 to 20 letters, numbers or underscores</small></label>
          <label className="field"><span>Password</span><input className="input" name="password" type="password" minLength={8} autoComplete="new-password" required /><small>At least 8 characters. It can&apos;t be reset by email, so keep it somewhere safe.</small></label>
          <button className="btn quiet" disabled={busy}>Create account</button>
        </form>
      </div>
    </>
  );
}

function Campaigns({ me }: { me: string }) {
  const router = useRouter();
  const [camps, setCamps] = useState<Camp[]>(), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const { data, error } = await supabase().from("campaigns").select("id,name,day,premise,pace,created_by").order("created_at");
    if (error) setErr(`Couldn't load your campaigns: ${error.message}`); else setCamps(data);
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load(); }, [load]);
  const go = (type: "create_campaign" | "join_campaign") => async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setErr(""); setBusy(true);
    try {
      const r = await act<{ id: string }>({ type, ...Object.fromEntries(new FormData(e.currentTarget)) });
      router.push(`/c/${r.id}`);
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <>
      {err && <p className="err" role="alert">{err}</p>}
      {camps && camps.length > 0 && (
        <nav className="camps" aria-label="Your campaigns">
          {camps.map((c) => <div key={c.id}><Link href={`/c/${c.id}`}><strong>{c.name}</strong><span>Day {c.day}</span></Link>{c.created_by === me && <Manage key={c.name + c.premise + c.pace} c={c} onDone={load} />}</div>)}
        </nav>
      )}
      <div className="split">
        <form className="stack" onSubmit={go("create_campaign")}>
          <h2>Start a campaign</h2>
          <label className="field"><span>Name</span><input className="input" name="name" required maxLength={60} /></label>
          <label className="field"><span>What do you want from it?</span><textarea className="input" name="premise" maxLength={1500} placeholder="How you arrive, the mood you like, anything to leave out" /></label>
          <PacePick value="adventurous" />
          <button className="btn" disabled={busy}>Start campaign</button>
        </form>
        <form className="stack" onSubmit={go("join_campaign")}>
          <h2>Join your friend</h2>
          <label className="field"><span>Campaign code</span><input className="input" name="code" required /></label>
          <button className="btn quiet" disabled={busy}>Join campaign</button>
        </form>
      </div>
      <p><button className="link" onClick={() => supabase().auth.signOut()}>Sign out</button></p>
    </>
  );
}

function Manage({ c, onDone }: { c: Camp; onDone: () => Promise<void> }) {
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const go = (type: "edit_campaign" | "delete_campaign") => async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setErr(""); setBusy(true);
    try { await act({ type, campaign: c.id, ...Object.fromEntries(new FormData(e.currentTarget)) }); await onDone(); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <details className="manage"><summary>Edit or delete</summary>
      {err && <p className="err" role="alert">{err}</p>}
      <div className="split">
        <form className="stack" onSubmit={go("edit_campaign")}>
          <label className="field"><span>Name</span><input className="input" name="name" defaultValue={c.name} required maxLength={60} /></label>
          <label className="field"><span>What do you want from it?</span><textarea className="input" name="premise" defaultValue={c.premise} maxLength={1500} /></label>
          <PacePick value={c.pace ?? "balanced"} />
          <button className="btn" disabled={busy}>Save changes</button>
        </form>
        <form className="stack" onSubmit={go("delete_campaign")}>
          <p>Deleting removes the whole story and both characters, for both players. It can&apos;t be undone.</p>
          <label className="field"><span>Type {c.name} to confirm</span><input className="input" name="confirm" required autoComplete="off" /></label>
          <button className="btn quiet" disabled={busy}>Delete campaign</button>
        </form>
      </div>
    </details>
  );
}
