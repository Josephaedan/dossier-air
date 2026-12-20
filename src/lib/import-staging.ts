// An import too big for a request body goes to the private Blob store first
// (A9), under imports/, and is read from there by its path. Pathnames are
// checked here, so a request can name nothing but a staged import.

/** Where staged imports wait, in the Blob store. */
export const STAGED_IMPORT_PREFIX = "imports/";

/** The most a staged import may be. */
export const STAGED_IMPORT_MAX_BYTES = 100 * 1024 * 1024;

const STAGED_IMPORT = /^imports\/[\w-]+\.json$/;

/** The path a file is staged at, for a new id. */
export const stagedImportPath = (id: string) => `${STAGED_IMPORT_PREFIX}${id}.json`;

/** Whether a path is one a staged import can have. */
export const isStagedImport = (pathname: string) => STAGED_IMPORT.test(pathname);
