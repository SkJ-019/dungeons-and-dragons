-- Core tables, access rules and turn functions.
create schema if not exists private;

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9_]{3,20}$'),
  created_at timestamptz not null default now()
);

create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  join_code text not null unique,
  premise text not null default '',
  day int not null default 1,
  catch_up_days int not null default 3,
  created_by uuid not null references public.profiles,
  turn_lock uuid,
  turn_locked_at timestamptz,
  turn_scene uuid,
  created_at timestamptz not null default now()
);
create index on public.campaigns (created_by);

create table public.campaign_members (
  campaign_id uuid not null references public.campaigns on delete cascade,
  user_id uuid not null references public.profiles on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (campaign_id, user_id)
);
create index on public.campaign_members (user_id);

create table public.characters (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns on delete cascade,
  owner_id uuid not null references public.profiles,
  name text not null,
  species text not null, lineage text,
  class text not null, background text not null,
  concept text not null default '',
  level int not null default 1, xp int not null default 0,
  abilities jsonb not null,
  saves jsonb not null default '[]',
  skills jsonb not null default '{}',
  proficiencies jsonb not null default '[]',
  features jsonb not null default '[]',
  choices jsonb not null default '{}',
  spells jsonb not null default '[]',
  slots jsonb not null default '{}',
  uses jsonb not null default '{}',
  conditions jsonb not null default '[]',
  death_saves jsonb not null default '{"s":0,"f":0}',
  hp int not null, max_hp int not null, temp_hp int not null default 0,
  hit_die int not null, hit_dice_left int not null default 1,
  speed int not null default 30, size text not null default 'Medium',
  cp int not null default 0 check (cp >= 0),
  inspiration boolean not null default false,
  concentration text,
  dead boolean not null default false,
  minute int not null default 480 check (minute between 0 and 1439),
  day_done boolean not null default false,
  day_done_at timestamptz,
  downtime text,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (campaign_id, owner_id)
);
create index on public.characters (owner_id);

create table public.items (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns on delete cascade,
  character_id uuid not null references public.characters on delete cascade,
  srd text, name text not null, description text not null default '',
  qty int not null default 1 check (qty > 0),
  weight numeric not null default 0, value_cp int not null default 0,
  equipped boolean not null default false,
  created_at timestamptz not null default now()
);
create index on public.items (character_id);
create index on public.items (campaign_id);

create table public.scenes (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns on delete cascade,
  title text not null, location text not null default '',
  day int not null, minute int not null check (minute between 0 and 1439),
  status text not null default 'active' check (status in ('gathering','active','closed')),
  open_to_join boolean not null default false,
  created_by uuid not null references public.profiles,
  last_dm_at timestamptz, error text,
  created_at timestamptz not null default now()
);
create index on public.scenes (campaign_id, status);
create index on public.scenes (created_by);

-- One row per stint: leaving and returning makes a second row, so a player
-- never sees what was said while they were away.
create table public.scene_members (
  id uuid primary key default gen_random_uuid(),
  scene_id uuid not null references public.scenes on delete cascade,
  campaign_id uuid not null references public.campaigns on delete cascade,
  character_id uuid not null references public.characters on delete cascade,
  user_id uuid not null references public.profiles,
  ready boolean not null default false,
  joined_at timestamptz not null default now(),
  left_at timestamptz
);
create unique index scene_members_one_active on public.scene_members (character_id) where left_at is null;
create index on public.scene_members (scene_id);
create index on public.scene_members (user_id);
create index on public.scene_members (campaign_id);

create table public.messages (
  id bigint generated always as identity primary key,
  scene_id uuid not null references public.scenes on delete cascade,
  campaign_id uuid not null references public.campaigns on delete cascade,
  kind text not null check (kind in ('player','pass','dm','roll','system')),
  character_id uuid references public.characters on delete set null,
  body text not null default '',
  data jsonb not null default '{}',
  summarized boolean not null default false,
  created_at timestamptz not null default clock_timestamp()
);
create index on public.messages (scene_id, id);
create index on public.messages (campaign_id);
create index on public.messages (character_id);

