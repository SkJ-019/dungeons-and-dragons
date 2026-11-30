-- Phase 2, part 1: art library, portraits, replacing dead characters.
-- Only adds things. Safe to run while the current site is live, and safe to run twice.

-- The shared library. DM-only: players have no access, so nothing here can spoil them.
create table if not exists public.art (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  kind text not null check (kind in ('monster','npc')),
  mode text not null check (mode in ('specific','pool')),
  name text not null,
  hook text not null default '',          -- one line the DM uses to decide when to bring them in
  look text not null default '',          -- what anyone would see
  lore text not null default '',          -- secret
  tags jsonb not null default '[]',
  srd text, cr numeric, ac int, max_hp int,
  actions jsonb not null default '[]',
  loot text not null default '',
  created_at timestamptz not null default now()
);
alter table public.art enable row level security;
revoke all on public.art from anon, authenticated;
grant all on public.art to service_role;

alter table public.npcs add column if not exists art_id uuid references public.art on delete set null;
create index if not exists npcs_art_id_idx on public.npcs (art_id);

-- Which faces each character has met. This is what lets a player see an image.
create table if not exists public.met (
  character_id uuid not null references public.characters on delete cascade,
  npc_id uuid not null references public.npcs on delete cascade,
  campaign_id uuid not null references public.campaigns on delete cascade,
  user_id uuid not null references public.profiles,
  shown_as text not null,
  day int not null,
  created_at timestamptz not null default now(),
  primary key (character_id, npc_id)
);
create index if not exists met_npc_id_idx on public.met (npc_id);
create index if not exists met_campaign_id_idx on public.met (campaign_id);
create index if not exists met_user_id_idx on public.met (user_id);
alter table public.met enable row level security;
revoke all on public.met from anon, authenticated;
grant all on public.met to service_role;
grant select on public.met to authenticated;
drop policy if exists read on public.met;
create policy read on public.met for select to authenticated using (user_id = (select auth.uid()));

-- Portraits, and a new character after a death.
alter table public.characters add column if not exists portrait text;
alter table public.characters add column if not exists retired boolean not null default false;
alter table public.characters drop constraint if exists characters_campaign_id_owner_id_key;
create unique index if not exists characters_one_current on public.characters (campaign_id, owner_id) where not retired;

-- Private image storage. No policies: only the server can read or write it.
insert into storage.buckets (id, name, public) values ('art', 'art', false) on conflict (id) do nothing;

create or replace function public.commit_turn(p jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  cid uuid := (p->>'campaign_id')::uuid;
  sid uuid := (p->>'scene_id')::uuid;
begin
  perform 1 from public.campaigns where id = cid and turn_lock = (p->>'lock')::uuid for update;
  if not found then raise exception 'turn lock lost'; end if;

  update public.characters c set
    hp = x.hp, temp_hp = x.temp_hp, xp = x.xp, cp = x.cp, slots = x.slots, uses = x.uses,
    conditions = x.conditions, death_saves = x.death_saves, hit_dice_left = x.hit_dice_left,
    inspiration = x.inspiration, concentration = x.concentration, dead = x.dead, minute = x.minute
  from jsonb_populate_recordset(null::public.characters, coalesce(p->'characters','[]')) x
  where c.id = x.id and c.campaign_id = cid;

  delete from public.items where campaign_id = cid
    and id in (select v::uuid from jsonb_array_elements_text(coalesce(p->'items_deleted','[]')) v);
  insert into public.items (id, campaign_id, character_id, srd, name, description, qty, weight, value_cp, equipped)
  select x.id, cid, x.character_id, x.srd, x.name, coalesce(x.description,''), x.qty, coalesce(x.weight,0), coalesce(x.value_cp,0), coalesce(x.equipped,false)
  from jsonb_populate_recordset(null::public.items, coalesce(p->'items','[]')) x
  on conflict (id) do update set qty = excluded.qty, equipped = excluded.equipped, name = excluded.name, description = excluded.description;

  insert into public.npcs (id, campaign_id, name, description, secret, attitude, location, srd, ac, hp, max_hp, conditions, dead, art_id)
  select x.id, cid, x.name, x.description, x.secret, x.attitude, x.location, x.srd, x.ac, x.hp, x.max_hp, x.conditions, x.dead, x.art_id
  from jsonb_populate_recordset(null::public.npcs, coalesce(p->'npcs','[]')) x
  on conflict (id) do update set description = excluded.description, secret = excluded.secret, attitude = excluded.attitude,
    location = excluded.location, ac = excluded.ac, hp = excluded.hp, max_hp = excluded.max_hp,
    conditions = excluded.conditions, dead = excluded.dead, art_id = coalesce(excluded.art_id, public.npcs.art_id), updated_at = now();

  insert into public.met (character_id, npc_id, campaign_id, user_id, shown_as, day)
  select x.character_id, x.npc_id, cid, x.user_id, x.shown_as, x.day
  from jsonb_populate_recordset(null::public.met, coalesce(p->'met','[]')) x
  on conflict (character_id, npc_id) do update set shown_as = excluded.shown_as;

  insert into public.facts (campaign_id, scene_id, kind, name, body, witnesses, day, minute)
  select cid, sid, x.kind, x.name, x.body, coalesce(x.witnesses,''), x.day, x.minute
  from jsonb_populate_recordset(null::public.facts, coalesce(p->'facts','[]')) x;

  insert into public.journal (campaign_id, character_id, user_id, kind, name, body, day)
  select cid, x.character_id, x.user_id, x.kind, x.name, x.body, x.day
  from jsonb_populate_recordset(null::public.journal, coalesce(p->'journal','[]')) x
  on conflict (character_id, kind, name) do update set body = excluded.body, day = excluded.day, updated_at = now();

  insert into public.messages (scene_id, campaign_id, kind, character_id, body, data)
  select sid, cid, x.value->>'kind', (x.value->>'character_id')::uuid, coalesce(x.value->>'body',''), coalesce(x.value->'data','{}')
  from jsonb_array_elements(coalesce(p->'messages','[]')) with ordinality x(value, n) order by x.n;

  update public.scenes set title = p->'scene'->>'title', location = p->'scene'->>'location',
    minute = (p->'scene'->>'minute')::int, last_dm_at = now(), error = null where id = sid;

  update public.scene_members m set ready = exists (
    select 1 from public.messages g where g.scene_id = sid and g.character_id = m.character_id
      and g.kind in ('player','pass') and g.id > coalesce((p->>'last_id')::bigint, 0))
  where m.scene_id = sid and m.left_at is null;

  update public.campaigns set turn_lock = null, turn_locked_at = null, turn_scene = null where id = cid;
end $$;
revoke all on function public.commit_turn(jsonb) from public, anon, authenticated;
grant execute on function public.commit_turn(jsonb) to service_role;

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'met') then
    alter publication supabase_realtime add table public.met;
  end if;
end $$;
