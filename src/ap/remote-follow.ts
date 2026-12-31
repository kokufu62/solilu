import net from "node:net";
import { createSafeFetch, SsrfBlockedError, validateRemoteUrl } from "../security/ssrf.js";
import { APP_USER_AGENT_SOFTWARE } from "../version.js";

export const OSTATUS_SUBSCRIBE_REL = "http://ostatus.org/schema/1.0/subscribe";
const NODEINFO_21_REL = "http://nodeinfo.diaspora.software/ns/schema/2.1";
const NODEINFO_20_REL = "http://nodeinfo.diaspora.software/ns/schema/2.0";

const MISSKEY_FAMILY_SOFTWARE = new Set([
  "misskey",
  "sharkey",
  "firefish",
  "calckey",
  "cherrypick",
  "foundkey",
  "iceshrimp",
]);

const MASTODON_FAMILY_SOFTWARE = new Set([
  "mastodon",
  "gotosocial",
  "hometown",
  "glitch",
  "fedibird",
  "kmyblue",
  "takos",
  "snac",
]);

const PLEROMA_FAMILY_SOFTWARE = new Set(["pleroma", "akkoma"]);

export interface ParsedRemoteFollowInput {
  domain: string;
  acct?: string;
}

export type RemoteFollowResolveErrorCode =
  | "invalid_input"
  | "self_domain"
  | "ssrf_blocked"
  | "not_found"
  | "invalid_subscribe_url"
  | "network_error";

export type RemoteFollowResolveResult =
  | {
      ok: true;
      redirectUrl: string;
      resolvedHost: string;
      source: "webfinger" | "host-meta" | "lrdd" | "nodeinfo";
    }
  | {
      ok: false;
      code: RemoteFollowResolveErrorCode;
      message: string;
    };

export function getDomainAndParents(domain: string): string[] {
  const normalized = domain.trim().toLowerCase().replace(/\.+$/, "");
  if (!normalized) return [];
  const parts = normalized.split(".");
  const out: string[] = [];
  for (let i = 0; i <= parts.length - 2; i++) {
    out.push(parts.slice(i).join("."));
  }
  return out;
}

function normalizePublicDomain(rawHost: string): string | null {
  const trimmed = rawHost.trim().replace(/\.+$/, "");
  if (!trimmed || trimmed.length > 253) return null;
  if (/[\s/?#@:\\[\]]/.test(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(`https://${trimmed}`);
  } catch {
    return null;
  }

  if (parsed.port || parsed.username || parsed.password || parsed.pathname !== "/") {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || !host.includes(".")) return null;
  if (net.isIP(host) !== 0) return null;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return null;
  }

  const labels = host.split(".");
  if (
    labels.some(
      (label) =>
        label.length === 0 ||
        label.length > 63 ||
        !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label),
    )
  ) {
    return null;
  }

  return host;
}

/**
 * Parses user-supplied Fediverse handle, domain, or profile URL into a normalized domain
 * and optional `username@domain` acct string.
 *
 * Accepted examples:
 * - `@alice@misskey.io`
 * - `alice@mastodon.social`
 * - `acct:alice@mastodon.social`
 * - `misskey.io`
 * - `https://mastodon.social`
 * - `https://mastodon.social/@alice`
 */
export function parseRemoteFollowInput(raw: string): ParsedRemoteFollowInput | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 255) return null;

  if (/^https?:\/\//i.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return null;
    }
    if (url.username || url.password || url.port) return null;
    const domain = normalizePublicDomain(url.hostname);
    if (!domain) return null;
    const userMatch = /^\/@([a-zA-Z0-9._-]{1,100})\/?$/.exec(url.pathname);
    if (userMatch?.[1]) {
      return { domain, acct: `${userMatch[1]}@${domain}` };
    }
    return { domain };
  }

  const withoutAcctScheme = trimmed.replace(/^acct:/i, "").replace(/^@/, "");
  if (withoutAcctScheme.includes("@")) {
    const parts = withoutAcctScheme.split("@");
    if (parts.length !== 2) return null;
    const [username, rawHost] = parts;
    if (!username || !/^[a-zA-Z0-9._-]{1,100}$/.test(username)) return null;
    const domain = normalizePublicDomain(rawHost ?? "");
    if (!domain) return null;
    return { domain, acct: `${username}@${domain}` };
  }

  const strippedHost = withoutAcctScheme.replace(/\/+$/, "");
  const domain = normalizePublicDomain(strippedHost);
  if (!domain) return null;
  return { domain };
}

