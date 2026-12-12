"use client";

/**
 * First-page thumbnail of a PDF, for the attachment cards (Gmail shows the same).
 *
 * pdf.js is loaded on first use, so mail pages that never show a PDF don't download it. The
 * result is a small PNG data URL, remembered per attachment URL for the life of the tab: opening
 * the same message again, or the same PDF showing in two cards, doesn't fetch or render it twice
 * (each fetch is a Gmail attachments.get, 5 quota units). A PDF that can't be rendered
 * (password-protected, corrupt, too large) resolves to null and the card keeps its icon.
 */

/** Skip very large files: the whole PDF is downloaded to draw one page. */
const MAX_PDF_BYTES = 15 * 1024 * 1024;
/** Rendered width in pixels. Cards are about 200 CSS px wide; this keeps text legible on 2x screens. */
const THUMB_WIDTH = 400;

const cache = new Map<string, Promise<string | null>>();

export function pdfFirstPageThumbnail(url: string): Promise<string | null> {
  let hit = cache.get(url);
  if (!hit) {
    hit = render(url).catch(() => null);
    cache.set(url, hit);
    // A failure may be temporary (offline, Gmail throttled): let a later mount try again.
    hit.then((r) => {
      if (r === null) cache.delete(url);
    });
  }
  return hit;
}

async function render(url: string): Promise<string | null> {
  const res = await fetch(url);
  if (!res.ok) return null;
  const length = Number(res.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_PDF_BYTES) return null;
  const data = new Uint8Array(await res.arrayBuffer());
  if (data.byteLength > MAX_PDF_BYTES) return null;

  const pdfjs = await import("pdfjs-dist");
  if (!pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  }

  const doc = await pdfjs.getDocument({ data }).promise;
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: THUMB_WIDTH / base.width });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    await page.render({ canvasContext: ctx, viewport }).promise;
    return canvas.toDataURL("image/png");
  } finally {
    void doc.destroy();
  }
}
