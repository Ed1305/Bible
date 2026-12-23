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
    code: "ESV",
    abbr: "BSB",
    name: "Berean Standard Bible",
    language: "English",
    lang: "en",
    ttsLang: "en-US",
  },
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

export const DEFAULT_TRANSLATION = "ESV";

/** The short name to show for a stored translation id (unknown ids pass through). */
export function translationLabel(code: string): string {
  return TRANSLATIONS_BY_CODE[code]?.abbr ?? code;
}

export function getTranslation(code: string): TranslationMeta {
  return TRANSLATIONS_BY_CODE[code] ?? TRANSLATIONS_BY_CODE[DEFAULT_TRANSLATION];
}
