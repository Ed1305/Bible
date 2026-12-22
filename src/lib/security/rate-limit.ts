import { createHash } from "node:crypto";

/**
 * Limits failed overlay-password attempts per client.
 *
 * Counts are kept in the Vercel Runtime Cache so every function instance in a
 * region shares them, with an in-memory fallback for local runs. Only a hash
 * of the client address is stored.
 */

export const MAX_FAILED_ATTEMPTS = 10;
export const LOCKOUT_SECONDS = 15 * 60;

type Attempts = { count: number; first: number };

const memory = globalThis as typeof globalThis & {
  __luminaFailedAttempts?: Map<string, Attempts>;
};

async function runtimeCache() {
  try {
    const mod = await import("@vercel/functions");
    return mod.getCache({ namespace: "lumina-bible" });
  } catch {
    return null;
  }
}

/**
 * The calling client's address. Vercel sets x-real-ip and overwrites
 * x-forwarded-for itself, so a client can't pick its own value there.
 */
export function clientAddress(req: Request): string {
  const real = req.headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return "unknown";
}

function cacheKey(scope: string, client: string) {
  const digest = createHash("sha256").update(client).digest("hex").slice(0, 32);
  return `lumina:attempts:${scope}:${digest}`;
}

async function read(key: string): Promise<Attempts | null> {
  const now = Date.now();
  let value: Attempts | null = null;
  const cache = await runtimeCache();
  if (cache) {
    try {
      value = ((await cache.get(key)) as Attempts | null) ?? null;
    } catch {
      value = null;
    }
  }
  value ??= memory.__luminaFailedAttempts?.get(key) ?? null;
  if (!value || now - value.first > LOCKOUT_SECONDS * 1000) return null;
  return value;
}

async function write(key: string, value: Attempts | null) {
  memory.__luminaFailedAttempts ??= new Map();
  if (value) memory.__luminaFailedAttempts.set(key, value);
  else memory.__luminaFailedAttempts.delete(key);

  const cache = await runtimeCache();
  if (!cache) return;
  try {
    if (value) await cache.set(key, value, { ttl: LOCKOUT_SECONDS, name: "failed-attempts" });
    else await cache.delete(key);
  } catch {
    // cache unavailable — the in-memory count still applies
  }
}

/** Seconds until this client may try again, or 0 when it isn't locked out. */
export async function lockedOutFor(scope: string, client: string): Promise<number> {
  const value = await read(cacheKey(scope, client));
  if (!value || value.count < MAX_FAILED_ATTEMPTS) return 0;
  const left = LOCKOUT_SECONDS - Math.floor((Date.now() - value.first) / 1000);
  return Math.max(1, left);
}

export async function recordFailedAttempt(scope: string, client: string) {
  const key = cacheKey(scope, client);
  const value = await read(key);
  await write(key, value ? { ...value, count: value.count + 1 } : { count: 1, first: Date.now() });
}

export async function clearFailedAttempts(scope: string, client: string) {
  await write(cacheKey(scope, client), null);
}
