// Who may frame the Public resume's PDFs (#21). Every response denies framing
// (X-Frame-Options in next.config.ts, frame-ancestors 'none' on pages), but
// the two PDF addresses, /api/public/resume and /api/public/tailor/[id], may
// be shown in an iframe by the Owner's own pages and Allowed sites, so the
// widget can preview a PDF in place. Nothing else becomes frameable.

/** A site as a CSP host source: scheme, host (or a bracketed IPv6 address) and port; no wildcard, path or anything else. */
const ORIGIN = /^https?:\/\/(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i;

/**
 * The Content-Security-Policy a PDF address sends: it may be framed by the
 * deployment itself and by `origins`, the Owner's Allowed sites. They were
 * checked when saved, but are checked again here, so a value that isn't a
 * plain origin can never add a source or a directive.
 */
export function frameAncestorsPolicy(origins: readonly string[]): string {
  const sites = [...new Set(origins.filter((origin) => ORIGIN.test(origin)))];
  return ["frame-ancestors", "'self'", ...sites].join(" ");
}
