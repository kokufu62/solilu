import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  trustProxy?: boolean;
  maxStoreKeys?: number;
}

interface CounterEntry {
  count: number;
  resetAt: number;
}

export function getClientIp(headers: Headers, trustProxy = false, socketIp?: string): string {
  if (trustProxy) {
    const forwarded = headers.get("x-forwarded-for");
    if (forwarded) {
      // Behind Cloud Run / GFE (single trusted proxy hop), the true client IP is appended on the right
      const parts = forwarded
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const rightmost = parts[parts.length - 1];
      if (rightmost) return rightmost;
    }
  }
  return socketIp || "local";
}

function getSocketRemoteIp(c: Context): string | undefined {
  try {
    return getConnInfo(c).remote.address;
  } catch {
    return undefined;
  }
}

export function createRateLimiter(options: RateLimitOptions): MiddlewareHandler {
  const store = new Map<string, CounterEntry>();
  const maxKeys = options.maxStoreKeys ?? 2000;
  let lastSweepAt = Date.now();

  return async (c, next) => {
    const now = Date.now();
    // Sweep expired entries periodically (at most once per 10s) rather than scanning every request
    if (now - lastSweepAt >= 10_000 && store.size > 0) {
      lastSweepAt = now;
      for (const [k, v] of store) {
        if (v.resetAt <= now) store.delete(k);
      }
    }

    const ip = getClientIp(c.req.raw.headers, options.trustProxy, getSocketRemoteIp(c));
    const key = `${options.keyPrefix}:${ip}`;
    const existing = store.get(key);

    if (!existing || existing.resetAt <= now) {
      // Bound Map size under spoofed-IP floods via oldest-entry eviction
      if (store.size >= maxKeys && !store.has(key)) {
        const oldestKey = store.keys().next().value;
        if (oldestKey !== undefined) store.delete(oldestKey);
      }
      store.set(key, { count: 1, resetAt: now + options.windowMs });
    } else {
      existing.count += 1;
      if (existing.count > options.maxRequests) {
        const retryAfter = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
        c.header("Retry-After", String(retryAfter));
        return c.text("Too Many Requests", 429);
      }
    }

    await next();
  };
}

export function createBodySizeLimiter(maxBytes: number): MiddlewareHandler {
  return bodyLimit({
    maxSize: maxBytes,
    onError: (c) => c.text("Payload Too Large", 413),
  });
}
