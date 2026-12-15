/**
 * The OAuth provider keeps clients, grants and tokens in a Workers KV-style
 * namespace. On Vercel that store is Redis (Upstash, from the Vercel
 * Marketplace); this adapter gives the provider the KV calls it uses.
 */

/** The Redis commands the adapter needs, as @upstash/redis provides them. */
export interface RedisLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, opts?: { ex?: number; exat?: number }): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  mget(...keys: string[]): Promise<(string | null)[]>;
  scan(cursor: string | number, opts: { match: string; count?: number }): Promise<[string | number, string[]]>;
}

interface Entry {
  v: string;
  m?: unknown;
}

export class StoreNotConfiguredError extends Error {
  constructor() {
    super("Sign-in storage is not set up. Add a Redis store to the Vercel project.");
    this.name = "StoreNotConfiguredError";
  }
}

const decode = (raw: string | null): Entry | null => {
  if (raw === null || raw === undefined) return null;
  try {
    return JSON.parse(raw) as Entry;
  } catch {
    return null;
  }
};

/** Escape Redis glob characters so a key prefix matches literally. */
const globEscape = (s: string) => s.replace(/[*?[\]\\]/g, "\\$&");

/**
 * Build a KV namespace on top of Redis. Every key is stored under `prefix` so the
 * server can share a Redis database. With no client, reads come back empty and
 * writes throw StoreNotConfiguredError, so header-token use still works.
 */
export function redisKv(redis: RedisLike | undefined, prefix = "roamify-mcp:"): KVNamespace {
  const full = (key: string) => prefix + key;

  const read = async (key: string, opts?: unknown) => {
    if (!redis) return { entry: null as Entry | null, type: undefined as string | undefined };
    const type = typeof opts === "string" ? opts : (opts as { type?: string } | undefined)?.type;
    return { entry: decode(await redis.get(full(key))), type };
  };
  const value = (entry: Entry | null, type?: string) => {
    if (!entry) return null;
    if (type === "json") return JSON.parse(entry.v);
    if (type === "arrayBuffer") return new TextEncoder().encode(entry.v).buffer;
    return entry.v;
  };

  const kv = {
    async get(key: string, opts?: unknown) {
      const { entry, type } = await read(key, opts);
      return value(entry, type);
    },
    async getWithMetadata(key: string, opts?: unknown) {
      const { entry, type } = await read(key, opts);
      return { value: value(entry, type), metadata: entry?.m ?? null, cacheStatus: null };
    },
    async put(
      key: string,
      val: string | ArrayBuffer | ArrayBufferView,
      opts?: { expirationTtl?: number; expiration?: number; metadata?: unknown },
    ) {
      if (!redis) throw new StoreNotConfiguredError();
      const v = typeof val === "string" ? val : new TextDecoder().decode(val as ArrayBuffer);
      const entry: Entry = opts?.metadata === undefined ? { v } : { v, m: opts.metadata };
      const ttl = opts?.expirationTtl
        ? { ex: Math.max(1, Math.ceil(opts.expirationTtl)) }
        : opts?.expiration
          ? { exat: Math.ceil(opts.expiration) }
          : undefined;
      await redis.set(full(key), JSON.stringify(entry), ttl);
    },
    async delete(key: string) {
      if (!redis) throw new StoreNotConfiguredError();
      await redis.del(full(key));
    },
    async list(opts?: { prefix?: string; limit?: number; cursor?: string }) {
      const limit = Math.min(Math.max(opts?.limit ?? 1000, 1), 1000);
      if (!redis) return { keys: [], list_complete: true, cacheStatus: null };
      // SCAN can return any number of keys per call, so keep scanning until we
      // have a page. The cursor we hand back is Redis's own SCAN cursor; keys a
      // page skipped past its limit are carried in it.
      let [cursor, carry] = opts?.cursor ? (JSON.parse(atob(opts.cursor)) as [string, string[]]) : ["0", []];
      const names: string[] = [...carry];
      const match = globEscape(full(opts?.prefix ?? "")) + "*";
      let started = Boolean(opts?.cursor);
      while (names.length < limit && (!started || cursor !== "0")) {
        started = true;
        const [next, keys] = await redis.scan(cursor, { match, count: 500 });
        cursor = String(next);
        names.push(...keys);
      }
      const unique = [...new Set(names)];
      const page = unique.slice(0, limit);
      carry = unique.slice(limit);
      const done = cursor === "0" && carry.length === 0;
      const raw = page.length ? await redis.mget(...page) : [];
      const keys = page
        .map((name, i) => ({ name: name.slice(prefix.length), entry: decode(raw[i]) }))
        .filter((k) => k.entry)
        .map((k) => ({ name: k.name, ...(k.entry!.m === undefined ? {} : { metadata: k.entry!.m }) }));
      return {
        keys,
        list_complete: done,
        ...(done ? {} : { cursor: btoa(JSON.stringify([cursor, carry])) }),
        cacheStatus: null,
      };
    },
  };
  return kv as unknown as KVNamespace;
}
