// The Google Doc a pasted link points at (D1): only docs.google.com document
// links count, and the id in them is all the server ever uses from the link,
// so no other address is fetched.

const DOC_ID = /^[A-Za-z0-9_-]{10,}$/;

/** The id of the Google Doc a link points at, or null for any other link. */
export function docIdFromLink(link: string): string | null {
  const text = link.trim();
  if (!text) return null;
  let url: URL;
  try {
    // A link pasted without its scheme still counts; one with another scheme doesn't.
    url = new URL(text.includes("://") ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "docs.google.com" || url.username || url.password) return null;
  const match = /^\/document\/(?:u\/\d+\/)?d\/([^/]+)(?:\/|$)/.exec(url.pathname);
  const id = match ? decodeURIComponent(match[1]) : "";
  return DOC_ID.test(id) ? id : null;
}
