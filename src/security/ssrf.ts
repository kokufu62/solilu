import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";

export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsrfBlockedError";
  }
}

function parseIpv4(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const num = Number(part);
    if (num < 0 || num > 255) return null;
    result = (result << 8) | num;
  }
  return result >>> 0;
}

function inIpv4Cidr(ipNum: number, baseIp: string, prefixLen: number): boolean {
  const base = parseIpv4(baseIp);
  if (base === null) return false;
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipNum & mask) === (base & mask);
}

const BLOCKED_IPV4_CIDRS: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8], // Current network
  ["10.0.0.0", 8], // RFC 1918 private
  ["100.64.0.0", 10], // Carrier-grade NAT (RFC 6598)
  ["127.0.0.0", 8], // Loopback
  ["169.254.0.0", 16], // Link-local & Cloud metadata (169.254.169.254)
  ["172.16.0.0", 12], // RFC 1918 private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.168.0.0", 16], // RFC 1918 private
  ["198.18.0.0", 15], // Benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // Multicast
  ["240.0.0.0", 4], // Reserved & broadcast
];

function expandIpv6ToGroups(ip: string): number[] | null {
  const clean = ip.toLowerCase().split("%")[0] ?? "";
  if (clean.includes(".")) {
    // Handle IPv4-embedded IPv6 like ::ffff:127.0.0.1
    const lastColon = clean.lastIndexOf(":");
    if (lastColon === -1) return null;
    const v4Part = clean.slice(lastColon + 1);
    const v4Num = parseIpv4(v4Part);
    if (v4Num === null) return null;
    const hi = ((v4Num >>> 16) & 0xffff).toString(16);
    const lo = (v4Num & 0xffff).toString(16);
    return expandIpv6ToGroups(`${clean.slice(0, lastColon)}:${hi}:${lo}`);
  }

  const halves = clean.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves[1] ? halves[1].split(":").filter(Boolean) : [];
  if (halves.length === 1 && left.length !== 8) return null;

  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;

  const full = [...left, ...Array(missing).fill("0"), ...right];
  if (full.length !== 8) return null;

  const groups: number[] = [];
  for (const hex of full) {
    if (!/^[0-9a-f]{1,4}$/.test(hex)) return null;
    groups.push(parseInt(hex, 16));
  }
  return groups;
}

export function isBlockedIp(ip: string): boolean {
  const version = net.isIP(ip.split("%")[0] ?? "");
  if (version === 4) {
    const num = parseIpv4(ip);
    if (num === null) return true;
    return BLOCKED_IPV4_CIDRS.some(([base, prefix]) => inIpv4Cidr(num, base, prefix));
  }
  if (version === 6) {
    const groups = expandIpv6ToGroups(ip);
    if (!groups) return true;

    const isAllZero = groups.every((g) => g === 0);
    if (isAllZero) return true; // ::

    const isLoopback =
      groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
    if (isLoopback) return true; // ::1

    const g0 = groups[0]!;
    const g1 = groups[1]!;
    if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 Unique local
    if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 Link-local
    if ((g0 & 0xffc0) === 0xfec0) return true; // fec0::/10 Site-local (deprecated)
    if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 Multicast
    if (g0 === 0x2001 && g1 === 0x0db8) return true; // 2001:db8::/32 Documentation
    if (g0 === 0x2001 && g1 === 0x0000) return true; // 2001::/32 Teredo tunneling
    if (g0 === 0x2002) return true; // 2002::/16 6to4 (may embed private IPv4)
    if (g0 === 0x0064 && g1 === 0xff9b && groups[2] === 0x0001) return true; // 64:ff9b:1::/48 local NAT64
    if (g0 === 0x0100 && g1 === 0x0000 && groups[2] === 0 && groups[3] === 0) return true; // Discard

    // Deprecated IPv4-compatible IPv6 ::a.b.c.d (::/96)
    const isV4Compat =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0;
    if (isV4Compat) return true;

    // IPv4-mapped ::ffff:a.b.c.d
    const isV4Mapped =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0xffff;
    if (isV4Mapped) {
      const v4Num = (((groups[6]! << 16) | groups[7]!) >>> 0);
      return BLOCKED_IPV4_CIDRS.some(([base, prefix]) => inIpv4Cidr(v4Num, base, prefix));
    }

    // NAT64 well-known prefix 64:ff9b::/96
    const isNat64 =
      groups[0] === 0x0064 &&
      groups[1] === 0xff9b &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0;
    if (isNat64) {
      const v4Num = (((groups[6]! << 16) | groups[7]!) >>> 0);
      return BLOCKED_IPV4_CIDRS.some(([base, prefix]) => inIpv4Cidr(v4Num, base, prefix));
    }

    return false;
  }
  return true;
}

