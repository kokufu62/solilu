import { getLogger, reset, type LogRecord } from "@logtape/logtape";
import { afterEach, describe, expect, it } from "vitest";
import {
  configureLogging,
  formatCloudLogRecord,
  isStructuredJsonLogging,
  mapLogLevelToCloudSeverity,
} from "../src/logging.js";

describe("Cloud Logging structured JSON logger", () => {
  afterEach(async () => {
    await reset();
  });

  it("detects structured JSON mode from NODE_ENV, K_SERVICE, and explicit LOG_FORMAT", () => {
    expect(isStructuredJsonLogging({ NODE_ENV: "development" })).toBe(false);
    expect(isStructuredJsonLogging({ NODE_ENV: "test" })).toBe(false);
    expect(isStructuredJsonLogging({ NODE_ENV: "production" })).toBe(true);
    expect(isStructuredJsonLogging({ NODE_ENV: "development", K_SERVICE: "solilu" })).toBe(true);
    expect(isStructuredJsonLogging({ NODE_ENV: "production", LOG_FORMAT: "text" })).toBe(false);
    expect(isStructuredJsonLogging({ NODE_ENV: "development", LOG_FORMAT: "json" })).toBe(true);
  });

  it("maps LogTape levels to Google Cloud Logging severities", () => {
    expect(mapLogLevelToCloudSeverity("trace")).toBe("DEBUG");
    expect(mapLogLevelToCloudSeverity("debug")).toBe("DEBUG");
    expect(mapLogLevelToCloudSeverity("info")).toBe("INFO");
    expect(mapLogLevelToCloudSeverity("warning")).toBe("WARNING");
    expect(mapLogLevelToCloudSeverity("error")).toBe("ERROR");
    expect(mapLogLevelToCloudSeverity("fatal")).toBe("CRITICAL");
  });

  it("formats Fedify 410 docloader failures into a single-line WARNING without giant HTTP headers", () => {
    const noisyHeaders = {
      "accept-ranges": "bytes",
      "cache-control": "max-age=180, public",
      "content-security-policy": "default-src 'none'; script-src 'self' https://mastodon.social",
      "x-served-by": "cache-fra-1, cache-chi-2",
      "x-xss-protection": "0",
    };
    const record: LogRecord = {
      category: ["fedify", "runtime", "docloader"],
      level: "error",
      timestamp: Date.parse("2026-12-30T11:59:13.438Z"),
      rawMessage: "Failed to fetch document: {status} {url} {headers}",
      message: [
        "Failed to fetch document: ",
        410,
        " ",
        "https://mastodon.social/users/deleted#main-key",
        " ",
        noisyHeaders,
        "",
      ],
      properties: {
        status: 410,
        url: "https://mastodon.social/users/deleted#main-key",
        headers: noisyHeaders,
      },
    };

    const line = formatCloudLogRecord(record);
    expect(line).not.toContain("\n");
    expect(line).not.toContain("\r");

    const parsed = JSON.parse(line) as {
      severity: string;
      timestamp: string;
      category: string;
      message: string;
      properties?: Record<string, unknown>;
    };
    expect(parsed.severity).toBe("WARNING");
    expect(parsed.timestamp).toBe("2026-12-30T11:59:13.438Z");
    expect(parsed.category).toBe("fedify.runtime.docloader");
    expect(parsed.message).toBe(
      "Failed to fetch document: 410 https://mastodon.social/users/deleted#main-key",
    );
    expect(parsed.properties).toEqual({
      status: 410,
      url: "https://mastodon.social/users/deleted#main-key",
    });
    expect(line).not.toContain("content-security-policy");
    expect(line).not.toContain("x-served-by");
  });

  it("keeps 5xx docloader failures as ERROR and serializes nested Error cause chains in one line", () => {
    const dnsErr = Object.assign(new Error("getaddrinfo ENOTFOUND misskey.example"), {
      code: "ENOTFOUND",
      syscall: "getaddrinfo",
      hostname: "misskey.example",
    });
    const urlErr = Object.assign(new Error("DNS lookup failed", { cause: dnsErr }), {
      name: "UrlError",
      reason: "dns",
    });
    const fetchErr = Object.assign(new Error("Failed to fetch", { cause: urlErr }), {
      name: "FetchError",
      url: new URL("https://misskey.example/inbox"),
    });

    const record: LogRecord = {
      category: ["fedify", "federation", "outbox"],
      level: "error",
      timestamp: Date.parse("2026-12-30T11:44:18.617Z"),
      rawMessage: "Delivery failed: {error}",
      message: ["Delivery failed: ", fetchErr, ""],
      properties: { error: fetchErr },
    };

    const line = formatCloudLogRecord(record);
    expect(line).not.toContain("\n");
    const parsed = JSON.parse(line) as {
      severity: string;
      message: string;
      properties: { error: { name: string; url: string; cause: { cause: { code: string } } } };
    };
    expect(parsed.severity).toBe("ERROR");
    expect(parsed.message).toContain("FetchError: Failed to fetch");
    expect(parsed.message).toContain("ENOTFOUND misskey.example");
    expect(parsed.properties.error.name).toBe("FetchError");
    expect(parsed.properties.error.url).toBe("https://misskey.example/inbox");
    expect(parsed.properties.error.cause.cause.code).toBe("ENOTFOUND");
  });

  it("handles circular references, shared sibling objects, BigInt, and downgrades inbox signature verification failures to WARNING", () => {
    const shared = { tag: "reused" };
    const circular: Record<string, unknown> = { ok: true, count: 42n, a: shared, b: shared };
    circular.self = circular;

    const record: LogRecord = {
      category: ["fedify", "federation", "inbox"],
      level: "error",
      timestamp: Date.parse("2026-12-30T11:51:52.062Z"),
      rawMessage: "Failed to verify the request's HTTP Signatures.",
      message: ["Failed to verify the request's HTTP Signatures."],
      properties: { meta: circular },
    };

    const line = formatCloudLogRecord(record);
    expect(line).not.toContain("\n");
    const parsed = JSON.parse(line) as {
      severity: string;
      properties: {
        meta: {
          ok: boolean;
          count: string;
          a: { tag: string };
          b: { tag: string };
          self: string;
        };
      };
    };
    expect(parsed.severity).toBe("WARNING");
    expect(parsed.properties.meta).toEqual({
      ok: true,
      count: "42",
      a: { tag: "reused" },
      b: { tag: "reused" },
      self: "[Circular]",
    });
  });

  it("suppresses duplicate fedify HTTP info/401 logs and avoids double-logging via parentSinks override in production", async () => {
    const lines: string[] = [];
    await configureLogging({
      env: { NODE_ENV: "production" },
      write: (line) => lines.push(line),
      reset: true,
    });

    // Duplicate HTTP info & warning logs must be suppressed
    getLogger(["fedify", "federation", "http"]).info("GET /nodeinfo/2.1: 200");
    getLogger(["fedify", "federation", "http"]).warn("POST /inbox: 401");
    // General fedify info logs must be suppressed
    getLogger(["fedify", "federation", "queue"]).info("Starting queue");
    expect(lines).toHaveLength(0);

    // HTTP error log must be emitted exactly ONCE (not duplicated by parent ["fedify"])
    getLogger(["fedify", "federation", "http"]).error("POST /inbox: 500");
    expect(lines).toHaveLength(1);
    const httpErr = JSON.parse(lines[0]!) as { severity: string; category: string; message: string };
    expect(httpErr.severity).toBe("ERROR");
    expect(httpErr.category).toBe("fedify.federation.http");
    expect(httpErr.message).toBe("POST /inbox: 500");

    // Solilu info logs must still be emitted cleanly as single-line JSON
    getLogger(["solilu", "server"]).info("solilu listening on port {port}", { port: 8080 });
    expect(lines).toHaveLength(2);
    const appInfo = JSON.parse(lines[1]!) as {
      severity: string;
      category: string;
      message: string;
      properties: { port: number };
    };
    expect(appInfo.severity).toBe("INFO");
    expect(appInfo.category).toBe("solilu.server");
    expect(appInfo.message).toBe("solilu listening on port 8080");
    expect(appInfo.properties).toEqual({ port: 8080 });
  });
});
