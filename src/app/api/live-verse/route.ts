import { createHash, timingSafeEqual } from "node:crypto";
import { getLiveVerse, setLiveVerse } from "@/lib/live-verse-store";
import {
  clearFailedAttempts,
  clientAddress,
  lockedOutFor,
  recordFailedAttempt,
} from "@/lib/security/rate-limit";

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
 * After 10 wrong passwords from one address, that address is refused for 15
 * minutes. Requests from another website are refused (CSRF), and bodies over
 * 16 KB are refused before they are read.
 */

export const dynamic = "force-dynamic";

const NO_STORE = { headers: { "Cache-Control": "no-store" } };

const LIMITS = { reference: 200, body: 4000, translation: 16 };
const MAX_BODY_BYTES = 16 * 1024;
const ATTEMPT_SCOPE = "live-verse";

/** True when the request comes from another website (a forged form or script). */
function crossSite(req: Request) {
  if (req.headers.get("sec-fetch-site") === "cross-site") return true;
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host !== new URL(req.url).host;
  } catch {
    return true;
  }
}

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
  if (crossSite(req)) {
    return Response.json({ error: "Request refused." }, { status: 403 });
  }

  const client = clientAddress(req);
  const wait = await lockedOutFor(ATTEMPT_SCOPE, client);
  if (wait > 0) {
    return Response.json(
      { error: "Too many wrong passwords. Try again in a few minutes." },
      { status: 429, headers: { "Retry-After": String(wait) } },
    );
  }

  const sent = req.headers.get("x-live-verse-key") ?? "";
  if (!sent || !keyMatches(sent, expected)) {
    await recordFailedAttempt(ATTEMPT_SCOPE, client);
    return Response.json({ error: "Wrong overlay password." }, { status: 401 });
  }
  await clearFailedAttempts(ATTEMPT_SCOPE, client);

  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    return Response.json({ error: "Request too large" }, { status: 413 });
  }

  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) {
      return Response.json({ error: "Request too large" }, { status: 413 });
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("shape");
    body = parsed as Record<string, unknown>;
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
