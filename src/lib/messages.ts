/** User-facing messages shared by Server Actions, route handlers and the pages calling them. */
export const messages = {
  signedOut: "You've been signed out. Sign in again to continue.",
  notSetUp: "Dossier Air isn't set up yet. Open it in a browser to finish.",
  invalidInput: "Some details aren't valid. Check the highlighted fields.",
  unexpected: "Something went wrong on the server. Please try again.",
  siteNotAllowed: "This site isn't allowed to use this resume.",
  crossOrigin: "This request didn't come from Dossier Air's own pages, so it was blocked.",
  offline: "Couldn't reach Dossier Air. Check your connection and try again.",
} as const;
