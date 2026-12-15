import { createHash, timingSafeEqual } from "node:crypto";
import { getLiveVerse, setLiveVerse } from "@/lib/live-verse-store";

/**
 * Live-verse endpoint for the OBS scripture overlay.
 *
 * Uses Postgres when DATABASE_URL / POSTGRES_URL is set. On Vercel without a
 * database (this project ships offline packs instead), it stores the single
 * live row in the Vercel Runtime Cache so /control and /display stay in sync.
 *
 * /control polls GET every 2s and POSTs on Show/Clear.
 * /display polls GET every 1s and renders whatever is visible.
 *
 * Reading is public (OBS needs it), but changing what's on screen requires the
 * overlay password: set LIVE_VERSE_KEY in the Vercel project's environment
 * variables, and /control sends it in the x-live-verse-key header. Without
 * LIVE_VERSE_KEY set, POST is refused so the overlay is never left open.
 */

export const dynamic = "force-dynamic";

const NO_STORE = { headers: { "Cache-Control": "no-store" } };

const LIMITS = { reference: 200, body: 4000, translation: 16 };

function clean(value: unknown, max: number, fallback = "") {
  return String(value ?? fallback).trim().slice(0, max);
}

/** Constant-time comparison of the sent key against LIVE_VERSE_KEY. */
function keyMatches(sent: string, expected: string) {
  const a = createHash("sha256").update(sent).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function GET() {
  try {
    return Response.json(await getLiveVerse(), NO_STORE);
  } catch {
    return Response.json({ error: "Could not load the live verse" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const expected = process.env.LIVE_VERSE_KEY;
  if (!expected) {
    return Response.json(
      { error: "The overlay password isn't set up yet (LIVE_VERSE_KEY)." },
      { status: 503 },
    );
  }
  const sent = req.headers.get("x-live-verse-key") ?? "";
  if (!sent || !keyMatches(sent, expected)) {
    return Response.json({ error: "Wrong overlay password." }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid request" }, { status: 400 });
  }

  try {
    const row = await setLiveVerse({
      reference: clean(body.reference, LIMITS.reference),
      body: clean(body.body, LIMITS.body),
      translation: clean(body.translation, LIMITS.translation, "KJV"),
      visible: Boolean(body.visible),
    });
    return Response.json(row, NO_STORE);
  } catch {
    return Response.json({ error: "Could not save the live verse" }, { status: 500 });
  }
}
