import { db } from "@/db";
import { verses } from "@/db/schema";
import { getPackAvailability } from "@/lib/bible/packs.server";
import { licensedTranslationConfigured } from "@/lib/bible/apibible.server";
import { BOOKS } from "@/lib/bible/books";

export const dynamic = "force-dynamic";

export async function GET() {
  // 1. Bundled offline packs: full translations, and the source of truth.
  const map = getPackAvailability();

  // 2. Database — only adds translations that have no bundled pack, so a
  //    partial chapter cache can never hide chapters the packs already have.
  try {
    const rows = await db
      .select({
        translation: verses.translation,
        book: verses.bookSlug,
        chapter: verses.chapter,
      })
      .from(verses)
      .groupBy(verses.translation, verses.bookSlug, verses.chapter)
      .orderBy(verses.translation, verses.bookSlug, verses.chapter);

    const fromDb: Record<string, Record<string, number[]>> = {};
    for (const r of rows) {
      if (map[r.translation]) continue;
      fromDb[r.translation] ??= {};
      fromDb[r.translation][r.book] ??= [];
      fromDb[r.translation][r.book].push(r.chapter);
    }
    Object.assign(map, fromDb);
  } catch {
    // database unavailable — the bundled packs are enough
  }

  // 3. Licensed translations served live from API.Bible, once the key is set.
  if (licensedTranslationConfigured("NIV")) {
    map.NIV = Object.fromEntries(
      BOOKS.map((b) => [b.slug, Array.from({ length: b.chapters }, (_, i) => i + 1)]),
    );
  }

  // Shape: { [translation]: { [book]: [chapters...] } }
  return Response.json({ available: map });
}
