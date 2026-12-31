// GET /api/fhe-key names the current files; ?part=publicKey|crs&id=... sends one. See lib/fhe-key.
import { KEY_PARTS, type KeyPart, keyFile, keySource } from "@/lib/fhe-key/server.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

function inPieces(file: Uint8Array<ArrayBuffer>, size = 65_536) {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(stream) {
      stream.enqueue(file.subarray(at, (at += size)));
      if (at >= file.length) stream.close();
    },
  });
}

export async function GET(request: Request) {
  const asked = new URL(request.url).searchParams;
  const part = asked.get("part") as KeyPart | null;
  if (part && !KEY_PARTS.includes(part)) return new Response(null, { status: 400 });
  try {
    const source = await keySource();
    if (!part) return Response.json({ publicKey: { id: source.publicKey.id }, crs: { id: source.crs.id, capacity: 2048 } });
    if (asked.get("id") !== source[part].id) return new Response(null, { status: 404 });
    const file = await keyFile(source[part].url);
    // Sent as a stream: serverless hosts cap a response sent whole (Vercel at 4.5 MB, less than the CRS), not a
    // streamed one.
    return new Response(inPieces(file), {
      // The address names the file, so a browser may keep it.
      headers: { "content-type": "application/octet-stream", "cache-control": "public, max-age=31536000, immutable" },
    });
  } catch (error) {
    console.warn("fhe-key:", (error as Error).message);
    return new Response(null, { status: 502 });
  }
}
