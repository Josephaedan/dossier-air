import { beforeEach, describe, expect, it } from "vitest";

import { testBlobStore } from "@/test/blob";

import { HOLD_MS, heldPdf, holdPdf, pdfDownload } from "./downloads";

const pdf = new Uint8Array([37, 80, 68, 70]);

beforeEach(() => {
  testBlobStore.clear();
});

describe("held PDFs", () => {
  it("keeps a rendered PDF for its download, more than once, until it expires", async () => {
    const id = await holdPdf(pdf, "Jane – Resume.pdf");
    expect(await heldPdf(id)).toEqual({ pdf, fileName: "Jane – Resume.pdf" });
    expect(await heldPdf(id)).not.toBeNull();
    expect(await heldPdf(id, Date.now() + HOLD_MS)).toBeNull();
  });

  it("keeps the PDF in the private Blob store, so any instance of the app can serve it", async () => {
    await holdPdf(pdf, "Jane – Resume.pdf");
    expect(testBlobStore.pathnames("held-pdfs/")).toHaveLength(1);
  });

  it("removes the held PDFs that have expired when another one is held", async () => {
    const old = await holdPdf(pdf, "old.pdf");
    testBlobStore.setUploadedAt(`held-pdfs/${old}/old.pdf`, new Date(Date.now() - HOLD_MS - 1_000));
    const fresh = await holdPdf(pdf, "new.pdf");
    expect(testBlobStore.pathnames("held-pdfs/")).toEqual([`held-pdfs/${fresh}/new.pdf`]);
  });

  it("answers nothing for an id that isn't one, rather than listing every held PDF", async () => {
    await holdPdf(pdf, "Jane – Resume.pdf");
    expect(await heldPdf("")).toBeNull();
    expect(await heldPdf("../downloads/x")).toBeNull();
  });

  it("answers with the PDF as a named download", async () => {
    const response = pdfDownload(pdf, "Jane – Resume.pdf");
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("content-disposition")).toContain("filename*=UTF-8''Jane%20%E2%80%93%20Resume.pdf");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(pdf);
  });
});
