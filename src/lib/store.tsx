"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  DEFAULT_TRANSLATION,
  NIV_ENABLED,
  OFFLINE_ENGLISH,
  getTranslation,
} from "./bible/translations";
import { BOOKS_BY_SLUG, type LangCode, type Testament } from "./bible/books";
import { ui, type UiStrings } from "./bible/i18n";
import { getOfflineChapterAny } from "./offline";

export type ThemeMode = "light" | "dark";

export interface VerseData {
  verse: number;
  heading: string | null;
  text: string;
}

export interface ChapterData {
  translation: string;
  book: string;
  chapter: number;
  verses: VerseData[];
  /** Copyright notice that must be shown with licensed text (NIV). */
  copyright?: string;
  /** API.Bible fair-use token to report when licensed text is shown. */
  fumsToken?: string | null;
  /** Why a licensed translation couldn't be loaded. */
  error?: string;
}

export interface Prayer {
  id: string;
  text: string;
  answered: boolean;
  createdAt: number;
}

export interface JournalEntry {
  id: string;
  title: string;
  text: string;
  createdAt: number;
}

interface Settings {
  translation: string;
  textScale: number;
  theme: ThemeMode;
  lastTestament: Testament;
  /** Set once people have been moved from the BSB to NIV. */
  nivSwitched?: boolean;
}

interface UserData {
  bookmarks: string[]; // `${translation}:${book}:${chapter}:${verse}`
  highlights: Record<string, boolean>;
  notes: Record<string, string>;
  planProgress: Record<string, number[]>;
  prayers: Prayer[];
  journal: JournalEntry[];
  lastRead: { translation: string; book: string; chapter: number } | null;
  chaptersRead: string[]; // `${book}:${chapter}`, translation-independent
  readLog: Record<string, string[]>; // local YYYY-MM-DD -> chapters opened that day, in order
}

export function dayKey(d: Date = new Date()): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

const DEFAULT_USER: UserData = {
  bookmarks: [],
  highlights: {},
  notes: {},
  planProgress: {},
  prayers: [],
  journal: [],
  lastRead: null,
  chaptersRead: [],
  readLog: {},
};

interface StoreValue {
  ready: boolean;
  online: boolean;
  saveFailed: boolean;
  settings: Settings;
  user: UserData;
  lang: LangCode;
  t: UiStrings;
  setTranslation: (code: string) => void;
  setTextScale: (v: number) => void;
  setTheme: (theme: ThemeMode) => void;
  setLastTestament: (testament: Testament) => void;
  verseKey: (book: string, chapter: number, verse: number, translation?: string) => string;
  toggleBookmark: (book: string, chapter: number, verse: number) => void;
  removeBookmark: (key: string) => void;
  toggleHighlight: (book: string, chapter: number, verse: number) => void;
  setNote: (book: string, chapter: number, verse: number, note: string) => void;
  isBookmarked: (book: string, chapter: number, verse: number) => boolean;
  isHighlighted: (book: string, chapter: number, verse: number) => boolean;
  getNote: (book: string, chapter: number, verse: number) => string;
  setLastRead: (book: string, chapter: number) => void;
  togglePlanDay: (slug: string, day: number) => void;
  completedDays: (slug: string) => number[];
  addPrayer: (text: string) => void;
  togglePrayer: (id: string) => void;
  deletePrayer: (id: string) => void;
  addJournal: (title: string, text: string) => void;
  deleteJournal: (id: string) => void;
  fetchChapter: (translation: string, book: string, chapter: number) => Promise<ChapterData>;
  getCachedChapter: (translation: string, book: string, chapter: number) => ChapterData | null;
}

const StoreContext = createContext<StoreValue | null>(null);

const SETTINGS_KEY = "bible.settings";
const USER_KEY = "bible.user";
const chapterCacheKey = (tr: string, b: string, c: number) => `bible.ch.${tr}.${b}.${c}`;

// Chapters used to be copied into localStorage as well. The whole book is
// already kept in IndexedDB by `offline.ts`, and those copies filled the ~5 MB
// localStorage quota after about one Bible, after which bookmarks, prayers and
// journal entries silently stopped saving. Chapters now live in memory only,
// and old copies are cleared on start-up to give that space back.
const CHAPTER_COPY_PREFIX = "bible.ch.";
const chapterMemory = new Map<string, ChapterData>();

