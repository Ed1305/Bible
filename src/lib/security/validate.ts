import { BOOKS_BY_SLUG } from "@/lib/bible/books";
import { TRANSLATIONS_BY_CODE } from "@/lib/bible/translations";

/**
 * Server-side checks for the public API's query parameters. The browser UI
 * only ever sends known values, so anything else is refused with 400 before
 * it reaches the database, the packs or an upstream Bible source.
 */

export const SEARCH_MAX_LENGTH = 100;

export function isKnownTranslation(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(TRANSLATIONS_BY_CODE, code);
}

/** translation, book and chapter for /api/chapter, or null when invalid. */
export function parseChapterQuery(params: URLSearchParams) {
  const translation = params.get("translation") ?? "ESV";
  const book = params.get("book") ?? "";
  const rawChapter = params.get("chapter") ?? "1";

  if (!isKnownTranslation(translation)) return null;
  if (!Object.prototype.hasOwnProperty.call(BOOKS_BY_SLUG, book)) return null;
  if (!/^\d{1,3}$/.test(rawChapter)) return null;

  const chapter = Number(rawChapter);
  if (chapter < 1 || chapter > BOOKS_BY_SLUG[book].chapters) return null;

  return { translation, book, chapter };
}

/** Escape LIKE/ILIKE wildcards so a search term is matched literally. */
export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (c) => `\\${c}`);
}
