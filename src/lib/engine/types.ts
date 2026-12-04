import type { Combat } from "./grid";
import type { Ability } from "./srd";

export interface Character {
  id: string; campaign_id: string; owner_id: string; name: string;
  species: string; lineage: string | null; class: string; background: string; concept: string;
  level: number; xp: number; abilities: Record<Ability, number>;
  saves: Ability[]; skills: Record<string, "prof" | "expert">; proficiencies: string[];
  features: { name: string; desc: string }[]; choices: Record<string, string | string[]>;
  spells: string[]; slots: Record<string, { max: number; used: number }>;
  uses: Record<string, { max: number; used: number; reset: "short" | "long" }>;
  conditions: string[]; death_saves: { s: number; f: number };
  hp: number; max_hp: number; temp_hp: number; hit_die: number; hit_dice_left: number;
  speed: number; size: string; cp: number; inspiration: boolean; concentration: string | null; dead: boolean;
  minute: number; day_done: boolean; day_done_at: string | null; downtime: string | null; last_seen_at: string;
  portrait?: string | null; retired?: boolean;
}
export interface Item {
  id: string; campaign_id: string; character_id: string; srd: string | null; name: string; description: string;
  qty: number; weight: number; value_cp: number; equipped: boolean;
}
export interface Npc {
  id: string; name: string; description: string; secret: string; attitude: string; location: string;
  srd: string | null; ac: number; hp: number; max_hp: number; conditions: string[]; dead: boolean;
  art_id?: string | null; knows?: string;
}
/** One entry in the shared art library. Never sent to players. */
export interface Art {
  id: string; slug: string; kind: "monster" | "npc"; mode: "specific" | "pool"; name: string; hook: string; look: string; lore: string;
  tags: string[]; srd: string | null; cr: number | null; ac: number | null; max_hp: number | null; actions: { name: string; desc: string }[]; loot: string;
}
export interface Met { character_id: string; npc_id: string; user_id: string; shown_as: string; day: number }
export interface Scene {
  id: string; campaign_id: string; title: string; location: string; day: number; minute: number;
  status: "gathering" | "active" | "closed"; open_to_join: boolean; created_by: string;
  last_dm_at: string | null; error: string | null; created_at: string; combat?: Combat | null;
}
export interface SceneMember {
  id: string; scene_id: string; character_id: string; user_id: string; ready: boolean; joined_at: string; left_at: string | null;
}
export interface Message {
  id: number; scene_id: string; kind: "player" | "pass" | "dm" | "roll" | "system";
  character_id: string | null; body: string; data: RollData | FaceData | Record<string, never>; created_at: string;
}
export interface RollData {
  label: string; who: string; rolls: number[]; parts: { label: string; value: number }[]; total: number;
  vs?: { label: string; value: number }; outcome?: string; good?: boolean; adv?: string; note?: string;
}
export interface FaceData { npc: string; name: string }
export interface Fact { kind: string; name: string; body: string; witnesses: string; day: number; minute: number }
export interface JournalEntry { character_id: string; user_id: string; kind: "person" | "place" | "quest" | "note"; name: string; body: string; day: number }
export interface Campaign {
  id: string; name: string; join_code: string; premise: string; day: number; catch_up_days: number;
  created_by: string; pace?: "calm" | "balanced" | "adventurous"; turn_lock: string | null; turn_locked_at: string | null; turn_scene: string | null;
}