create table public.ooc_messages (
  id bigint generated always as identity primary key,
  campaign_id uuid not null references public.campaigns on delete cascade,
  user_id uuid not null references public.profiles,
  body text not null,
  created_at timestamptz not null default now()
);
create index on public.ooc_messages (campaign_id, id);
create index on public.ooc_messages (user_id);

create table public.summaries (
  id bigint generated always as identity primary key,
  scene_id uuid not null references public.scenes on delete cascade,
  campaign_id uuid not null references public.campaigns on delete cascade,
  user_ids uuid[] not null,
  day int not null, body text not null,
  created_at timestamptz not null default now()
);
create index on public.summaries (scene_id);
create index on public.summaries (campaign_id);

create table public.journal (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns on delete cascade,
  character_id uuid not null references public.characters on delete cascade,
  user_id uuid not null references public.profiles,
  kind text not null check (kind in ('person','place','quest','note')),
  name text not null, body text not null,
  day int not null, updated_at timestamptz not null default now(),
  unique (character_id, kind, name)
);
create index on public.journal (campaign_id);
create index on public.journal (user_id);

-- DM-only tables: no player grants, no policies.
create table public.npcs (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns on delete cascade,
  name text not null, description text not null default '', secret text not null default '',
  attitude text not null default '', location text not null default '',
  srd text, ac int not null default 10, hp int not null default 4, max_hp int not null default 4,
  conditions jsonb not null default '[]', dead boolean not null default false,
  updated_at timestamptz not null default now(),
  unique (campaign_id, name)
);
create table public.facts (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns on delete cascade,
  scene_id uuid references public.scenes on delete set null,
  kind text not null, name text not null, body text not null,
  witnesses text not null default '',
  day int not null, minute int not null,
  created_at timestamptz not null default now()
);
create index on public.facts (campaign_id, created_at);
create index on public.facts (scene_id);
create table public.ai_usage (
  id bigint generated always as identity primary key,
  campaign_id uuid references public.campaigns on delete cascade,
  model text not null, purpose text not null,
  tokens_in int, tokens_out int, error text,
  created_at timestamptz not null default now()
);
create index on public.ai_usage (campaign_id);

create or replace function private.is_member(cid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.campaign_members m
                 where m.campaign_id = cid and m.user_id = (select auth.uid()));
$$;
create or replace function private.in_scene(sid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.scene_members m
                 where m.scene_id = sid and m.user_id = (select auth.uid()));
$$;
create or replace function private.saw_message(sid uuid, at timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.scene_members m
                 where m.scene_id = sid and m.user_id = (select auth.uid())
                   and at >= m.joined_at and (m.left_at is null or at <= m.left_at));
$$;
create or replace function private.shares_campaign(uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.campaign_members a join public.campaign_members b using (campaign_id)
                 where a.user_id = uid and b.user_id = (select auth.uid()));
$$;
revoke all on all functions in schema private from public;
grant usage on schema private to authenticated;
grant execute on all functions in schema private to authenticated;

