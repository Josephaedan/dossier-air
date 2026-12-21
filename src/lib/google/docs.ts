import "server-only";

import { googleFetch } from "./account";
import { googleUrl } from "./endpoints";

// Reading a Google Doc for Resume import (D1): Drive exports it as plain text,
// through the Owner's own connection. The Doc's id comes from a link the
// Owner pasted (see doc-link.ts); nothing else is fetched.

/** The text of a Google Doc, as Drive exports it. Throws a GoogleError when it can't be read. */
export async function exportDocText(docId: string): Promise<string> {
  return googleFetch<string>("docs", googleUrl("www", `/drive/v3/files/${encodeURIComponent(docId)}/export?mimeType=text%2Fplain`), { as: "text" });
}
