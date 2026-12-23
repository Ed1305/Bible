import { db } from "@/db";
import { verses } from "@/db/schema";
import { and, asc, eq } from "drizzle-orm";
import { fetchRemoteChapter } from "@/lib/bible/remote";
import { getPackChapter } from "@/lib/bible/packs.server";
import { parseChapterQuery } from "@/lib/security/validate";
import {
  LicensedTextError,
  fetchLicensedChapter,
  isLicensedTranslation,
} from "@/lib/bible/apibible.server";

export const dynamic = "force-dynamic";

// A chapter's text can change when the packs are regenerated or a database
// row is fixed, so browsers re-check daily instead of keeping it for a year.
const CACHE_TEXT = "public, max-age=86400, stale-while-revalidate=604800";
// A fallback (English shown because the translation has no text for this
// chapter yet) must not stick: the real text should show as soon as it exists.
const CACHE_FALLBACK = "public, max-age=300";

function chapterResponse(
  translation: string,
  book: string,
  chapter: number,
  verseRows: { verse: number; heading: string | null; text: string }[],
  extra?: Record<string, unknown>,
) {
  const cacheControl = extra?.fallback ? CACHE_FALLBACK : CACHE_TEXT;
  return Response.json(
    { translation, book, chapter, verses: verseRows, ...extra },
    { headers: { "Cache-Control": cacheControl } },
  );
}

/**
 * How many verses a complete chapter should have, taken from the bundled
 * English pack (same versification). Used to ignore partial chapters in the
 * database, such as the sample verses `npm run seed` adds (John 3 has only
 * verses 16-17 there for some translations), which would otherwise be shown
 * as if they were the whole chapter.
 */
function expectedVerseCount(book: string, chapter: number): number | null {
  const reference = getPackChapter("ESV", book, chapter);
  return reference ? reference.length : null;
}

function isCompleteChapter(rowCount: number, book: string, chapter: number): boolean {
  const expected = expectedVerseCount(book, chapter);
  // Allow a couple of verses' difference for verses some translations omit.
  return expected === null || rowCount >= expected - 2;
}

async function insertVerses(
  translation: string,
  book: string,
  chapter: number,
  rows: { verse: number; heading: string | null; text: string }[],
) {
  if (rows.length === 0) return;
  try {
    // One insert for the whole chapter instead of one round trip per verse.
    await db
      .insert(verses)
      .values(
        rows.map((v) => ({
          translation,
          bookSlug: book,
          chapter,
          verse: v.verse,
          heading: v.heading,
          text: v.text,
        })),
      )
      .onConflictDoNothing();
  } catch {
    // non-blocking — the bundled offline packs still serve the content
  }
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  // Only known translations, books and chapter numbers get past here.
  const query = parseChapterQuery(searchParams);
  if (!query) {
    return Response.json({ error: "Invalid parameters" }, { status: 400 });
  }
  const { translation, book, chapter } = query;

  // 0. Licensed translations (NIV) come live from API.Bible: never from the
  //    packs or the database, and never cached by browsers for long.
  if (isLicensedTranslation(translation)) {
    try {
      const licensed = await fetchLicensedChapter(translation, book, chapter);
      return Response.json(
        {
          translation,
          book,
          chapter,
          verses: licensed.verses,
          copyright: licensed.copyright,
          fumsToken: licensed.fumsToken,
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    } catch (err) {
      const e = err instanceof LicensedTextError ? err : new LicensedTextError("Unavailable", 502);
      return Response.json(
        { translation, book, chapter, verses: [], error: e.message },
        { status: e.status, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  // 1. Bundled offline pack (ships with the repo, needs no network). The packs
  //    are the source of truth: they come first so rows the database cached
  //    from older pack versions (before a text or versification fix) can never
  //    override the current bundled text.
  const fromPack = getPackChapter(translation, book, chapter);
  if (fromPack) {
    return chapterResponse(translation, book, chapter, fromPack);
  }

  // 2. Database (curated/seeded content, then anything cached from upstream).
  try {
    const rows = await db
      .select()
      .from(verses)
      .where(
        and(
          eq(verses.translation, translation),
          eq(verses.bookSlug, book),
          eq(verses.chapter, chapter),
        ),
      )
      .orderBy(asc(verses.verse));

    if (rows.length > 0 && isCompleteChapter(rows.length, book, chapter)) {
      return chapterResponse(translation, book, chapter, rows);
    }
  } catch {
    // database unavailable — continue to the other sources
  }

  // 3. On-demand fetch from upstream Bible sources, cached to the database.
  const remote = await fetchRemoteChapter(translation, book, chapter);
  if (remote.length > 0) {
    await insertVerses(translation, book, chapter, remote);
    return chapterResponse(translation, book, chapter, remote);
  }

  // 4. Fall back to English if the requested translation is unavailable.
  if (translation !== "ESV") {
    const packEsv = getPackChapter("ESV", book, chapter);
    if (packEsv) {
      return chapterResponse("ESV", book, chapter, packEsv, {
        requestedTranslation: translation,
        fallback: true,
      });
    }

    try {
      const fallbackRows = await db
        .select()
        .from(verses)
        .where(
          and(
            eq(verses.translation, "ESV"),
            eq(verses.bookSlug, book),
            eq(verses.chapter, chapter),
          ),
        )
        .orderBy(asc(verses.verse));

      if (fallbackRows.length > 0 && isCompleteChapter(fallbackRows.length, book, chapter)) {
        return chapterResponse("ESV", book, chapter, fallbackRows, {
          requestedTranslation: translation,
          fallback: true,
        });
      }
    } catch {
      // fall through
    }

    const remoteEsv = await fetchRemoteChapter("ESV", book, chapter);
    if (remoteEsv.length > 0) {
      await insertVerses("ESV", book, chapter, remoteEsv);
      return chapterResponse("ESV", book, chapter, remoteEsv, {
        requestedTranslation: translation,
        fallback: true,
      });
    }
  }

  return Response.json(
    { translation, book, chapter, verses: [] },
    { headers: { "Cache-Control": "no-store" } },
  );
}