do $$ declare t text; begin
  foreach t in array array['profiles','campaigns','campaign_members','characters','items','scenes','scene_members','messages','ooc_messages','summaries','journal','npcs','facts','ai_usage'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
  foreach t in array array['profiles','campaigns','campaign_members','characters','items','scenes','scene_members','messages','ooc_messages','summaries','journal'] loop
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;
grant usage, select on all sequences in schema public to service_role;

create policy read on public.profiles for select to authenticated using (id = (select auth.uid()) or private.shares_campaign(id));
create policy read on public.campaigns for select to authenticated using (private.is_member(id));
create policy read on public.campaign_members for select to authenticated using (private.is_member(campaign_id));
create policy read on public.characters for select to authenticated using (private.is_member(campaign_id));
create policy read on public.items for select to authenticated using (private.is_member(campaign_id));
create policy read on public.scenes for select to authenticated using (private.is_member(campaign_id) and (open_to_join or private.in_scene(id)));
create policy read on public.scene_members for select to authenticated using (private.is_member(campaign_id) and private.in_scene(scene_id));
create policy read on public.messages for select to authenticated using (private.saw_message(scene_id, created_at));
create policy read on public.ooc_messages for select to authenticated using (private.is_member(campaign_id));
create policy read on public.summaries for select to authenticated using ((select auth.uid()) = any(user_ids));
create policy read on public.journal for select to authenticated using (user_id = (select auth.uid()));

-- One DM turn per campaign at a time, so two scenes can't overwrite each other.
create or replace function public.claim_turn(p_campaign uuid, p_lock uuid, p_scene uuid) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  update public.campaigns set turn_lock = p_lock, turn_locked_at = now(), turn_scene = p_scene
   where id = p_campaign and (turn_lock is null or turn_locked_at < now() - interval '4 minutes');
  return found;
end $$;

create or replace function public.release_turn(p_campaign uuid, p_lock uuid) returns void
language sql security invoker set search_path = '' as $$
  update public.campaigns set turn_lock = null, turn_locked_at = null, turn_scene = null
   where id = p_campaign and turn_lock = p_lock;
$$;

-- Applies a whole DM turn, or none of it.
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

  insert into public.npcs (id, campaign_id, name, description, secret, attitude, location, srd, ac, hp, max_hp, conditions, dead)
  select x.id, cid, x.name, x.description, x.secret, x.attitude, x.location, x.srd, x.ac, x.hp, x.max_hp, x.conditions, x.dead
  from jsonb_populate_recordset(null::public.npcs, coalesce(p->'npcs','[]')) x
  on conflict (id) do update set description = excluded.description, secret = excluded.secret, attitude = excluded.attitude,
    location = excluded.location, ac = excluded.ac, hp = excluded.hp, max_hp = excluded.max_hp,
    conditions = excluded.conditions, dead = excluded.dead, updated_at = now();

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

  -- Anyone who spoke after the DM read the scene stays "ready" for the next turn.
  update public.scene_members m set ready = exists (
    select 1 from public.messages g where g.scene_id = sid and g.character_id = m.character_id
      and g.kind in ('player','pass') and g.id > coalesce((p->>'last_id')::bigint, 0))
  where m.scene_id = sid and m.left_at is null;

  update public.campaigns set turn_lock = null, turn_locked_at = null, turn_scene = null where id = cid;
end $$;

-- Moves everyone to the next morning once every living character's day is over.
create or replace function public.try_advance_day(p_campaign uuid) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.campaigns where id = p_campaign and turn_lock is null for update;
  if not found then return false; end if;
  if not exists (select 1 from public.characters where campaign_id = p_campaign and not dead)
     or exists (select 1 from public.characters where campaign_id = p_campaign and not dead and not day_done)
  then return false; end if;

  update public.campaigns set day = day + 1 where id = p_campaign;
  update public.characters set
    hp = max_hp, temp_hp = 0, hit_dice_left = level, death_saves = '{"s":0,"f":0}', concentration = null,
    conditions = (select coalesce(jsonb_agg(c), '[]') from jsonb_array_elements_text(conditions) c where c not in ('unconscious','prone','stable')),
    slots = (select coalesce(jsonb_object_agg(k, jsonb_build_object('max', v->'max', 'used', 0)), '{}') from jsonb_each(slots) as s(k, v)),
    uses = (select coalesce(jsonb_object_agg(k, v || '{"used":0}'), '{}') from jsonb_each(uses) as u(k, v)),
    minute = 480, day_done = false, day_done_at = null, downtime = null
  where campaign_id = p_campaign and not dead;
  update public.scenes set day = day + 1, minute = 480 where campaign_id = p_campaign and status <> 'closed';
  update public.scene_members set ready = false where campaign_id = p_campaign and left_at is null;
  insert into public.messages (scene_id, campaign_id, kind, body)
  select s.id, p_campaign, 'system', 'Day ' || s.day || ' begins. Everyone wakes rested.'
  from public.scenes s where s.campaign_id = p_campaign and s.status = 'active';
  return true;
end $$;

do $$ declare f text; begin
  foreach f in array array['claim_turn(uuid,uuid,uuid)','release_turn(uuid,uuid)','commit_turn(jsonb)','try_advance_day(uuid)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
    execute 'grant execute on function public.' || f || ' to service_role';
  end loop;
end $$;

alter publication supabase_realtime add table public.campaigns, public.campaign_members, public.characters, public.items,
  public.scenes, public.scene_members, public.messages, public.ooc_messages, public.journal, public.summaries;