function decodeXmlEntities(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_m, entity: string) => {
    switch (entity) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default: {
        if (entity.startsWith("#x") || entity.startsWith("#X")) {
          const cp = Number.parseInt(entity.slice(2), 16);
          return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
        }
        if (entity.startsWith("#")) {
          const cp = Number.parseInt(entity.slice(1), 10);
          return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
        }
        return "";
      }
    }
  });
}

export interface HostMetaLink {
  rel: string;
  template?: string;
  href?: string;
}

export function extractHostMetaLinks(xml: string): HostMetaLink[] {
  const links: HostMetaLink[] = [];
  const tagRegex = /<Link\b([^>]*?)\/?>/gi;
  const attrRegex = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = tagRegex.exec(xml)) !== null) {
    const attrSource = tagMatch[1] ?? "";
    const attrs: Record<string, string> = {};
    let attrMatch: RegExpExecArray | null;
    attrRegex.lastIndex = 0;
    while ((attrMatch = attrRegex.exec(attrSource)) !== null) {
      const name = (attrMatch[1] ?? "").toLowerCase();
      const rawVal = attrMatch[2] ?? attrMatch[3] ?? "";
      attrs[name] = decodeXmlEntities(rawVal);
    }
    if (attrs.rel) {
      links.push({
        rel: attrs.rel,
        template: attrs.template,
        href: attrs.href,
      });
    }
  }
  return links;
}

function isHostWithinAllowed(candidateHost: string, allowedHosts: ReadonlySet<string>): boolean {
  const host = candidateHost.toLowerCase();
  for (const allowed of allowedHosts) {
    if (host === allowed || host.endsWith(`.${allowed}`)) {
      return true;
    }
  }
  return false;
}

interface JrdLink {
  rel?: unknown;
  template?: unknown;
  href?: unknown;
}

function findSubscribeTemplateInJrd(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const links = (data as { links?: unknown }).links;
  if (!Array.isArray(links)) return null;
  for (const item of links as JrdLink[]) {
    if (
      item &&
      typeof item === "object" &&
      item.rel === OSTATUS_SUBSCRIBE_REL &&
      typeof item.template === "string" &&
      item.template.includes("{uri}")
    ) {
      return item.template;
    }
  }
  return null;
}

function buildFallbackTemplateForSoftware(softwareName: string, domain: string): string | null {
  const sw = softwareName.trim().toLowerCase();
  if (MISSKEY_FAMILY_SOFTWARE.has(sw)) {
    return `https://${domain}/authorize-follow?acct={uri}`;
  }
  if (MASTODON_FAMILY_SOFTWARE.has(sw)) {
    return `https://${domain}/authorize_interaction?uri={uri}`;
  }
  if (PLEROMA_FAMILY_SOFTWARE.has(sw)) {
    return `https://${domain}/ostatus_subscribe?acct={uri}`;
  }
  return null;
}

export function createRemoteFollowSafeFetch(): typeof fetch {
  return createSafeFetch({
    timeoutMs: 5_000,
    maxRedirects: 3,
    maxBodyBytes: 256 * 1024,
  });
}

export interface ResolveRemoteSubscribeUrlParams {
  domain: string;
  acct?: string;
  targetActorUrl: string;
  localHost: string;
  safeFetch?: typeof fetch;
  validateUrl?: (url: string) => Promise<unknown>;
  userAgent?: string;
}

/**
 * Discovers the remote Fediverse server's OStatus subscribe / remote-follow URL
 * using WebFinger, Host-Meta (including `lrdd` delegation), and NodeInfo fallback.
 * Enforces SSRF protection and open-redirect host validation on the resulting URL.
 */
