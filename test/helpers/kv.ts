/** A small in-memory stand-in for a Workers KV namespace, enough for the OAuth provider. */
export function memoryKv(): KVNamespace {
  const store = new Map<string, { value: string; metadata?: unknown; expires?: number }>();
  const live = (key: string) => {
    const entry = store.get(key);
    if (entry?.expires && entry.expires < Date.now()) {
      store.delete(key);
      return undefined;
    }
    return entry;
  };
  const kv = {
    async get(key: string, opts?: unknown) {
      const entry = live(key);
      if (!entry) return null;
      const type = typeof opts === "string" ? opts : (opts as { type?: string } | undefined)?.type;
      return type === "json" ? JSON.parse(entry.value) : entry.value;
    },
    async getWithMetadata(key: string, opts?: unknown) {
      const entry = live(key);
      return { value: entry ? await kv.get(key, opts) : null, metadata: entry?.metadata ?? null };
    },
    async put(key: string, value: string, opts?: { expirationTtl?: number; expiration?: number; metadata?: unknown }) {
      const expires = opts?.expirationTtl
        ? Date.now() + opts.expirationTtl * 1000
        : opts?.expiration
          ? opts.expiration * 1000
          : undefined;
      store.set(key, { value: typeof value === "string" ? value : JSON.stringify(value), metadata: opts?.metadata, expires });
    },
    async delete(key: string) {
      store.delete(key);
    },
    async list(opts?: { prefix?: string; limit?: number; cursor?: string }) {
      const names = [...store.keys()].filter((k) => live(k) && k.startsWith(opts?.prefix ?? "")).sort();
      const start = opts?.cursor ? Number(opts.cursor) : 0;
      const limit = opts?.limit ?? 1000;
      const page = names.slice(start, start + limit);
      const done = start + limit >= names.length;
      return {
        keys: page.map((name) => ({ name, metadata: store.get(name)?.metadata })),
        list_complete: done,
        ...(done ? {} : { cursor: String(start + limit) }),
        cacheStatus: null,
      };
    },
  };
  return kv as unknown as KVNamespace;
}
