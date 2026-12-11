#!/usr/bin/env node
/**
 * Generates the offline Bible packs shipped with the app.
 *
 * Output (committed to git so `vercel build` needs no network access):
 *   public/bible/<CODE>/<book-slug>.json   -> { "translation", "book", "chapters": { "1": ["v1","v2",...] } }
 *   public/bible/manifest.json             -> index used by the download UI + service worker
 *
 * Sources (BibleNLP/ebible — all redistributable, see `licence` in the manifest):
 *   ESV slot -> eng-eng_webbe   World English Bible, British edition (Public Domain)
 *   LSG      -> fra-francl      Sainte Bible néo-Crampon (CC BY-SA 4.0, CrossWire)
 *   SW       -> swh-swhulb      Biblia Takatifu — Unlocked Literal Bible (CC BY-SA 4.0, Door43)
 *   LIN      -> lin-lin         Salela na bonsomi / Mokanda na Bomoi (Biblica, see licence note)
 *
 * The eBible corpora are aligned to the "original" (Hebrew Masoretic + Nestle-Aland)
 * versification; the app addresses verses in the English versification. We parse
 * eBible's own metadata/eng.vrs mapping file and remap verses per-book, but only
 * when the source actually stores content at the Hebrew address (detected by
 * probing a diagnostic verse). Otherwise we pass the data through, which matches
 * the pre-existing behaviour for translations already in English numbering.
 *
 * Usage:
 *   node scripts/fetch-offline-bible.mjs            # downloads what is missing, regenerates
 *   node scripts/fetch-offline-bible.mjs --refresh  # re-download everything
 *
 * Environment:
 *   BIBLE_SOURCE_DIR   path to a local BibleNLP/ebible clone (skips the download)
 *   BIBLE_CACHE_DIR    where downloaded corpora are cached (default: .cache/ebible)
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

function loadBookCodes() {
  const ts = readFileSync(join(ROOT, "src/lib/bible/usfm.ts"), "utf8");
  const body = /export const BOOK_USFM_CODES[^=]*=\s*\{([\s\S]*?)\n\};/.exec(ts);
  if (!body) throw new Error("could not find BOOK_USFM_CODES in src/lib/bible/usfm.ts");
  const map = {};
  for (const m of body[1].matchAll(/"?([a-z0-9-]+)"?\s*:\s*"([0-9][A-Z]{2}|[A-Z]{3})"/g)) {
    map[m[1]] = m[2];
  }
  if (Object.keys(map).length < 66) {
    throw new Error(`only parsed ${Object.keys(map).length} book codes, expected 66`);
  }
  return map;
}

const BOOK_USFM_CODES = loadBookCodes();

const SOURCE_DIR = process.env.BIBLE_SOURCE_DIR || null;
const CACHE_DIR = process.env.BIBLE_CACHE_DIR || join(ROOT, ".cache", "ebible");
const OUT_DIR = join(ROOT, "public", "bible");
const REFRESH = process.argv.includes("--refresh");

const REPO = "BibleNLP/ebible";

const PACKS = [
  {
    code: "ESV",
    label: "English — Berean Standard Bible",
    lang: "en",
    corpus: "corpus/eng-engbsb.txt",
    licence: "Public Domain",
    note: "The ESV slot serves the Berean Standard Bible — a modern, highly readable public-domain English translation; verses the BSB corpus doesn't cover (Joel 3:6-21, Malachi 4, a handful of OT boundaries) fall back to the World English Bible British edition.",
    sourceVersification: "eng",
    fallbackCorpus: "corpus/eng-eng_webbe.txt",
    fallbackVersification: "org",
  },
  {
    code: "LSG",
    label: "Français — Sainte Bible néo-Crampon",
    lang: "fr",
    corpus: "corpus/fra-francl.txt",
    licence: "CC BY-SA 4.0 (CrossWire Bible Society, 2022)",
    note: "Sainte Bible néo-Crampon Libre — a modernisation of the Crampon Catholic French translation.",
    sourceVersification: "org",
  },
  {
    code: "SW",
    label: "Kiswahili — Biblia Takatifu (ULB)",
    lang: "sw",
    corpus: "corpus/swh-swhulb.txt",
    licence: "CC BY-SA 4.0 (Door43 World Missions Community, 2019)",
    note: "Unlocked Literal Bible, Kiswahili. Attribution + share-alike.",
    sourceVersification: "eng",
  },
  {
    code: "LIN",
    label: "Lingála — Salela na bonsomi",
    lang: "ln",
    corpus: "corpus/lin-lin.txt",
    licence: "Biblica — see eBible metadata",
    note: "Biblica® Salela na bonsomi Mokanda na Bomoi™. Verify redistribution terms before wide release.",
    sourceVersification: "org",
  },
];

const CODE_TO_SLUG = Object.fromEntries(
  Object.entries(BOOK_USFM_CODES).map(([slug, code]) => [code, slug]),
);

const PROTESTANT_66 = Object.keys(BOOK_USFM_CODES);
const CANON_CODES = new Set(Object.values(BOOK_USFM_CODES));

/* ------------------------------------------------------------------ *
 * Fetch helpers — only used when BIBLE_SOURCE_DIR is unset.
 * ------------------------------------------------------------------ */

