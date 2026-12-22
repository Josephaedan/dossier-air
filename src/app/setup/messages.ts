export const SIGN_IN_PASSWORD_MIN_LENGTH = 12;

/** What onboarding says, shared by its forms and actions. */
export const setupMessages = {
  wrongPassword: "That's not the temporary password from Vercel's deploy page. Try again.",
  paused: "Too many wrong tries. Wait 15 minutes, then try again.",
  expired: "This page has been open for too long. Reload it and enter the temporary password again.",
  alreadyDone: "Dossier Air is already set up. Reload the page to sign in.",
  storageError: "Dossier Air can't reach its file storage right now. Try again in a minute.",
  databaseFailed: "The database answered, but its tables couldn't be created. Nothing was saved, so you can try again. The reason is in the deployment's logs on Vercel.",
  samePassword: "Choose a different password from the temporary one.",
  shortPassword: `Use at least ${SIGN_IN_PASSWORD_MIN_LENGTH} characters.`,
  differentPasswords: "The two passwords aren't the same.",
};
