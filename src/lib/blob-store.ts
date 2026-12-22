import "server-only";

import { BlobNotFoundError, del, get, head, list, put } from "@vercel/blob";

// Files that outlive a request (ADR-0008) live in a private Blob store. The
// app only talks to this interface, so tests can put a fake in its place.

export type StoredFile = { pathname: string; uploadedAt: Date };

export interface BlobStore {
  put(pathname: string, body: string | Uint8Array, options?: { contentType?: string }): Promise<void>;
  /** The file's bytes, or null when there's no such file. */
  get(pathname: string): Promise<Uint8Array | null>;
  /** Every file whose pathname starts with `prefix`. */
  list(prefix: string): Promise<StoredFile[]>;
  del(pathname: string): Promise<void>;
  /** Removes every file whose pathname starts with `prefix`. */
  deleteAll(prefix: string): Promise<void>;
}

/** The private Vercel Blob store, read and written with BLOB_READ_WRITE_TOKEN. */
export const vercelBlobStore: BlobStore = {
  async put(pathname, body, { contentType = "application/octet-stream" } = {}) {
    const data = typeof body === "string" ? body : Buffer.from(body);
    await put(pathname, data, { access: "private", contentType, addRandomSuffix: false, allowOverwrite: true });
  },
  async get(pathname) {
    // A private file is read from the URL its metadata gives, not from its pathname.
    let url: string;
    try {
      url = (await head(pathname)).url;
    } catch (error) {
      if (error instanceof BlobNotFoundError) return null;
      throw error;
    }
    const result = await get(url, { access: "private", useCache: false });
    if (!result || result.statusCode !== 200) return null;
    return new Uint8Array(await new Response(result.stream).arrayBuffer());
  },
  async list(prefix) {
    const files: StoredFile[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ prefix, cursor });
      files.push(...page.blobs.map(({ pathname, uploadedAt }) => ({ pathname, uploadedAt })));
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return files;
  },
  async del(pathname) {
    await del(pathname);
  },
  async deleteAll(prefix) {
    const files = await this.list(prefix);
    if (files.length > 0) await del(files.map(({ pathname }) => pathname));
  },
};

/** The store the app reads and writes. */
export function blobStore(): BlobStore {
  return vercelBlobStore;
}

/**
 * Whether a store is connected at all: a read-write token, or the store ID
 * that OIDC auth needs. Without either there are no files to delete. A store
 * that is configured but fails is an error, not a missing store.
 */
export function blobStoreConfigured(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
}