export interface SafeFetchOptions {
  allowPrivateAddress?: boolean;
  timeoutMs?: number;
  maxRedirects?: number;
  maxBodyBytes?: number;
  lookupFn?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

export interface ValidatedTarget {
  url: URL;
  address: string;
  family: 4 | 6;
}

export async function validateRemoteUrl(
  rawUrl: string | URL,
  options: Pick<SafeFetchOptions, "allowPrivateAddress" | "lookupFn"> = {},
): Promise<ValidatedTarget> {
  const url = rawUrl instanceof URL ? rawUrl : new URL(rawUrl);
  const allowPrivate = options.allowPrivateAddress ?? false;

  if (!allowPrivate && url.protocol !== "https:") {
    throw new SsrfBlockedError(`Blocked non-HTTPS protocol: ${url.protocol}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new SsrfBlockedError(`Unsupported protocol: ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new SsrfBlockedError("Blocked URL containing embedded credentials");
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!allowPrivate) {
    if (
      hostname === "localhost" ||
      hostname.endsWith(".localhost") ||
      hostname === "metadata.google.internal" ||
      hostname.endsWith(".internal")
    ) {
      throw new SsrfBlockedError(`Blocked restricted hostname: ${hostname}`);
    }
  }

  const ipVersion = net.isIP(hostname);
  if (ipVersion === 4 || ipVersion === 6) {
    if (!allowPrivate && isBlockedIp(hostname)) {
      throw new SsrfBlockedError(`Blocked private/reserved IP address: ${hostname}`);
    }
    return { url, address: hostname, family: ipVersion };
  }

  const lookup =
    options.lookupFn ??
    (async (host: string) => {
      const records = await dns.lookup(host, { all: true, verbatim: true });
      return records;
    });

  const resolved = await lookup(hostname);
  if (resolved.length === 0) {
    throw new SsrfBlockedError(`DNS resolution returned no records for ${hostname}`);
  }

  for (const record of resolved) {
    if (!allowPrivate && isBlockedIp(record.address)) {
      throw new SsrfBlockedError(
        `DNS for ${hostname} resolved to blocked IP ${record.address}`,
      );
    }
  }

  const chosen = resolved[0]!;
  return {
    url,
    address: chosen.address,
    family: chosen.family === 6 ? 6 : 4,
  };
}

/**
 * SSRF-hardened fetch with DNS rebinding IP pinning and per-hop redirect validation.
 */
export function createSafeFetch(options: SafeFetchOptions = {}): typeof fetch {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxRedirects = options.maxRedirects ?? 5;
  const maxBodyBytes = options.maxBodyBytes ?? 5 * 1024 * 1024;

  async function requestOnce(
    target: ValidatedTarget,
    init: RequestInit | undefined,
    method: string,
    headersObj: Record<string, string>,
    bodyBuf: Buffer | undefined,
  ): Promise<{
    status: number;
    statusText: string;
    headers: Headers;
    body: Buffer;
  }> {
    return await new Promise((resolve, reject) => {
      const isHttps = target.url.protocol === "https:";
      const mod = isHttps ? https : http;

      let onAbort: (() => void) | null = null;
      const cleanupAbort = () => {
        if (onAbort && init?.signal) {
          init.signal.removeEventListener("abort", onAbort);
          onAbort = null;
        }
      };

      const finishResolve = (result: {
        status: number;
        statusText: string;
        headers: Headers;
        body: Buffer;
      }) => {
        cleanupAbort();
        resolve(result);
      };
      const finishReject = (err: unknown) => {
        cleanupAbort();
        reject(err);
      };

      const req = mod.request(
        {
          protocol: target.url.protocol,
          hostname: target.url.hostname.replace(/^\[|\]$/g, ""),
          port: target.url.port ? Number(target.url.port) : isHttps ? 443 : 80,
          path: `${target.url.pathname}${target.url.search}`,
          method,
          headers: headersObj,
          ...(isHttps && net.isIP(target.url.hostname.replace(/^\[|\]$/g, "")) === 0
            ? { servername: target.url.hostname.replace(/^\[|\]$/g, "") }
            : {}),
          // Pin the pre-validated IP address to prevent DNS rebinding (Node 20+/22 passes { all: true } with autoSelectFamily)
          lookup: ((_host, opts, cb) => {
            if (opts && typeof opts === "object" && "all" in opts && opts.all) {
              (cb as (err: null, addrs: Array<{ address: string; family: number }>) => void)(
                null,
                [{ address: target.address, family: target.family }],
              );
            } else {
              cb(null, target.address, target.family);
            }
          }) as net.LookupFunction,
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let totalBytes = 0;

          res.on("data", (chunk: Buffer) => {
            totalBytes += chunk.length;
            if (totalBytes > maxBodyBytes) {
              req.destroy(new Error(`Response body exceeded limit of ${maxBodyBytes} bytes`));
              return;
            }
            chunks.push(chunk);
          });

          res.on("end", () => {
            const respHeaders = new Headers();
            for (const [k, v] of Object.entries(res.headers)) {
              if (Array.isArray(v)) {
                for (const item of v) respHeaders.append(k, item);
              } else if (v !== undefined) {
                respHeaders.set(k, v);
              }
            }
            finishResolve({
              status: res.statusCode ?? 500,
              statusText: res.statusMessage ?? "",
              headers: respHeaders,
              body: Buffer.concat(chunks),
            });
          });

          res.on("error", finishReject);
        },
      );

      req.on("timeout", () => {
        req.destroy(new DOMException("Request timed out", "TimeoutError"));
      });
      req.on("error", finishReject);

      if (init?.signal) {
        if (init.signal.aborted) {
          req.destroy(new DOMException("Aborted", "AbortError"));
          return;
        }
        onAbort = () => req.destroy(new DOMException("Aborted", "AbortError"));
        init.signal.addEventListener("abort", onAbort, { once: true });
      }

      if (bodyBuf && bodyBuf.length > 0) {
        req.write(bodyBuf);
      }
      req.end();
    });
  }

  return async function safeFetch(
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> {
    let currentUrl: string;
    let method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    let bodyBuf: Buffer | undefined;

    if (input instanceof Request) {
      currentUrl = input.url;
      method = init?.method ?? input.method;
      input.headers.forEach((v, k) => {
        if (!headers.has(k)) headers.set(k, v);
      });
      if (!init?.body && input.body) {
        bodyBuf = Buffer.from(await input.arrayBuffer());
      }
    } else {
      currentUrl = input instanceof URL ? input.href : input;
    }

    if (init?.body !== undefined && init.body !== null) {
      if (typeof init.body === "string") {
        bodyBuf = Buffer.from(init.body, "utf8");
      } else if (init.body instanceof Uint8Array) {
        bodyBuf = Buffer.from(init.body);
      } else if (init.body instanceof ArrayBuffer) {
        bodyBuf = Buffer.from(init.body);
      } else {
        bodyBuf = Buffer.from(await new Response(init.body).arrayBuffer());
      }
    }

    for (let hop = 0; hop <= maxRedirects; hop++) {
      const target = await validateRemoteUrl(currentUrl, options);
      const headersObj: Record<string, string> = {};
      headers.forEach((v, k) => {
        headersObj[k] = v;
      });
      if (bodyBuf && !headersObj["content-length"]) {
        headersObj["content-length"] = String(bodyBuf.length);
      }

      const res = await requestOnce(target, init, method, headersObj, bodyBuf);
      const isRedirect = [301, 302, 303, 307, 308].includes(res.status);
      const location = res.headers.get("location");
      if (isRedirect && location && init?.redirect !== "manual") {
        if (hop === maxRedirects) {
          throw new SsrfBlockedError(`Exceeded maximum redirects (${maxRedirects})`);
        }
        const nextUrl = new URL(location, target.url);
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
          method = "GET";
          bodyBuf = undefined;
          headers.delete("content-length");
          headers.delete("content-type");
        }
        // Strip sensitive headers on cross-origin redirect
        if (nextUrl.origin !== target.url.origin) {
          headers.delete("authorization");
          headers.delete("signature");
          headers.delete("signature-input");
          headers.delete("cookie");
          headers.delete("host");
        }
        currentUrl = nextUrl.href;
        continue;
      }

      const nullBodyStatuses = [101, 204, 205, 304];
      return new Response(nullBodyStatuses.includes(res.status) ? null : new Uint8Array(res.body), {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      });
    }

    throw new SsrfBlockedError("Redirect handling terminated unexpectedly");
  };
}
