import { db } from "@/db";
import { verses } from "@/db/schema";
import { and, eq, ilike } from "drizzle-orm";
import { hasPack, searchPacks } from "@/lib/bible/packs.server";
import { SEARCH_MAX_LENGTH, escapeLike, isKnownTranslation } from "@/lib/security/validate";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const q = (searchParams.get("q") ?? "").trim();
  const translation = searchParams.get("translation") ?? "ESV";

  if (!isKnownTranslation(translation) || q.length > SEARCH_MAX_LENGTH) {
    return Response.json({ error: "Invalid parameters" }, { status: 400 });
  }
  if (q.length < 2) {
    return Response.json({ results: [], query: q });
  }

  // 1. Bundled offline pack. It holds the whole translation and is the source
  //    of truth, whereas the database only holds chapters cached so far (and
  //    possibly older wording), so the pack wins whenever one exists.
  if (hasPack(translation)) {
    const results = searchPacks(translation, q, 60);
    return Response.json({ query: q, translation, results });
  }

  // 2. Database, for translations that have no bundled pack.
  try {
    const rows = await db
      .select()
      .from(verses)
      .where(
        and(
          eq(verses.translation, translation),
          ilike(verses.text, `%${escapeLike(q)}%`),
        ),
      )
      .limit(60);

    return Response.json({
      query: q,
      translation,
      results: rows.map((r) => ({
        book: r.bookSlug,
        chapter: r.chapter,
        verse: r.verse,
        text: r.text,
      })),
    });
  } catch {
    // database unavailable — nothing else to search
  }

  return Response.json({ query: q, translation, results: [] });
}