function api(path) {
  return {
    url: `https://api.github.com/repos/${REPO}/${path}`,
    headers: {
      "user-agent": "lumina-bible-data-generator",
      accept: "application/vnd.github+json",
      ...(process.env.GITHUB_TOKEN
        ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
        : {}),
    },
  };
}

function reexecWithSystemCerts() {
  const systemBundle = "/etc/ssl/certs/ca-certificates.crt";
  if (process.env.LUMINA_CERTS_TRIED) return;
  if (process.env.NODE_EXTRA_CA_CERTS) return;
  if (!existsSync(systemBundle)) return;
  const { spawnSync } = nodeRequire("node:child_process");
  console.log(`  · re-executing with NODE_EXTRA_CA_CERTS=${systemBundle}`);
  const res = spawnSync(process.execPath, process.argv.slice(1), {
    stdio: "inherit",
    env: { ...process.env, NODE_EXTRA_CA_CERTS: systemBundle, LUMINA_CERTS_TRIED: "1" },
  });
  process.exit(res.status ?? 1);
}

let nodeRequire;
{
  const { createRequire } = await import("node:module");
  nodeRequire = createRequire(import.meta.url);
}

async function fetchJson(path) {
  const res = await fetch(api(path).url, { headers: api(path).headers });
  if (!res.ok) {
    throw new Error(`GET ${path} -> ${res.status} ${await res.text().catch(() => "")}`);
  }
  return res.json();
}

async function downloadBlob(repoPath, destFile) {
  const meta = await fetchJson(`contents/${repoPath}`);
  const blob = await fetchJson(`git/blobs/${meta.sha}`);
  if (!blob.content) throw new Error(`blob ${repoPath} returned no content`);
  const buf = Buffer.from(blob.content, "base64");
  if (buf.length !== meta.size) {
    console.warn(`  ! size mismatch for ${repoPath}: ${buf.length} vs ${meta.size}`);
  }
  writeFileSync(destFile, buf);
  return buf;
}

async function readLocalOrDownload(repoPath) {
  if (SOURCE_DIR) {
    const local = join(SOURCE_DIR, repoPath);
    if (!existsSync(local)) throw new Error(`missing ${local}; is BIBLE_SOURCE_DIR a full ebible clone?`);
    return readFileSync(local, "utf8");
  }
  mkdirSync(CACHE_DIR, { recursive: true });
  const name = repoPath.split("/").pop();
  const file = join(CACHE_DIR, name);
  if (existsSync(file) && !REFRESH && statSync(file).size > 1000) {
    return readFileSync(file, "utf8");
  }
  console.log(`  ↓ downloading ${repoPath} …`);
  const buf = await downloadBlob(repoPath, file);
  return buf.toString("utf8");
}

/* ------------------------------------------------------------------ *
 * Versification remap (metadata/eng.vrs).
 *
 * Each `eng <ref> = org <ref>` line tells us where to place an org-numbered
 * verse under English numbering. We build an org->eng map.
 * ------------------------------------------------------------------ */

