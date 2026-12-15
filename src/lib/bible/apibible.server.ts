import { BOOK_USFM_CODES } from "./usfm";

/**
 * Licensed translations served live from API.Bible (https://api.bible).
 *
 * Setup: set API_BIBLE_KEY in the Vercel project's environment variables.
 * The NIV Bible id defaults to API.Bible's NIV (78a9f6124f344018-01); set
 * API_BIBLE_NIV_ID to override it if your key lists NIV under another id
 * (GET https://rest.api.bible/v1/bibles?abbreviation=NIV shows it).
 *
 * API.Bible rules this module is built to:
 * - Show the copyright notice with every passage: `copyright` is returned to
 *   the client, which prints it under the text.
 * - Report each display to FUMS: `fumsToken` is returned to the client,
 *   which reports it with the FUMS script (see src/lib/fums.ts).
 * - Refresh cached text at least every 30 days (API.Bible recommends 14):
 *   responses are cached for at most 14 days, never written to the database,
 *   never bundled and never offered as an offline download.
 * - Don't alter the text: verses are only split on their verse numbers.
 */

const API_BASE = "https://rest.api.bible/v1";
const CACHE_SECONDS = 60 * 60 * 24 * 14;

const BIBLE_IDS: Record<string, { env: string; fallback: string }> = {
  NIV: { env: "API_BIBLE_NIV_ID", fallback: "78a9f6124f344018-01" },
};

export interface LicensedChapter {
  verses: { verse: number; heading: string | null; text: string }[];
  copyright: string;
  fumsToken: string | null;
}

export class LicensedTextError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export function isLicensedTranslation(code: string): boolean {
  return code in BIBLE_IDS;
}

export function licensedTranslationConfigured(code: string): boolean {
  return isLicensedTranslation(code) && Boolean(process.env.API_BIBLE_KEY);
}

/** Split API.Bible's plain-text chapter ("[1] In the beginning… [2] …") into verses. */
export function parseVerseText(content: string) {
  const verses: { verse: number; heading: string | null; text: string }[] = [];
  const re = /\[(\d+)\]\s*/g;
  const marks: { verse: number; start: number; end: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(content))) {
    marks.push({ verse: Number(m[1]), start: m.index, end: re.lastIndex });
  }
  for (let i = 0; i < marks.length; i += 1) {
    const text = content
      .slice(marks[i].end, i + 1 < marks.length ? marks[i + 1].start : undefined)
      .replace(/\s+/g, " ")
      .trim();
    if (text) verses.push({ verse: marks[i].verse, heading: null, text });
  }
  return verses;
}

export async function fetchLicensedChapter(
  code: string,
  bookSlug: string,
  chapter: number,
): Promise<LicensedChapter> {
  const key = process.env.API_BIBLE_KEY;
  const ids = BIBLE_IDS[code];
  if (!ids) throw new LicensedTextError("Unknown translation", 400);
  if (!key) throw new LicensedTextError(`${code} isn't set up yet (API_BIBLE_KEY).`, 503);

  const usfm = BOOK_USFM_CODES[bookSlug];
  if (!usfm || !Number.isInteger(chapter) || chapter < 1) {
    throw new LicensedTextError("Invalid parameters", 400);
  }

  const bibleId = process.env[ids.env] || ids.fallback;
  const params = new URLSearchParams({
    "content-type": "text",
    "include-notes": "false",
    "include-titles": "false",
    "include-chapter-numbers": "false",
    "include-verse-numbers": "true",
    "fums-version": "3",
  });
  const url = `${API_BASE}/bibles/${encodeURIComponent(bibleId)}/chapters/${usfm}.${chapter}?${params}`;

  let res: Response;
  try {
    res = await fetch(url, {
      headers: { "api-key": key, accept: "application/json" },
      next: { revalidate: CACHE_SECONDS },
    });
  } catch {
    throw new LicensedTextError(`${code} is unavailable right now.`, 502);
  }
  if (res.status === 401 || res.status === 403) {
    throw new LicensedTextError(`The API.Bible key doesn't have access to ${code}.`, 502);
  }
  if (!res.ok) {
    throw new LicensedTextError(`${code} is unavailable right now.`, 502);
  }

  const json = (await res.json()) as {
    data?: { content?: string; copyright?: string };
    meta?: { fumsToken?: string };
  };
  const verses = parseVerseText(json.data?.content ?? "");
  if (verses.length === 0) throw new LicensedTextError(`${code} returned no verses.`, 502);

  return {
    verses,
    copyright: (json.data?.copyright ?? "").trim(),
    fumsToken: json.meta?.fumsToken ?? null,
  };
}
