/** Postings longer than this are cut: nothing useful is that long, and prompts must fit local models. Its own file, so the embed script (which the browser builds for the preview) needn't pull in the prompts. */
export const MAX_POSTING_CHARACTERS = 20_000;