export async function resolveRemoteSubscribeUrl(
  params: ResolveRemoteSubscribeUrlParams,
): Promise<RemoteFollowResolveResult> {
  const domain = params.domain.toLowerCase();
  const localHost = params.localHost.toLowerCase();
  if (domain === localHost) {
    return {
      ok: false,
      code: "self_domain",
      message: "Cannot remote-follow from this server itself",
    };
  }

  const fetchImpl = params.safeFetch ?? createRemoteFollowSafeFetch();
  const validateUrlImpl = params.validateUrl ?? ((url: string) => validateRemoteUrl(url));
  const userAgent =
    params.userAgent ?? `${APP_USER_AGENT_SOFTWARE} (+${new URL(params.targetActorUrl).origin})`;

  const allowedHosts = new Set<string>([domain]);

  const validateAndBuildRedirect = async (
    template: string,
    source: "webfinger" | "host-meta" | "lrdd" | "nodeinfo",
  ): Promise<RemoteFollowResolveResult> => {
    if (!template.includes("{uri}")) {
      return {
        ok: false,
        code: "invalid_subscribe_url",
        message: "Subscribe template is missing {uri} placeholder",
      };
    }

    const substituted = template.replaceAll("{uri}", encodeURIComponent(params.targetActorUrl));
    let url: URL;
    try {
      url = new URL(substituted);
    } catch {
      return {
        ok: false,
        code: "invalid_subscribe_url",
        message: "Resolved subscribe URL is invalid",
      };
    }

    if (url.protocol !== "https:" || url.username || url.password) {
      return {
        ok: false,
        code: "invalid_subscribe_url",
        message: "Resolved subscribe URL must use HTTPS without embedded credentials",
      };
    }

    const resolvedHost = url.hostname.toLowerCase();
    if (resolvedHost === localHost) {
      return {
        ok: false,
        code: "self_domain",
        message: "Cannot remote-follow from this server itself",
      };
    }
    if (!isHostWithinAllowed(resolvedHost, allowedHosts)) {
      return {
        ok: false,
        code: "invalid_subscribe_url",
        message: `Resolved subscribe host (${resolvedHost}) does not match target server (${domain})`,
      };
    }

    try {
      await validateUrlImpl(url.href);
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        return {
          ok: false,
          code: "ssrf_blocked",
          message: err.message,
        };
      }
      return {
        ok: false,
        code: "invalid_subscribe_url",
        message: "Failed to validate subscribe URL",
      };
    }

    return {
      ok: true,
      redirectUrl: url.href,
      resolvedHost,
      source,
    };
  };

  let encounteredSsrfBlock = false;
  let encounteredNetworkError = false;

  const fetchSafeJson = async (
    url: string,
    accept: string,
  ): Promise<{ ok: boolean; data?: unknown }> => {
    try {
      const res = await fetchImpl(url, {
        headers: {
          Accept: accept,
          "User-Agent": userAgent,
        },
      });
      if (!res.ok) return { ok: false };
      const data: unknown = await res.json();
      return { ok: true, data };
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        encounteredSsrfBlock = true;
      } else {
        encounteredNetworkError = true;
      }
      return { ok: false };
    }
  };

  // Step 1: Direct WebFinger lookup when an acct (username@domain) is provided
  if (params.acct) {
    const wfUrl = `https://${domain}/.well-known/webfinger?resource=${encodeURIComponent(`acct:${params.acct}`)}`;
    const wfRes = await fetchSafeJson(wfUrl, "application/jrd+json, application/json");
    if (wfRes.ok) {
      const template = findSubscribeTemplateInJrd(wfRes.data);
      if (template) {
        return await validateAndBuildRedirect(template, "webfinger");
      }
    }
    if (encounteredSsrfBlock) {
      return {
        ok: false,
        code: "ssrf_blocked",
        message: "Target server address is not allowed",
      };
    }
  }

  // Step 2: Host-Meta lookup (direct ostatus:subscribe or delegated lrdd WebFinger)
  try {
    const hostMetaRes = await fetchImpl(`https://${domain}/.well-known/host-meta`, {
      headers: {
        Accept: "application/xrd+xml, application/xml, text/xml",
        "User-Agent": userAgent,
      },
    });
    if (hostMetaRes.ok) {
      const xml = await hostMetaRes.text();
      const links = extractHostMetaLinks(xml);

      const directSub = links.find(
        (link) => link.rel === OSTATUS_SUBSCRIBE_REL && link.template?.includes("{uri}"),
      );
      if (directSub?.template) {
        return await validateAndBuildRedirect(directSub.template, "host-meta");
      }

      if (params.acct) {
        const lrdd = links.find(
          (link) => link.rel.toLowerCase() === "lrdd" && link.template?.includes("{uri}"),
        );
        if (lrdd?.template) {
          const lrddUrlStr = lrdd.template.replaceAll(
            "{uri}",
            encodeURIComponent(`acct:${params.acct}`),
          );
          try {
            const lrddUrl = new URL(lrddUrlStr);
            if (lrddUrl.protocol === "https:" && !lrddUrl.username && !lrddUrl.password) {
              const lrddHost = lrddUrl.hostname.toLowerCase();
              if (lrddHost !== localHost) {
                const lrddRes = await fetchSafeJson(
                  lrddUrl.href,
                  "application/jrd+json, application/json",
                );
                if (encounteredSsrfBlock) {
                  return {
                    ok: false,
                    code: "ssrf_blocked",
                    message: "Target server address is not allowed",
                  };
                }
                if (lrddRes.ok) {
                  const template = findSubscribeTemplateInJrd(lrddRes.data);
                  if (template) {
                    allowedHosts.add(lrddHost);
                    return await validateAndBuildRedirect(template, "lrdd");
                  }
                }
              }
            }
          } catch {
            // ignore invalid lrdd template
          }
        }
      }
    }
  } catch (err) {
    if (err instanceof SsrfBlockedError) {
      return {
        ok: false,
        code: "ssrf_blocked",
        message: "Target server address is not allowed",
      };
    }
    encounteredNetworkError = true;
  }

  // Step 3: NodeInfo discovery fallback (enables domain-only input for Misskey/Mastodon/Pleroma/GoToSocial/etc.)
  const nodeInfoIndex = await fetchSafeJson(
    `https://${domain}/.well-known/nodeinfo`,
    "application/json",
  );
  if (encounteredSsrfBlock) {
    return {
      ok: false,
      code: "ssrf_blocked",
      message: "Target server address is not allowed",
    };
  }
  if (nodeInfoIndex.ok && nodeInfoIndex.data && typeof nodeInfoIndex.data === "object") {
    const links = (nodeInfoIndex.data as { links?: unknown }).links;
    if (Array.isArray(links)) {
      const link21 = (links as JrdLink[]).find(
        (l) => l?.rel === NODEINFO_21_REL && typeof l.href === "string",
      );
      const link20 = (links as JrdLink[]).find(
        (l) => l?.rel === NODEINFO_20_REL && typeof l.href === "string",
      );
      const href = (link21?.href ?? link20?.href) as string | undefined;
      if (href) {
        try {
          const hrefUrl = new URL(href);
          if (
            hrefUrl.protocol === "https:" &&
            isHostWithinAllowed(hrefUrl.hostname.toLowerCase(), allowedHosts)
          ) {
            const nodeInfoDoc = await fetchSafeJson(hrefUrl.href, "application/json");
            if (
              nodeInfoDoc.ok &&
              nodeInfoDoc.data &&
              typeof nodeInfoDoc.data === "object"
            ) {
              const software = (nodeInfoDoc.data as { software?: { name?: unknown } }).software;
              if (typeof software?.name === "string") {
                const fallbackTemplate = buildFallbackTemplateForSoftware(software.name, domain);
                if (fallbackTemplate) {
                  return await validateAndBuildRedirect(fallbackTemplate, "nodeinfo");
                }
              }
            }
          }
        } catch {
          // ignore malformed nodeinfo href
        }
      }
    }
  }

  return {
    ok: false,
    code: encounteredNetworkError ? "network_error" : "not_found",
    message: encounteredNetworkError
      ? "Could not reach the remote Fediverse server"
      : "Remote follow endpoint was not found on the specified server",
  };
}