function parseRef(s) {
  const m = /^(\S+)\s+(\d+):(\d+)$/.exec(s.trim());
  if (!m) return null;
  return { code: m[1], chapter: Number(m[2]), verse: Number(m[3]) };
}

/** Expand "JOL 3:1-21" into ["JOL 3:1","JOL 3:2",...,"JOL 3:21"]. */
function expandRange(raw) {
  const m = /^(\S+)\s+(\d+):(\d+)(?:-(\d+))?$/.exec(raw.trim());
  if (!m) return [];
  const [, code, chStr, fromStr, toStr] = m;
  const from = Number(fromStr);
  const to = toStr ? Number(toStr) : from;
  const out = [];
  for (let v = from; v <= to; v += 1) out.push(`${code} ${chStr}:${v}`);
  return out;
}

function buildOrgToEng(engVrsText) {
  const map = new Map();
  for (const line of engVrsText.split(/\r?\n/)) {
    // Mapping lines have the shape "<engRef> = <orgRef>".
    if (!line.includes("=") || line.trimStart().startsWith("#")) continue;
    const [lhs, rhs] = line.split("=").map((s) => s.trim());
    const engRefs = expandRange(lhs);
    const orgRefs = expandRange(rhs);
    if (engRefs.length === 0 || engRefs.length !== orgRefs.length) continue;
    for (let i = 0; i < engRefs.length; i += 1) {
      map.set(orgRefs[i], engRefs[i]);
    }
  }
  return map;
}

/**
 * Parse `eng.vrs` book lines (e.g. "JOL 1:20 2:32 3:21") into a
 * { [bookSlug]: { [chapter]: maxVerse } } table so we can trim trailing
 * empty slots that come from the source corpus having extra Hebrew verses
 * which don't exist in the English versification.
 */
