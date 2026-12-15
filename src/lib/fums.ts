/**
 * API.Bible Fair Use Management System (FUMS) reporting.
 *
 * API.Bible requires every web app that displays its Scripture to report each
 * display with the fumsToken that came with the text. This loads the official
 * tracker once and queues reports until it's ready.
 * Docs: https://docs.api.bible/guides/fair-use
 */

const FUMS_SRC = "https://pkg.api.bible/fumsV3.min.js";

type FumsWindow = Window & {
  fumsData?: unknown[];
  fums?: (...args: unknown[]) => void;
};

function ensureFums(): ((...args: unknown[]) => void) | null {
  if (typeof window === "undefined") return null;
  const w = window as FumsWindow;
  w.fumsData = w.fumsData || [];
  w.fums =
    w.fums ||
    function (...args: unknown[]) {
      w.fumsData!.push(args);
    };
  if (!document.querySelector(`script[src="${FUMS_SRC}"]`)) {
    const s = document.createElement("script");
    s.src = FUMS_SRC;
    s.async = true;
    document.body.appendChild(s);
  }
  return w.fums;
}

/** Report that licensed Scripture carrying this token was shown to the user. */
export function trackFumsView(token: string | null | undefined) {
  if (!token) return;
  ensureFums()?.("trackView", token);
}