export type ResolveActorUriResult =
  | { ok: true; actorUri: string; domain: string }
  | { ok: false; code: "invalid_input" | "self_domain" | "not_found" | "ssrf_blocked" };

function findSelfActorHrefInJrd(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const links = (data as { links?: unknown }).links;
  if (!Array.isArray(links)) return null;
  for (const item of links as JrdLink[]) {
    if (!item || typeof item !== "object" || item.rel !== "self" || typeof item.href !== "string") {
      continue;
    }
    const type = typeof (item as { type?: unknown }).type === "string"
      ? ((item as { type: string }).type).toLowerCase()
      : "";
    if (
      type.includes("application/activity+json") ||
      type.includes("application/ld+json")
    ) {
      return item.href;
    }
  }
  return null;
}

/**
 * Resolves an operator-supplied Actor URI (`https://host/users/...`) or Fediverse handle
 * (`@user@domain`, `user@domain`, `https://domain/@user`) to a normalized Actor URI for account blocking.
 */
export async function resolveActorUriForBlock(params: {
  rawInput: string;
  localHost: string;
  allowPrivateAddress?: boolean;
  safeFetch?: typeof fetch;
  validateUrl?: (url: string) => Promise<unknown>;
  userAgent?: string;
}): Promise<ResolveActorUriResult> {
  const trimmed = params.rawInput.trim();
  if (!trimmed || trimmed.length > 512) {
    return { ok: false, code: "invalid_input" };
  }

  const localHost = params.localHost.toLowerCase();
  const validateUrlImpl =
    params.validateUrl ??
    ((url: string) =>
      validateRemoteUrl(url, { allowPrivateAddress: Boolean(params.allowPrivateAddress) }));

  // Direct Actor URI (non-root HTTPS URL that is not a /@handle profile shortcut)
  if (/^https?:\/\//i.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return { ok: false, code: "invalid_input" };
    }
    if (!params.allowPrivateAddress && url.protocol !== "https:") {
      return { ok: false, code: "invalid_input" };
    }
    if (url.username || url.password) {
      return { ok: false, code: "invalid_input" };
    }
    const host = url.hostname.toLowerCase();
    if (host === localHost) {
      return { ok: false, code: "self_domain" };
    }

    const isProfileShortcut = /^\/@([a-zA-Z0-9._-]{1,100})\/?$/.test(url.pathname);
    if (!isProfileShortcut && url.pathname !== "/" && url.pathname.length > 1) {
      try {
        await validateUrlImpl(url.href);
      } catch (err) {
        if (err instanceof SsrfBlockedError) {
          return { ok: false, code: "ssrf_blocked" };
        }
        return { ok: false, code: "invalid_input" };
      }
      url.hash = "";
      return { ok: true, actorUri: url.href, domain: host };
    }
  }

  // Handle (`@user@domain`, `user@domain`) or `/@user` shortcut -> resolve via WebFinger
  const parsed = parseRemoteFollowInput(trimmed);
  if (!parsed?.acct) {
    return { ok: false, code: "invalid_input" };
  }
  if (parsed.domain === localHost) {
    return { ok: false, code: "self_domain" };
  }

  const fetchImpl = params.safeFetch ?? createRemoteFollowSafeFetch();
  const userAgent = params.userAgent ?? APP_USER_AGENT_SOFTWARE;
  const wfUrl = `https://${parsed.domain}/.well-known/webfinger?resource=${encodeURIComponent(`acct:${parsed.acct}`)}`;

  try {
    const res = await fetchImpl(wfUrl, {
      headers: {
        Accept: "application/jrd+json, application/json",
        "User-Agent": userAgent,
      },
    });
    if (!res.ok) {
      return { ok: false, code: "not_found" };
    }
    const jrd: unknown = await res.json();
    const selfHref = findSelfActorHrefInJrd(jrd);
    if (!selfHref) {
      return { ok: false, code: "not_found" };
    }
    const actorUrl = new URL(selfHref);
    if (!params.allowPrivateAddress && actorUrl.protocol !== "https:") {
      return { ok: false, code: "invalid_input" };
    }
    if (actorUrl.username || actorUrl.password) {
      return { ok: false, code: "invalid_input" };
    }
    const resolvedHost = actorUrl.hostname.toLowerCase();
    if (resolvedHost === localHost) {
      return { ok: false, code: "self_domain" };
    }
    if (!isHostWithinAllowed(resolvedHost, new Set([parsed.domain]))) {
      return { ok: false, code: "invalid_input" };
    }
    await validateUrlImpl(actorUrl.href);
    actorUrl.hash = "";
    return { ok: true, actorUri: actorUrl.href, domain: resolvedHost };
  } catch (err) {
    if (err instanceof SsrfBlockedError) {
      return { ok: false, code: "ssrf_blocked" };
    }
    return { ok: false, code: "not_found" };
  }
}
