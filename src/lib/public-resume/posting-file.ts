import "server-only";

import { unzipSync } from "fflate";

import { MAX_POSTING_CHARACTERS } from "@/lib/ai/tasks/prompt-parts";
import { type DocumentTextFailure, extractDocumentText, isZipBytes } from "@/lib/resume-text";

import { POSTING_TOO_LARGE_MESSAGE } from "./tailor";

// Uploaded job posting reader (#19): reuses Dossier's resume file parser
// (PDF, Word .docx, Markdown, plain text) with the public endpoint's 4 MB
// upload cap and strict 20,000-character limit (no silent truncation).

/** Max upload size (within Vercel's 4.5 MB request body limit). */
export const POSTING_UPLOAD_MAX_BYTES = 4 * 1024 * 1024;

export const POSTING_FILE_MESSAGES = {
  tooBig: "That file is over 4 MB. Upload a smaller PDF, Word (.docx), or text file.",
  wrongType: "Upload a PDF, Word (.docx), or plain text file.",
  unreadable: "That file couldn't be read. Try pasting the job posting instead.",
  empty: "There's no text in that file to read. Try pasting the job posting instead.",
  tooLarge: POSTING_TOO_LARGE_MESSAGE,
} as const;

const ALLOWED_EXTENSIONS = new Set([".pdf", ".docx", ".txt", ".md", ".markdown"]);
const ALLOWED_MIME_TYPES = new Set([
  "application/octet-stream",
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/plain",
  "text/markdown",
  "text/x-markdown",
]);

export type PostingFileResult =
  | { ok: true; text: string }
  | { ok: false; status: 400 | 413; error: string; kind?: "too-large" };

const DOCUMENT_ERRORS: Record<DocumentTextFailure, Extract<PostingFileResult, { ok: false }>> = {
  "too-big": { ok: false, status: 413, error: POSTING_FILE_MESSAGES.tooBig },
  "wrong-type": { ok: false, status: 400, error: POSTING_FILE_MESSAGES.wrongType },
  unreadable: { ok: false, status: 400, error: POSTING_FILE_MESSAGES.unreadable },
};

function extensionOf(filename: string | undefined): string | null {
  if (!filename) return null;
  const base = filename.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  // Ignore leading dotfiles or filenames without an extension.
  if (dot <= 0) return null;
  return base.slice(dot).toLowerCase();
}

/** Lowercased MIME type without parameters (e.g. `; charset=utf-8`). */
export function normalizedMime(mimeType: string | null | undefined): string {
  return (mimeType ?? "").split(";", 1)[0].trim().toLowerCase();
}

/**
 * Returns `true` only when the ZIP central directory parses cleanly without
 * `word/document.xml` (distinguishing valid `.zip`/`.xlsx`/`.jar` archives from
 * `.docx` without decompressing entries). Corrupt archives return `false` so
 * `extractDocumentText` reports `"unreadable"`.
 */
function isNonDocxZip(bytes: Uint8Array): boolean {
  let hasDocumentXml = false;
  try {
    unzipSync(bytes, {
      filter(file) {
        if (file.name === "word/document.xml") hasDocumentXml = true;
        return false;
      },
    });
    return !hasDocumentXml;
  } catch {
    return false;
  }
}

/** Extracts text from an uploaded job posting file, or returns the HTTP error to answer with. */
export async function extractPostingFromFile(
  bytes: Uint8Array,
  options?: { filename?: string; mimeType?: string },
): Promise<PostingFileResult> {
  if (bytes.length > POSTING_UPLOAD_MAX_BYTES) {
    return DOCUMENT_ERRORS["too-big"];
  }

  const ext = extensionOf(options?.filename);
  if (ext !== null && !ALLOWED_EXTENSIONS.has(ext)) {
    return { ok: false, status: 400, error: POSTING_FILE_MESSAGES.wrongType };
  }

  const mime = normalizedMime(options?.mimeType);
  if (mime !== "" && !ALLOWED_MIME_TYPES.has(mime)) {
    return { ok: false, status: 400, error: POSTING_FILE_MESSAGES.wrongType };
  }

  if (isZipBytes(bytes) && isNonDocxZip(bytes)) {
    return { ok: false, status: 400, error: POSTING_FILE_MESSAGES.wrongType };
  }

  const extracted = await extractDocumentText(bytes, { maxBytes: POSTING_UPLOAD_MAX_BYTES });
  if (!extracted.ok) {
    return DOCUMENT_ERRORS[extracted.reason];
  }

  if (extracted.text.length === 0) {
    return { ok: false, status: 400, error: POSTING_FILE_MESSAGES.empty };
  }

  if (extracted.text.length > MAX_POSTING_CHARACTERS) {
    return { ok: false, status: 400, error: POSTING_FILE_MESSAGES.tooLarge, kind: "too-large" };
  }

  return { ok: true, text: extracted.text };
}
