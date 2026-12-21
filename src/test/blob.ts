import type { BlobStore, StoredFile } from "@/lib/blob-store";

/** An in-memory stand-in for the private Blob store, for tests. */
export class MemoryBlobStore implements BlobStore {
  private files = new Map<string, { body: Uint8Array; uploadedAt: Date; contentType?: string }>();
  private failure: Error | null = null;

  /** Makes the next write fail with `error`. */
  failNextWrite(error: Error) {
    this.failure = error;
  }

  async put(pathname: string, body: string | Uint8Array, options?: { contentType?: string }) {
    if (this.failure) {
      const error = this.failure;
      this.failure = null;
      throw error;
    }
    this.files.set(pathname, { body: typeof body === "string" ? new TextEncoder().encode(body) : body, uploadedAt: new Date(), contentType: options?.contentType });
  }

  async get(pathname: string) {
    return this.files.get(pathname)?.body ?? null;
  }

  async list(prefix: string): Promise<StoredFile[]> {
    return [...this.files.entries()]
      .filter(([pathname]) => pathname.startsWith(prefix))
      .map(([pathname, file]) => ({ pathname, uploadedAt: file.uploadedAt }));
  }

  async del(pathname: string) {
    this.files.delete(pathname);
  }

  async deleteAll(prefix: string) {
    for (const pathname of [...this.files.keys()]) if (pathname.startsWith(prefix)) this.files.delete(pathname);
  }

  /** The files, by pathname, for assertions. */
  pathnames(prefix = ""): string[] {
    return [...this.files.keys()].filter((pathname) => pathname.startsWith(prefix)).sort();
  }

  /** Back-dates a file, as a test of age needs. */
  setUploadedAt(pathname: string, uploadedAt: Date) {
    const file = this.files.get(pathname);
    if (file) file.uploadedAt = uploadedAt;
  }

  clear() {
    this.files.clear();
    this.failure = null;
  }
}

export const testBlobStore = new MemoryBlobStore();
