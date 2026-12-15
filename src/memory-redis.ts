import type { RedisLike } from "./redis-kv";

/**
 * In-memory Redis with just the commands redisKv uses. For tests and
 * `npm run dev` only: data is lost when the process stops.
 */
export function memoryRedis(): RedisLike {
  const store = new Map<string, { value: string; expiresAt?: number }>();
  const live = (key: string) => {
    const e = store.get(key);
    if (e?.expiresAt !== undefined && e.expiresAt <= Date.now()) {
      store.delete(key);
      return undefined;
    }
    return e;
  };
  const globToRegex = (glob: string) => {
    let re = "";
    for (let i = 0; i < glob.length; i++) {
      const c = glob[i];
      if (c === "\\") re += glob[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      else if (c === "*") re += ".*";
      else if (c === "?") re += ".";
      else re += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
    return new RegExp(`^${re}$`, "s");
  };
  return {
    async get(key) {
      return live(key)?.value ?? null;
    },
    async set(key, value, opts) {
      const expiresAt = opts?.ex ? Date.now() + opts.ex * 1000 : opts?.exat ? opts.exat * 1000 : undefined;
      store.set(key, { value, expiresAt });
      return "OK";
    },
    async del(...keys) {
      let n = 0;
      for (const k of keys) if (store.delete(k)) n++;
      return n;
    },
    async mget(...keys) {
      return keys.map((k) => live(k)?.value ?? null);
    },
    async scan(cursor, opts) {
      const re = globToRegex(opts.match);
      const all = [...store.keys()].sort();
      const start = Number(cursor);
      const count = opts.count ?? 10;
      const slice = all.slice(start, start + count).filter((k) => live(k) && re.test(k));
      const next = start + count >= all.length ? "0" : String(start + count);
      return [next, slice];
    },
  };
}