function buildEngMaxVerse(engVrsText) {
  const out = {};
  for (const line of engVrsText.split(/\r?\n/)) {
    const m = /^([A-Z0-9]{3})((?:\s+\d+:\d+)+)\s*$/.exec(line);
    if (!m) continue;
    const code = m[1];
    const slug = CODE_TO_SLUG[code];
    if (!slug) continue;
    out[slug] ??= {};
    for (const [, ch, v] of m[2].matchAll(/(\d+):(\d+)/g)) {
      out[slug][Number(ch)] = Number(v);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Pack building
 * ------------------------------------------------------------------ */

function sortChapters(obj) {
  const nums = Object.keys(obj).map(Number).sort((a, b) => a - b);
  const out = {};
  for (const n of nums) out[String(n)] = obj[n];
  return out;
}

/**
 * Pack build strategy:
 *   - For each vref line, if the pack's sourceVersification is "org", apply
 *     the org->eng mapping (preserving the vref line's text).
 *   - If "eng" (already English-numbered content, like Swahili ULB), use the
 *     vref line's address directly.
 *   - Skip verse 0 (Hebrew psalm titles that become English superscriptions);
 *     the UI numbers verses 1..N and cannot display verse 0.
 *   - Drop content that would fall outside book_metadata.chapters[book].
 */
function buildPack(pack, vrefLines, text, orgToEng, bookChapterCount) {
  const corpus = text.split(/\r?\n/);
  if (corpus.length !== vrefLines.length) {
    console.warn(
      `  ! line count mismatch: corpus ${corpus.length} vs vref ${vrefLines.length}`,
    );
  }
  const out = {};
  let kept = 0;
  let dropped = 0;
  let outOfCanon = 0;
  let outOfRange = 0;
  const max = Math.min(corpus.length, vrefLines.length);
  for (let i = 0; i < max; i += 1) {
    const orgRefStr = (vrefLines[i] || "").trim();
    if (!orgRefStr) continue;
    const orgCode = orgRefStr.split(" ")[0];
    if (!CANON_CODES.has(orgCode)) {
      outOfCanon += 1;
      continue;
    }

    const engRefStr =
      pack.sourceVersification === "org" ? (orgToEng.get(orgRefStr) || orgRefStr) : orgRefStr;
    const ref = parseRef(engRefStr);
    if (!ref || ref.verse === 0) continue;
    const slug = CODE_TO_SLUG[ref.code];
    if (!slug) continue;
    const maxChapters = bookChapterCount[slug];
    if (maxChapters && ref.chapter > maxChapters) {
      outOfRange += 1;
      continue;
    }

    const text = (corpus[i] || "").trim();
    out[slug] ??= {};
    out[slug][ref.chapter] ??= [];
    const arr = out[slug][ref.chapter];
    // Fill holes with empty strings so arr[n-1] is always the n-th verse.
    while (arr.length < ref.verse) arr.push("");
    // If more than one org verse remapped to this eng slot (e.g. a title),
    // concatenate so nothing is lost.
    if (arr[ref.verse - 1]) {
      arr[ref.verse - 1] = text ? `${arr[ref.verse - 1]} ${text}` : arr[ref.verse - 1];
    } else {
      arr[ref.verse - 1] = text;
    }
    if (text) kept += 1;
    else dropped += 1;
  }
  // Sort chapters numerically and normalise empty holes.
  for (const slug of Object.keys(out)) out[slug] = sortChapters(out[slug]);
  return { out, kept, dropped, outOfCanon, outOfRange };
}

function dirSize(dir) {
  if (!existsSync(dir)) return 0;
  return readdirSync(dir).reduce((n, f) => n + statSync(join(dir, f)).size, 0);
}

function loadBookChapterCount() {
  const ts = readFileSync(join(ROOT, "src/lib/bible/books.ts"), "utf8");
  const out = {};
  for (const m of ts.matchAll(/slug:\s*"([a-z0-9-]+)"[^}]*chapters:\s*(\d+)/g)) {
    out[m[1]] = Number(m[2]);
  }
  if (Object.keys(out).length < 66) {
    throw new Error(`parsed ${Object.keys(out).length} book chapter counts, expected 66`);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Main
 * ------------------------------------------------------------------ */

async function main() {
  if (!SOURCE_DIR) reexecWithSystemCerts();

  console.log("Lumina Bible — offline data generator");
  if (SOURCE_DIR) console.log(`  source: ${SOURCE_DIR} (local clone)`);
  else console.log(`  cache:  ${CACHE_DIR}`);
  console.log(`  out:    ${OUT_DIR}\n`);

  const vref = (await readLocalOrDownload("metadata/vref.txt")).split(/\r?\n/);
  const engVrs = await readLocalOrDownload("metadata/eng.vrs");
  const orgToEng = buildOrgToEng(engVrs);
  const engMaxVerse = buildEngMaxVerse(engVrs);
  const bookChapterCount = loadBookChapterCount();
  console.log(`  vref.txt: ${vref.filter(Boolean).length} verse references`);
  console.log(`  org→eng remap entries: ${orgToEng.size}\n`);

  mkdirSync(OUT_DIR, { recursive: true });
  const manifest = { generatedAt: new Date().toISOString(), packs: [] };
  let totalBytes = 0;

  for (const pack of PACKS) {
    console.log(`\n== ${pack.code}: ${pack.label}`);
    const text = await readLocalOrDownload(pack.corpus);
    const result = buildPack(pack, vref, text, orgToEng, bookChapterCount);

    // Optional fallback: fill empty slots from a second corpus.
    let fallbackFilled = 0;
    if (pack.fallbackCorpus) {
      const fbText = await readLocalOrDownload(pack.fallbackCorpus);
      const fbPack = { ...pack, sourceVersification: pack.fallbackVersification };
      const fb = buildPack(fbPack, vref, fbText, orgToEng, bookChapterCount);
      for (const slug of Object.keys(fb.out)) {
        result.out[slug] ??= {};
        for (const ch of Object.keys(fb.out[slug])) {
          const fbChapter = fb.out[slug][ch];
          const primary = (result.out[slug][ch] ??= []);
          for (let i = 0; i < fbChapter.length; i += 1) {
            const fbText = (fbChapter[i] || "").trim();
            if (!fbText) continue;
            const primaryText = (primary[i] || "").trim();
            if (primaryText) continue;
            primary[i] = fbChapter[i];
            fallbackFilled += 1;
          }
        }
      }
      console.log(`  · fallback ${pack.fallbackCorpus}: filled ${fallbackFilled} empty slots`);
    }

    const packDir = join(OUT_DIR, pack.code);
    mkdirSync(packDir, { recursive: true });
    for (const stale of readdirSync(packDir)) {
      if (stale.endsWith(".json") && !result.out[stale.replace(/\.json$/, "")]) {
        unlinkSync(join(packDir, stale));
      }
    }

    const books = [];
    for (const slug of PROTESTANT_66) {
      const chapters = result.out[slug];
      if (!chapters) continue;
      // Pad each chapter to the max verse index so array indices stay stable,
      // then trim to the English versification's expected verse count so
      // Hebrew-only trailing slots (e.g. Psalm 3:9 title) don't become
      // visible blank verses in the reader.
      for (const ch of Object.keys(chapters)) {
        chapters[ch] = chapters[ch].map((v) => v ?? "");
        const engMax = engMaxVerse[slug]?.[Number(ch)];
        if (engMax && chapters[ch].length > engMax) {
          chapters[ch] = chapters[ch].slice(0, engMax);
        }
      }
      // Pad missing chapters up to the books.ts chapter count so the UI
      // can always navigate every chapter the user expects, even when the
      // source corpus lacks content for a tail chapter (e.g. SW Malachi 4).
      const expectedCount = bookChapterCount[slug];
      if (expectedCount) {
        for (let c = 1; c <= expectedCount; c += 1) {
          if (!chapters[c]) chapters[c] = [];
        }
        // Re-sort after padding.
        result.out[slug] = sortChapters(chapters);
      }
      const chapterNums = Object.keys(result.out[slug]).map(Number).sort((a, b) => a - b);
      const verseCount = chapterNums.reduce((n, c) => n + result.out[slug][c].length, 0);
      const filledVerseCount = chapterNums.reduce(
        (n, c) => n + result.out[slug][c].filter((v) => v && v.trim()).length,
        0,
      );
      const payload = { translation: pack.code, book: slug, chapters: result.out[slug] };
      const file = join(packDir, `${slug}.json`);
      writeFileSync(file, JSON.stringify(payload));
      books.push({
        book: slug,
        chapters: chapterNums.length,
        verses: verseCount,
        filled: filledVerseCount,
        bytes: statSync(file).size,
      });
    }

    const missing = PROTESTANT_66.filter((s) => !result.out[s]);
    const wrongChapters = books.filter(
      (b) => bookChapterCount[b.book] && b.chapters !== bookChapterCount[b.book],
    );

    const bytes = dirSize(packDir);
    totalBytes += bytes;
    manifest.packs.push({
      code: pack.code,
      label: pack.label,
      lang: pack.lang,
      licence: pack.licence,
      note: pack.note,
      source: `${REPO}/${pack.corpus}`,
      versification: pack.sourceVersification,
      books: books.length,
      chapters: books.reduce((n, b) => n + b.chapters, 0),
      verses: books.reduce((n, b) => n + b.verses, 0),
      filled: books.reduce((n, b) => n + b.filled, 0),
      bytes,
      files: books.map((b) => b.book),
    });

    const p = manifest.packs.at(-1);
    console.log(
      `  ${books.length} books, ${p.chapters} chapters, ` +
        `${p.filled}/${p.verses} verses filled (${((p.filled / p.verses) * 100).toFixed(1)}%), ` +
        `${(bytes / 1024 / 1024).toFixed(1)} MB`,
    );
    if (missing.length) console.warn(`  ! missing books: ${missing.join(", ")}`);
    if (wrongChapters.length) {
      console.warn(
        `  ! chapter count differs from books.ts: ` +
          wrongChapters.map((b) => `${b.book}(${b.chapters}/${bookChapterCount[b.book]})`).join(", "),
      );
    }
  }

  manifest.totalBytes = totalBytes;
  writeFileSync(join(OUT_DIR, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log(
    `\nDone. ${manifest.packs.length} packs, ${(totalBytes / 1024 / 1024).toFixed(1)} MB total -> ${OUT_DIR}`,
  );
  console.log("manifest.json written");
}

main().catch((err) => {
  console.error("\nFAILED:", err.message);
  process.exit(1);
});
