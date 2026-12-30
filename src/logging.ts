import { AsyncLocalStorage } from "node:async_hooks";
import {
  configure,
  getConsoleSink,
  getLogger,
  type LogLevel,
  type Logger,
  type LogRecord,
  type Sink,
} from "@logtape/logtape";

export type CloudSeverity = "DEBUG" | "INFO" | "WARNING" | "ERROR" | "CRITICAL";

const MAX_STRING_LENGTH = 2000;
const MAX_OBJECT_DEPTH = 4;
const MAX_ARRAY_LENGTH = 20;
const MAX_OBJECT_KEYS = 30;

const NOISY_HEADER_PROPERTY_KEYS = new Set([
  "headers",
  "requestheaders",
  "responseheaders",
]);

const KNOWN_HTTP_HEADER_KEYS = new Set([
  "accept-ranges",
  "alt-svc",
  "cache-control",
  "connection",
  "content-encoding",
  "content-length",
  "content-security-policy",
  "content-type",
  "date",
  "etag",
  "referrer-policy",
  "server",
  "strict-transport-security",
  "vary",
  "via",
  "x-cache",
  "x-content-type-options",
  "x-frame-options",
  "x-request-id",
  "x-runtime",
  "x-served-by",
  "x-timer",
  "x-xss-protection",
]);

export function isStructuredJsonLogging(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const explicit = env.LOG_FORMAT?.trim().toLowerCase();
  if (explicit === "json") return true;
  if (explicit === "text") return false;
  return env.NODE_ENV === "production" || Boolean(env.K_SERVICE);
}

