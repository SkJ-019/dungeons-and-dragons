-- How eventful each campaign is, and what each NPC knows about the players.
-- Only adds things; safe to run while the site is live, and safe to run twice.
alter table public.campaigns add column if not exists pace text not null default 'balanced';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'campaigns_pace_check') then
    alter table public.campaigns add constraint campaigns_pace_check check (pace in ('calm', 'balanced', 'adventurous'));
  end if;
end $$;
-- The campaign that already exists asked for more adventure.
update public.campaigns set pace = 'adventurous' where created_at < '2026-12-05';

alter table public.npcs add column if not exists knows text not null default '';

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

  insert into public.npcs (id, campaign_id, name, description, secret, attitude, location, srd, ac, hp, max_hp, conditions, dead, art_id, knows)
  select x.id, cid, x.name, x.description, x.secret, x.attitude, x.location, x.srd, x.ac, x.hp, x.max_hp, x.conditions, x.dead, x.art_id, coalesce(x.knows, '')
  from jsonb_populate_recordset(null::public.npcs, coalesce(p->'npcs','[]')) x
  on conflict (id) do update set description = excluded.description, secret = excluded.secret, attitude = excluded.attitude,
    location = excluded.location, ac = excluded.ac, hp = excluded.hp, max_hp = excluded.max_hp,
    conditions = excluded.conditions, dead = excluded.dead, art_id = coalesce(excluded.art_id, public.npcs.art_id),
    knows = coalesce(nullif(excluded.knows, ''), public.npcs.knows), updated_at = now();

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
    minute = (p->'scene'->>'minute')::int, last_dm_at = now(), error = null,
    combat = case when p->'scene' ? 'combat' then nullif(p->'scene'->'combat', 'null'::jsonb) else combat end
  where id = sid;

  update public.scene_members m set ready = exists (
    select 1 from public.messages g where g.scene_id = sid and g.character_id = m.character_id
      and g.kind in ('player','pass') and g.id > coalesce((p->>'last_id')::bigint, 0))
  where m.scene_id = sid and m.left_at is null;

  update public.campaigns set turn_lock = null, turn_locked_at = null, turn_scene = null where id = cid;
end $$;
revoke all on function public.commit_turn(jsonb) from public, anon, authenticated;
grant execute on function public.commit_turn(jsonb) to service_role;
