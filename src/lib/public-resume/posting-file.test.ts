import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { MAX_POSTING_CHARACTERS } from "@/lib/ai/tasks/prompt-parts";
import { docxWith, pdfWith } from "@/test/resume-files";

import {
  extractPostingFromFile,
  POSTING_FILE_MESSAGES,
  POSTING_UPLOAD_MAX_BYTES,
} from "./posting-file";

const POSTING_LINES = [
  "Senior Backend Engineer at Northwind",
  "5+ years TypeScript",
  "Kubernetes experience",
];

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const arbitraryZip = () => zipSync({ "notes.txt": strToU8("Senior Backend Engineer at Northwind") });

describe("extractPostingFromFile (#19)", () => {
  it("reads PDF, Word (.docx), plain text, and Markdown files", async () => {
    const pdf = await extractPostingFromFile(pdfWith(POSTING_LINES), {
      filename: "posting.pdf",
      mimeType: "application/pdf",
    });
    expect(pdf.ok).toBe(true);
    if (pdf.ok) {
      expect(pdf.text).toContain("Senior Backend Engineer at Northwind");
      expect(pdf.text).toContain("Kubernetes experience");
    }

    const docx = await extractPostingFromFile(docxWith(POSTING_LINES), {
      filename: "posting.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    expect(docx).toEqual({ ok: true, text: POSTING_LINES.join("\n\n") });

    const txt = await extractPostingFromFile(strToU8(POSTING_LINES.join("\n")), {
      filename: "posting.txt",
      mimeType: "text/plain; charset=utf-8",
    });
    expect(txt).toEqual({ ok: true, text: POSTING_LINES.join("\n") });

    const md = await extractPostingFromFile(strToU8("# Senior Backend Engineer\n\n* **TypeScript**\n* Kubernetes"), {
      filename: "posting.md",
      mimeType: "text/markdown",
    });
    expect(md).toEqual({ ok: true, text: "Senior Backend Engineer\n\n- TypeScript\n- Kubernetes" });

    const noExt = await extractPostingFromFile(strToU8(POSTING_LINES.join("\n")), {
      filename: "posting",
      mimeType: "application/octet-stream",
    });
    expect(noExt).toEqual({ ok: true, text: POSTING_LINES.join("\n") });
  });

  it("refuses files over 4 MB with 413", async () => {
    const oversized = new Uint8Array(POSTING_UPLOAD_MAX_BYTES + 1);
    expect(await extractPostingFromFile(oversized, { filename: "posting.pdf", mimeType: "application/pdf" })).toEqual({
      ok: false,
      status: 413,
      error: POSTING_FILE_MESSAGES.tooBig,
    });
  });

  it("refuses unsupported extensions, MIME types, images, RTF, and arbitrary ZIP archives with 400", async () => {
    const unsupported = [
      { bytes: PNG, options: { filename: "posting.png", mimeType: "image/png" } },
      { bytes: PNG, options: { filename: "posting.pdf", mimeType: "application/pdf" } },
      { bytes: PNG, options: { filename: "posting.txt", mimeType: "text/plain" } },
      { bytes: strToU8("{\\rtf1\\ansi Senior Backend Engineer"), options: { filename: "posting.rtf", mimeType: "application/rtf" } },
      { bytes: strToU8("{\\rtf1\\ansi Senior Backend Engineer"), options: { filename: "posting.txt", mimeType: "text/plain" } },
      { bytes: arbitraryZip(), options: { filename: "archive.zip", mimeType: "application/zip" } },
      { bytes: arbitraryZip(), options: { filename: "disguised.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" } },
      { bytes: arbitraryZip(), options: { filename: "no-extension" } },
      { bytes: strToU8("<html><body>Job</body></html>"), options: { filename: "posting.html", mimeType: "text/html" } },
      { bytes: strToU8("Senior Engineer"), options: { filename: "posting.doc", mimeType: "application/msword" } },
      { bytes: strToU8("Senior Engineer"), options: { filename: "posting.txt", mimeType: "image/jpeg" } },
    ];
    for (const item of unsupported) {
      expect(await extractPostingFromFile(item.bytes, item.options), JSON.stringify(item.options)).toEqual({
        ok: false,
        status: 400,
        error: POSTING_FILE_MESSAGES.wrongType,
      });
    }
  });

  it("refuses unreadable or corrupted PDF/Word files with 400", async () => {
    expect(
      await extractPostingFromFile(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), {
        filename: "broken.docx",
      }),
    ).toEqual({
      ok: false,
      status: 400,
      error: POSTING_FILE_MESSAGES.unreadable,
    });

    expect(
      await extractPostingFromFile(strToU8("%PDF-1.4\nnot a valid pdf"), {
        filename: "broken.pdf",
      }),
    ).toEqual({
      ok: false,
      status: 400,
      error: POSTING_FILE_MESSAGES.unreadable,
    });
  });

  it("refuses empty or whitespace-only files and text-less PDFs with 400", async () => {
    expect(await extractPostingFromFile(strToU8("   \n\t  "), { filename: "empty.txt" })).toEqual({
      ok: false,
      status: 400,
      error: POSTING_FILE_MESSAGES.empty,
    });

    expect(await extractPostingFromFile(pdfWith(["   "]), { filename: "blank.pdf" })).toEqual({
      ok: false,
      status: 400,
      error: POSTING_FILE_MESSAGES.empty,
    });
  });

  it("refuses extracted text longer than MAX_POSTING_CHARACTERS without silently truncating", async () => {
    const tooLongText = "a".repeat(MAX_POSTING_CHARACTERS + 1);
    expect(await extractPostingFromFile(strToU8(tooLongText), { filename: "long.txt" })).toEqual({
      ok: false,
      status: 400,
      error: POSTING_FILE_MESSAGES.tooLarge,
      kind: "too-large",
    });

    const tooLongDocx = docxWith(Array.from({ length: 450 }, (_, index) => `Requirement ${index} ${"x".repeat(50)}`));
    expect(await extractPostingFromFile(tooLongDocx, { filename: "long.docx" })).toEqual({
      ok: false,
      status: 400,
      error: POSTING_FILE_MESSAGES.tooLarge,
      kind: "too-large",
    });

    const exactLimit = "a".repeat(MAX_POSTING_CHARACTERS);
    expect(await extractPostingFromFile(strToU8(exactLimit), { filename: "exact.txt" })).toEqual({
      ok: true,
      text: exactLimit,
    });
  });
});
