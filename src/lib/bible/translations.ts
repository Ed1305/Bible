import type { LangCode } from "./books";

export interface TranslationMeta {
  // Internal id, stored in bookmarks, URLs and the database. It is NOT the
  // name shown to people: "ESV" and "LSG" are historical slot ids kept so
  // saved bookmarks and links keep working. Show `abbr` / `name` instead.
  code: string;
  abbr: string; // short badge shown to people, e.g. BSB
  name: string; // full name
  language: string; // display language name
  lang: LangCode; // language code used for book names + TTS
  ttsLang: string; // BCP-47 lang for speech synthesis
  /**
   * Licensed text served live from API.Bible: it can't be bundled or
   * downloaded for offline use, and every display must show its copyright.
   */
  onlineOnly?: boolean;
}

export const TRANSLATIONS: TranslationMeta[] = [
  {
    code: "NIV",
    abbr: "NIV",
    name: "New International Version",
    language: "English",
    lang: "en",
    ttsLang: "en-US",
    onlineOnly: true,
  },
  {
    code: "ESV",
    abbr: "BSB",
    name: "Berean Standard Bible",
    language: "English",
    lang: "en",
    ttsLang: "en-US",
  },
  {
    code: "LSG",
    abbr: "NCL",
    name: "Sainte Bible néo-Crampon (Français)",
    language: "Français",
    lang: "fr",
    ttsLang: "fr-FR",
  },
  {
    code: "SW",
    abbr: "SW",
    name: "Biblia Takatifu — ULB (Kiswahili)",
    language: "Kiswahili",
    lang: "sw",
    ttsLang: "sw-KE",
  },
  {
    code: "LIN",
    abbr: "LIN",
    name: "Salela na bonsomi (Lingala)",
    language: "Lingála",
    lang: "ln",
    ttsLang: "ln-CD",
  },
  {
    code: "LUA",
    abbr: "LUA",
    name: "Bible (Tshiluba)",
    language: "Tshiluba",
    lang: "lua",
    ttsLang: "lu-CD",
  },
];

export const TRANSLATIONS_BY_CODE: Record<string, TranslationMeta> =
  Object.fromEntries(TRANSLATIONS.map((t) => [t.code, t]));

/** True when the API.Bible key is set, so NIV can be read (online). */
export const NIV_ENABLED = process.env.NEXT_PUBLIC_NIV_ENABLED === "1";

/**
 * The English Bible people start on: NIV once API.Bible is set up, otherwise
 * the bundled BSB. The BSB stays as the offline English Bible either way: it
 * is used for search, offline reading and as the fallback when NIV can't load.
 */
export const DEFAULT_TRANSLATION = NIV_ENABLED ? "NIV" : "ESV";

/** The bundled English Bible that always works offline. */
export const OFFLINE_ENGLISH = "ESV";

/** Translations that can be picked right now (NIV only once it's set up). */
export const VISIBLE_TRANSLATIONS: TranslationMeta[] = TRANSLATIONS.filter(
  (t) => t.code !== "NIV" || NIV_ENABLED,
);

/** The short name to show for a stored translation id (unknown ids pass through). */
export function translationLabel(code: string): string {
  return TRANSLATIONS_BY_CODE[code]?.abbr ?? code;
}

export function getTranslation(code: string): TranslationMeta {
  return TRANSLATIONS_BY_CODE[code] ?? TRANSLATIONS_BY_CODE[DEFAULT_TRANSLATION];
}
