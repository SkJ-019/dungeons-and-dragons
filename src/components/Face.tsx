/* eslint-disable @next/next/no-img-element -- private images need the player's sign-in cookie, which the image optimizer doesn't send */
import type { Character } from "@/lib/engine/types";

export function NpcFace({ id, name, size }: { id: string; name: string; size: "token" | "full" }) {
  return <img className={size} src={`/api/image/npc/${id}${size === "token" ? "?s=token" : ""}`} alt={name} loading="lazy" />;
}

/** A character's portrait, or their initial in their lantern color. */
export function Portrait({ c, color, size = "token" }: { c?: Character; color: string; size?: "token" | "full" }) {
  if (!c?.portrait) return size === "full" ? null : <span className="token initial" style={{ background: color }} aria-hidden="true">{c?.name[0] ?? "?"}</span>;
  // The folder changes with each upload, so it doubles as a cache key.
  return <img className={size} src={`/api/image/character/${c.id}?v=${encodeURIComponent(c.portrait)}${size === "token" ? "&s=token" : ""}`} alt={c.name} loading="lazy" />;
}
