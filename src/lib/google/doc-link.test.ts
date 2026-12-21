import { describe, expect, it } from "vitest";

import { docIdFromLink } from "./doc-link";

const ID = "1AbC_def-GHI2345jklMNOP6789qrstUVWX";

describe("docIdFromLink (D1)", () => {
  it.each([
    [`https://docs.google.com/document/d/${ID}/edit`],
    [`https://docs.google.com/document/d/${ID}/edit?usp=sharing`],
    [`https://docs.google.com/document/d/${ID}`],
    [`https://docs.google.com/document/u/1/d/${ID}/edit`],
    [`docs.google.com/document/d/${ID}/edit`],
    [`  https://docs.google.com/document/d/${ID}/edit  `],
  ])("reads the Doc id from %s", (link) => {
    expect(docIdFromLink(link)).toBe(ID);
  });

  it.each([
    ["an empty link", ""],
    ["a link that isn't a Google Doc", "https://example.com/resume.pdf"],
    ["a Google Sheet", `https://docs.google.com/spreadsheets/d/${ID}/edit`],
    ["a Google Slides deck", `https://docs.google.com/presentation/d/${ID}/edit`],
    ["a Drive file that isn't a Doc", `https://drive.google.com/file/d/${ID}/view`],
    ["a look-alike host", `https://docs.google.com.evil.example/document/d/${ID}/edit`],
    ["a Doc link over plain http", `http://docs.google.com/document/d/${ID}/edit`],
    ["a link with no id", "https://docs.google.com/document/"],
    ["an id with characters Google never uses", "https://docs.google.com/document/d/abc%2F..%2Fsecret/edit"],
    ["text that isn't a link", "my resume"],
  ])("refuses %s", (_, link) => {
    expect(docIdFromLink(link)).toBeNull();
  });
});
