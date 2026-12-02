/**
 * Email subjects and Unicode.
 *
 * A mail header may only carry plain ASCII. Anything else (an en dash, a curly apostrophe, é)
 * has to be wrapped as an RFC 2047 "encoded word" (`=?UTF-8?B?...?=`). A subject written into
 * the header as raw UTF-8 is read by receivers, Gmail included, as an old Western charset, so
 * "2026–27" turns into "2026â€“27". Client-safe: no Node-only APIs.
 */

const ASCII_PRINTABLE = /^[\x20-\x7e]*$/;
/** Longest chunk of UTF-8 bytes per encoded word, so each word stays under the 75-character limit. */
const MAX_WORD_BYTES = 45;

function utf8Base64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** Subject (or any unstructured header value) as it must be written into the raw message. */
export function encodeMimeHeader(value: string): string {
  // A newline in a header value would let the text inject further headers.
  const clean = (value || "").replace(/[\r\n]+/g, " ");
  if (ASCII_PRINTABLE.test(clean)) return clean;

  const words: string[] = [];
  let chunk = "";
  let chunkBytes = 0;
  const enc = new TextEncoder();
  // Split on whole characters: never cut a multi-byte character (or an emoji) in half.
  for (const ch of clean) {
    const n = enc.encode(ch).length;
    if (chunkBytes + n > MAX_WORD_BYTES && chunk) {
      words.push(chunk);
      chunk = "";
      chunkBytes = 0;
    }
    chunk += ch;
    chunkBytes += n;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${utf8Base64(w)}?=`).join("\r\n ");
}

let cp1252ToByte: Map<string, number> | null = null;

/** Windows-1252 characters for bytes 0x80–0x9F (0x81, 0x8D, 0x8F, 0x90, 0x9D are unassigned: U+00xx). */
const CP1252_HIGH =
  "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f" +
  "\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";

// Written out rather than read from TextDecoder("windows-1252"): some runtimes treat that label as Latin-1.
function reverseCp1252(): Map<string, number> {
  if (cp1252ToByte) return cp1252ToByte;
  const m = new Map<string, number>();
  for (let b = 0; b < 256; b++) m.set(b >= 0x80 && b <= 0x9f ? CP1252_HIGH[b - 0x80] : String.fromCharCode(b), b);
  // Some layers of garbling come out as invisible C1 control characters (Latin-1 style) instead of the
  // Windows-1252 symbols above; the same byte either way.
  for (let b = 0x80; b <= 0x9f; b++) m.set(String.fromCharCode(b), b);
  cp1252ToByte = m;
  return m;
}

/**
 * Undo "UTF-8 read as Windows-1252" (â€“ → –, Ã© → é) in a subject we already have.
 *
 * Mail sent by older versions of this app carries such subjects, and replies copied them forward.
 * Only a string that converts back into valid UTF-8 is changed, so ordinary text, including a
 * real "é", is left alone. Runs repeatedly (a long reply thread can be garbled a dozen times) because a reply can be garbled repeatedly.
 */
export function repairMojibake(input: string): string {
  let s = input || "";
  const map = reverseCp1252();
  for (let i = 0; i < 20; i++) {
    // UTF-8 lead bytes C2–F4 are the characters Â…ô, so a garbled string has at least one.
    if (!/[Â-ô]/.test(s)) break;
    const bytes: number[] = [];
    let ok = true;
    for (const ch of s) {
      const b = map.get(ch);
      if (b === undefined) {
        ok = false; // a character Windows-1252 can't hold: this text was never garbled that way
        break;
      }
      bytes.push(b);
    }
    if (!ok) break;
    let out: string;
    try {
      out = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes));
    } catch {
      break;
    }
    if (out === s) break;
    s = out;
  }
  return s;
}