function purgeChapterCopies(): void {
  try {
    const stale: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(CHAPTER_COPY_PREFIX)) stale.push(k);
    }
    for (const k of stale) localStorage.removeItem(k);
  } catch {
    /* storage blocked */
  }
}

/** Save a value, clearing old chapter copies and trying once more if storage is full. */
function saveLocal(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    purgeChapterCopies();
    try {
      localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }
}

/** Re-key bookmarks, highlights and notes saved in one translation to another. */
function moveEnglishMarks(u: Partial<UserData>, from: string, to: string): void {
  const re = (k: string) => (k.startsWith(`${from}:`) ? `${to}:${k.slice(from.length + 1)}` : k);
  if (Array.isArray(u.bookmarks)) u.bookmarks = Array.from(new Set(u.bookmarks.map(re)));
  if (u.highlights) u.highlights = Object.fromEntries(Object.entries(u.highlights).map(([k, v]) => [re(k), v]));
  if (u.notes) u.notes = Object.fromEntries(Object.entries(u.notes).map(([k, v]) => [re(k), v]));
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [online, setOnline] = useState(true);
  const [settings, setSettings] = useState<Settings>({
    translation: DEFAULT_TRANSLATION,
    textScale: 1,
    theme: "light",
    lastTestament: "OT",
  });
  const [user, setUser] = useState<UserData>(DEFAULT_USER);
  // True when the latest bookmarks/prayers/journal could not be saved on this device.
  const [saveFailed, setSaveFailed] = useState(false);

  // hydrate
  useEffect(() => {
    try {
      const rawS = localStorage.getItem(SETTINGS_KEY);
      const rawU = localStorage.getItem(USER_KEY);
      const parsedS = rawS ? JSON.parse(rawS) : {};
      const parsedU = rawU ? JSON.parse(rawU) : {};
      const theme: ThemeMode = parsedS.theme === "dark" ? "dark" : "light";
      let lastTestament: Testament =
        parsedS.lastTestament === "NT" ? "NT" : "OT";
      if (parsedS.lastTestament !== "OT" && parsedS.lastTestament !== "NT") {
        lastTestament = BOOKS_BY_SLUG[parsedU.lastRead?.book]?.testament ?? "OT";
      }
      // NIV replaces the BSB as the main English Bible once it's set up: move
      // people who were on the BSB over, once (they can switch back).
      let translation: string =
        typeof parsedS.translation === "string" ? parsedS.translation : DEFAULT_TRANSLATION;
      let nivSwitched = parsedS.nivSwitched === true;
      let switchingToNiv = false;
      if (NIV_ENABLED && !nivSwitched) {
        if (translation === OFFLINE_ENGLISH) {
          translation = "NIV";
          switchingToNiv = true;
        }
        nivSwitched = true;
      }
      if (!NIV_ENABLED && translation === "NIV") translation = OFFLINE_ENGLISH;
      // Carry BSB bookmarks, highlights and notes over to NIV with the switch,
      // so they still show up while reading (same verse numbers).
      if (switchingToNiv && rawU) moveEnglishMarks(parsedU, OFFLINE_ENGLISH, "NIV");
      // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrates user state from localStorage on mount
      if (rawU) setUser((p) => ({ ...p, ...parsedU }));
      setSettings((p) => ({
        ...p,
        ...parsedS,
        translation,
        nivSwitched,
        theme,
        lastTestament,
        textScale: typeof parsedS.textScale === "number" ? parsedS.textScale : p.textScale,
      }));
    } catch {
      /* ignore */
    }
    purgeChapterCopies();
    setOnline(typeof navigator !== "undefined" ? navigator.onLine : true);
    setReady(true);
  }, []);

  // persist
  useEffect(() => {
    if (!ready) return;
    saveLocal(SETTINGS_KEY, JSON.stringify(settings));
  }, [settings, ready]);

  useEffect(() => {
    if (!ready) return;
    const ok = saveLocal(USER_KEY, JSON.stringify(user));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reflects whether the save above worked
    setSaveFailed(!ok);
  }, [user, ready]);

  // online/offline
  useEffect(() => {
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);

  const lang = getTranslation(settings.translation).lang;
  const t = ui(lang);

  const verseKey = useCallback(
    (book: string, chapter: number, verse: number, translation?: string) =>
      `${translation ?? settings.translation}:${book}:${chapter}:${verse}`,
    [settings.translation],
  );

  const setTranslation = useCallback((code: string) => {
    setSettings((p) => ({ ...p, translation: code }));
  }, []);

  const setTextScale = useCallback((v: number) => {
    setSettings((p) => ({ ...p, textScale: Math.min(1.6, Math.max(0.85, v)) }));
  }, []);

  const setTheme = useCallback((theme: ThemeMode) => {
    setSettings((p) => ({ ...p, theme }));
  }, []);

  const setLastTestament = useCallback((testament: Testament) => {
    setSettings((p) => ({ ...p, lastTestament: testament }));
  }, []);

  const toggleBookmark = useCallback(
    (book: string, chapter: number, verse: number) => {
      const key = verseKey(book, chapter, verse);
      setUser((p) => ({
        ...p,
        bookmarks: p.bookmarks.includes(key)
          ? p.bookmarks.filter((k) => k !== key)
          : [...p.bookmarks, key],
      }));
    },
    [verseKey],
  );

  // Remove by full key, so bookmarks saved in another translation can be removed too.
  const removeBookmark = useCallback((key: string) => {
    setUser((p) => ({ ...p, bookmarks: p.bookmarks.filter((k) => k !== key) }));
  }, []);

  const toggleHighlight = useCallback(
    (book: string, chapter: number, verse: number) => {
      const key = verseKey(book, chapter, verse);
      setUser((p) => {
        const next = { ...p.highlights };
        if (next[key]) delete next[key];
        else next[key] = true;
        return { ...p, highlights: next };
      });
    },
    [verseKey],
  );

  const setNote = useCallback(
    (book: string, chapter: number, verse: number, note: string) => {
      const key = verseKey(book, chapter, verse);
      setUser((p) => {
        const next = { ...p.notes };
        if (note.trim()) next[key] = note;
        else delete next[key];
        return { ...p, notes: next };
      });
    },
    [verseKey],
  );

  const isBookmarked = useCallback(
    (book: string, chapter: number, verse: number) =>
      user.bookmarks.includes(verseKey(book, chapter, verse)),
    [user.bookmarks, verseKey],
  );
  const isHighlighted = useCallback(
    (book: string, chapter: number, verse: number) =>
      !!user.highlights[verseKey(book, chapter, verse)],
    [user.highlights, verseKey],
  );
  const getNote = useCallback(
    (book: string, chapter: number, verse: number) =>
      user.notes[verseKey(book, chapter, verse)] ?? "",
    [user.notes, verseKey],
  );

  const setLastRead = useCallback(
    (book: string, chapter: number) => {
      const testament = BOOKS_BY_SLUG[book]?.testament ?? "OT";
      const key = `${book}:${chapter}`;
      const today = dayKey();
      setUser((p) => {
        const todays = p.readLog[today] ?? [];
        return {
          ...p,
          lastRead: { translation: settings.translation, book, chapter },
          chaptersRead: p.chaptersRead.includes(key) ? p.chaptersRead : [...p.chaptersRead, key],
          readLog: {
            ...p.readLog,
            [today]: [...todays.filter((k) => k !== key), key],
          },
        };
      });
      setSettings((p) => ({ ...p, lastTestament: testament }));
    },
    [settings.translation],
  );

  const togglePlanDay = useCallback((slug: string, day: number) => {
    setUser((p) => {
      const cur = p.planProgress[slug] ?? [];
      const next = cur.includes(day)
        ? cur.filter((d) => d !== day)
        : [...cur, day].sort((a, b) => a - b);
      return { ...p, planProgress: { ...p.planProgress, [slug]: next } };
    });
  }, []);

  const completedDays = useCallback(
    (slug: string) => user.planProgress[slug] ?? [],
    [user.planProgress],
  );

  const addPrayer = useCallback((text: string) => {
    if (!text.trim()) return;
    setUser((p) => ({
      ...p,
      prayers: [
        { id: crypto.randomUUID(), text: text.trim(), answered: false, createdAt: Date.now() },
        ...p.prayers,
      ],
    }));
  }, []);
  const togglePrayer = useCallback((id: string) => {
    setUser((p) => ({
      ...p,
      prayers: p.prayers.map((pr) =>
        pr.id === id ? { ...pr, answered: !pr.answered } : pr,
      ),
    }));
  }, []);
  const deletePrayer = useCallback((id: string) => {
    setUser((p) => ({ ...p, prayers: p.prayers.filter((pr) => pr.id !== id) }));
  }, []);

  const addJournal = useCallback((title: string, text: string) => {
    if (!text.trim() && !title.trim()) return;
    setUser((p) => ({
      ...p,
      journal: [
        {
          id: crypto.randomUUID(),
          title: title.trim() || "Untitled",
          text: text.trim(),
          createdAt: Date.now(),
        },
        ...p.journal,
      ],
    }));
  }, []);
  const deleteJournal = useCallback((id: string) => {
    setUser((p) => ({ ...p, journal: p.journal.filter((j) => j.id !== id) }));
  }, []);

  const getCachedChapter = useCallback(
    (translation: string, book: string, chapter: number): ChapterData | null => {
      return chapterMemory.get(chapterCacheKey(translation, book, chapter)) ?? null;
    },
    [],
  );

  const fetchChapter = useCallback(
    async (translation: string, book: string, chapter: number): Promise<ChapterData> => {
      // Licensed translations (NIV) are online-only: no device copies, no
      // falling back to another translation's offline text.
      if (getTranslation(translation).onlineOnly) {
        let reason = "You need to be online to read this translation.";
        try {
          const res = await fetch(
            `/api/chapter?translation=${translation}&book=${book}&chapter=${chapter}`,
            { cache: "no-store" },
          );
          const data = (await res.json()) as ChapterData;
          if (data.verses?.length) return { ...data, translation, book, chapter };
          if (data.error) reason = data.error;
        } catch {
          /* offline: fall back below */
        }
        // Offline, or NIV couldn't load: show the bundled English Bible
        // instead of an empty page, and say why.
        try {
          const offline = await getOfflineChapterAny(OFFLINE_ENGLISH, book, chapter);
          if (offline && offline.verses.length > 0) {
            return { translation: offline.translation, book, chapter, verses: offline.verses, error: reason };
          }
        } catch {
          /* device storage unavailable */
        }
        return { translation, book, chapter, verses: [], error: reason };
      }

      const cached = getCachedChapter(translation, book, chapter);

      // 1. Offline-first: IndexedDB, Cache Storage, then bundled /bible JSON.
      try {
        const offline = await getOfflineChapterAny(translation, book, chapter);
        if (offline && offline.verses.length > 0) {
          const data = { translation: offline.translation, book, chapter, verses: offline.verses };
          chapterMemory.set(chapterCacheKey(translation, book, chapter), data);
          return data;
        }
      } catch {
        /* device storage unavailable — continue with other sources */
      }

      // 2. Network (DB / bundled packs / upstream), kept in memory for this session.
      try {
        const res = await fetch(
          `/api/chapter?translation=${translation}&book=${book}&chapter=${chapter}`,
        );
        if (!res.ok) throw new Error("bad");
        const data = (await res.json()) as ChapterData;
        if (data.verses.length > 0) {
          chapterMemory.set(chapterCacheKey(translation, book, chapter), data);
          return data;
        }
      } catch {
        /* offline or server error — fall through to caches */
      }

      // 3. Anything seen before, in any translation.
      if (cached) return cached;
      return { translation, book, chapter, verses: [] };
    },
    [getCachedChapter],
  );

  const value = useMemo<StoreValue>(
    () => ({
      ready,
      online,
      saveFailed,
      settings,
      user,
      lang,
      t,
      setTranslation,
      setTextScale,
      setTheme,
      setLastTestament,
      verseKey,
      toggleBookmark,
      removeBookmark,
      toggleHighlight,
      setNote,
      isBookmarked,
      isHighlighted,
      getNote,
      setLastRead,
      togglePlanDay,
      completedDays,
      addPrayer,
      togglePrayer,
      deletePrayer,
      addJournal,
      deleteJournal,
      fetchChapter,
      getCachedChapter,
    }),
    [
      ready, online, saveFailed, settings, user, lang, t, setTranslation, setTextScale, setTheme,
      setLastTestament, verseKey,
      toggleBookmark, removeBookmark, toggleHighlight, setNote, isBookmarked, isHighlighted, getNote,
      setLastRead, togglePlanDay, completedDays, addPrayer, togglePrayer, deletePrayer,
      addJournal, deleteJournal, fetchChapter, getCachedChapter,
    ],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useStore must be used within StoreProvider");
  return ctx;
}