export function mapLogLevelToCloudSeverity(level: LogLevel): CloudSeverity {
  switch (level) {
    case "trace":
    case "debug":
      return "DEBUG";
    case "info":
      return "INFO";
    case "warning":
      return "WARNING";
    case "error":
      return "ERROR";
    case "fatal":
      return "CRITICAL";
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNoisyHttpHeaders(value: unknown): boolean {
  if (typeof Headers !== "undefined" && value instanceof Headers) {
    return true;
  }
  if (!isPlainRecord(value)) return false;
  const keys = Object.keys(value);
  if (keys.length < 3) return false;
  let headerHits = 0;
  for (const key of keys) {
    const lower = key.toLowerCase();
    if (KNOWN_HTTP_HEADER_KEYS.has(lower) || lower.startsWith("x-")) {
      headerHits++;
      if (headerHits >= 2) return true;
    }
  }
  return false;
}

function truncateString(str: string, maxLen = MAX_STRING_LENGTH): string {
  if (str.length <= maxLen) return str;
  return `${str.slice(0, maxLen)}…`;
}

function collapseSingleLine(str: string): string {
  return str.replace(/\r?\n+/g, " ").replace(/\s{2,}/g, " ").trim();
}

function formatErrorInline(err: Error, seen = new WeakSet<object>(), depth = 0): string {
  if (seen.has(err) || depth > 3) return err.name || "Error";
  seen.add(err);
  const base = err.message ? `${err.name}: ${collapseSingleLine(err.message)}` : err.name;
  const cause = (err as { cause?: unknown }).cause;
  if (cause instanceof Error) {
    return `${base} (cause: ${formatErrorInline(cause, seen, depth + 1)})`;
  }
  return base;
}

function formatMessageValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return collapseSingleLine(value);
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (value instanceof URL) return value.href;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return formatErrorInline(value);
  if (isNoisyHttpHeaders(value)) return "";
  try {
    const compact = JSON.stringify(sanitizeForJson(value));
    return compact ? truncateString(compact, 240) : "";
  } catch {
    return "[Unserializable]";
  }
}

function buildMessageSummary(message: readonly unknown[]): string {
  let out = "";
  for (let i = 0; i < message.length; i++) {
    const part = message[i];
    if (i % 2 === 0) {
      out += typeof part === "string" ? part : String(part ?? "");
    } else {
      out += formatMessageValue(part);
    }
  }
  return truncateString(collapseSingleLine(out), MAX_STRING_LENGTH);
}

function sanitizeError(
  err: Error,
  seen: WeakSet<object>,
  depth: number,
): Record<string, unknown> {
  const result: Record<string, unknown> = {
    name: err.name || "Error",
    message: truncateString(err.message || ""),
  };
  const extra = err as unknown as Record<string, unknown>;
  for (const key of ["code", "errno", "syscall", "hostname", "status", "reason"]) {
    const val = extra[key];
    if (typeof val === "string" || typeof val === "number") {
      result[key] = val;
    }
  }
  if (extra.url instanceof URL) {
    result.url = extra.url.href;
  } else if (typeof extra.url === "string") {
    result.url = truncateString(extra.url, 500);
  }
  if (typeof err.stack === "string") {
    result.stack = truncateString(err.stack, MAX_STRING_LENGTH);
  }
  if (extra.cause !== undefined && depth < MAX_OBJECT_DEPTH) {
    result.cause = sanitizeForJson(extra.cause, seen, depth + 1);
  }
  return result;
}

function sanitizeForJson(
  value: unknown,
  seen = new WeakSet<object>(),
  depth = 0,
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return truncateString(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "symbol" || typeof value === "function") return String(value);
  if (value instanceof URL) return value.href;
  if (value instanceof Date) return value.toISOString();

  if (typeof value === "object") {
    if (seen.has(value)) return "[Circular]";
    if (isNoisyHttpHeaders(value)) return undefined;
    seen.add(value);

    try {
      if (value instanceof Error) {
        return sanitizeError(value, seen, depth);
      }
      if (depth >= MAX_OBJECT_DEPTH) {
        return Array.isArray(value) ? `[Array(${value.length})]` : "[Object]";
      }
      if (Array.isArray(value)) {
        const slice = value.slice(0, MAX_ARRAY_LENGTH).map((item) =>
          sanitizeForJson(item, seen, depth + 1),
        );
        if (value.length > MAX_ARRAY_LENGTH) {
          slice.push(`…+${value.length - MAX_ARRAY_LENGTH} more`);
        }
        return slice;
      }
      if (value instanceof Set) {
        return sanitizeForJson(Array.from(value), seen, depth + 1);
      }
      if (value instanceof Map) {
        const obj: Record<string, unknown> = {};
        let count = 0;
        for (const [k, v] of value.entries()) {
          if (count++ >= MAX_OBJECT_KEYS) break;
          obj[String(k)] = sanitizeForJson(v, seen, depth + 1);
        }
        return obj;
      }

      const out: Record<string, unknown> = {};
      const keys = Object.keys(value);
      let included = 0;
      for (const key of keys) {
        if (included >= MAX_OBJECT_KEYS) break;
        if (NOISY_HEADER_PROPERTY_KEYS.has(key.toLowerCase())) continue;
        let propVal: unknown;
        try {
          propVal = (value as Record<string, unknown>)[key];
        } catch {
          continue;
        }
        const sanitized = sanitizeForJson(propVal, seen, depth + 1);
        if (sanitized !== undefined) {
          out[key] = sanitized;
          included++;
        }
      }
      return out;
    } finally {
      seen.delete(value);
    }
  }

  return String(value);
}

function resolveEffectiveSeverity(record: LogRecord): CloudSeverity {
  const base = mapLogLevelToCloudSeverity(record.level);
  if (base !== "ERROR") return base;

  const cat = record.category.join(".");

  // Remote deleted actors/objects (404 / 410) are routine Fediverse background noise, not app outages
  if (cat === "fedify.runtime.docloader") {
    const status = record.properties.status;
    if (status === 404 || status === 410) {
      return "WARNING";
    }
  }

  // Unverifiable remote inbox signatures (e.g. Delete from already-deleted remote actors)
  if (
    cat === "fedify.federation.inbox" &&
    record.rawMessage === "Failed to verify the request's HTTP Signatures."
  ) {
    return "WARNING";
  }

  return base;
}

export function formatCloudLogRecord(record: LogRecord): string {
  const payload: Record<string, unknown> = {
    severity: resolveEffectiveSeverity(record),
    timestamp: new Date(record.timestamp).toISOString(),
    category: record.category.join("."),
    message: buildMessageSummary(record.message),
  };

  if (record.properties && Object.keys(record.properties).length > 0) {
    const sanitizedProps = sanitizeForJson(record.properties);
    if (isPlainRecord(sanitizedProps) && Object.keys(sanitizedProps).length > 0) {
      payload.properties = sanitizedProps;
    }
  }

  return JSON.stringify(payload);
}

export function createCloudLoggingSink(
  write: (line: string) => void = (line) => {
    process.stdout.write(`${line}\n`);
  },
): Sink {
  return (record: LogRecord) => {
    try {
      write(formatCloudLogRecord(record));
    } catch {
      // Fallback guaranteed single-line JSON so sink never throws
      write(
        JSON.stringify({
          severity: mapLogLevelToCloudSeverity(record.level),
          timestamp: new Date(record.timestamp).toISOString(),
          category: record.category.join("."),
          message: "Failed to serialize log record",
        }),
      );
    }
  };
}

export async function configureLogging(options?: {
  env?: Record<string, string | undefined>;
  write?: (line: string) => void;
  reset?: boolean;
}): Promise<void> {
  const env = options?.env ?? process.env;
  const structured = isStructuredJsonLogging(env);
  const sink: Sink = structured ? createCloudLoggingSink(options?.write) : getConsoleSink();

  await configure({
    reset: options?.reset,
    contextLocalStorage: new AsyncLocalStorage(),
    sinks: { main: sink },
    loggers: [
      { category: ["logtape", "meta"], lowestLevel: "error", sinks: ["main"] },
      // Cloud Run already logs all HTTP requests in run.googleapis.com/requests;
      // suppress redundant Fedify HTTP access/401 logs in structured production mode
      {
        category: ["fedify", "federation", "http"],
        lowestLevel: structured ? "error" : "info",
        parentSinks: "override",
        sinks: ["main"],
      },
      {
        category: ["fedify"],
        lowestLevel: structured ? "warning" : "info",
        sinks: ["main"],
      },
      {
        category: ["solilu"],
        lowestLevel: "info",
        sinks: ["main"],
      },
    ],
  });
}

export function getAppLogger(subCategory?: string): Logger {
  return getLogger(subCategory ? ["solilu", subCategory] : ["solilu"]);
}
