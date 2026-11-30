import "server-only";
import sharp from "sharp";
import { type Db, HttpError } from "./db";

export type Size = "full" | "token";

/** Re-encodes an upload, which also strips metadata and anything that isn't really an image. */
export async function makeSizes(input: Buffer): Promise<Record<Size, Buffer>> {
  try {
    const img = () => sharp(input, { limitInputPixels: 40_000_000 }).rotate();
    const [full, token] = await Promise.all([
      img().resize(768, 768, { fit: "inside", withoutEnlargement: true }).webp({ quality: 84 }).toBuffer(),
      img().resize(256, 256, { fit: "cover", position: "top" }).webp({ quality: 82 }).toBuffer(),
    ]);
    return { full, token };
  } catch { throw new HttpError(400, "That file isn't an image I can read. Use PNG, JPG or WebP."); }
}

export async function store(db: Db, folder: string, sizes: Record<Size, Buffer>) {
  for (const s of ["full", "token"] as const) {
    const { error } = await db.storage.from("art").upload(`${folder}/${s}.webp`, sizes[s], { contentType: "image/webp", upsert: true });
    if (error) throw new Error(error.message);
  }
}

export async function serve(db: Db, folder: string, size: Size): Promise<Response> {
  const { data, error } = await db.storage.from("art").download(`${folder}/${size}.webp`);
  if (error || !data) throw new HttpError(404, "No image.");
  return new Response(await data.arrayBuffer(), { headers: { "content-type": "image/webp", "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" } });
}
