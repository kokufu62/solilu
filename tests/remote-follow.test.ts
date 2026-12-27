import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import {
  extractHostMetaLinks,
  OSTATUS_SUBSCRIBE_REL,
  parseRemoteFollowInput,
  resolveRemoteSubscribeUrl,
} from "../src/ap/remote-follow.js";
import { initializeSoloInstance } from "../src/cli/init.js";
import { loadConfig } from "../src/config.js";
import { createDatabase } from "../src/db/index.js";
import { actor, blockedDomains } from "../src/db/schema.js";
import { SsrfBlockedError } from "../src/security/ssrf.js";

function makeTestConfig() {
  return loadConfig({
    NODE_ENV: "test",
    APP_ORIGIN: "https://rf.solilu.example",
    DATABASE_URL: "memory",
    APP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    QUEUE_BACKEND: "local",
    MEDIA_BACKEND: "local",
    SKIP_SIGNATURE_VERIFICATION: "true",
    ALLOW_PRIVATE_ADDRESS: "true",
  });
}

const noopValidateUrl = async () => undefined;

describe("Remote Follow (OStatus subscribe)", () => {
  describe("parseRemoteFollowInput", () => {
    it("parses handles, domains, acct URIs, and profile URLs", () => {
      expect(parseRemoteFollowInput("@alice@misskey.io")).toEqual({
        domain: "misskey.io",
        acct: "alice@misskey.io",
      });
      expect(parseRemoteFollowInput("bob@Mastodon.Social")).toEqual({
        domain: "mastodon.social",
        acct: "bob@mastodon.social",
      });
      expect(parseRemoteFollowInput("acct:carol@social.example")).toEqual({
        domain: "social.example",
        acct: "carol@social.example",
      });
      expect(parseRemoteFollowInput("misskey.io")).toEqual({
        domain: "misskey.io",
      });
      expect(parseRemoteFollowInput("https://mastodon.social/")).toEqual({
        domain: "mastodon.social",
      });
      expect(parseRemoteFollowInput("https://mastodon.social/@dave")).toEqual({
        domain: "mastodon.social",
        acct: "dave@mastodon.social",
      });
    });

    it("rejects empty, malformed, local, IP, credentialed, and non-default port inputs", () => {
      const invalid = [
        "",
        "   ",
        "localhost",
        "user@localhost",
        "127.0.0.1",
        "http://169.254.169.254/",
        "server.local",
        "service.internal",
        "notadomain",
        "a@b@example.com",
        "https://user:pass@mastodon.social",
        "https://mastodon.social:8443",
        "mastodon.social/path?x=1",
      ];
      for (const input of invalid) {
        expect(parseRemoteFollowInput(input), `expected null for: ${input}`).toBeNull();
      }
    });
  });

  describe("extractHostMetaLinks", () => {
    it("parses XML Link tags including single quotes and XML entities", () => {
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
        <XRD xmlns="http://docs.oasis-open.org/ns/xri/xrd-1.0">
          <Link rel="lrdd" type="application/xrd+xml" template="https://social.example/.well-known/webfinger?resource={uri}&amp;fmt=jrd" />
          <Link rel='${OSTATUS_SUBSCRIBE_REL}' template='https://social.example/authorize_interaction?uri={uri}'/>
        </XRD>`;
      const links = extractHostMetaLinks(xml);
      expect(links).toHaveLength(2);
      expect(links[0]).toEqual({
        rel: "lrdd",
        template: "https://social.example/.well-known/webfinger?resource={uri}&fmt=jrd",
        href: undefined,
      });
      expect(links[1]).toEqual({
        rel: OSTATUS_SUBSCRIBE_REL,
        template: "https://social.example/authorize_interaction?uri={uri}",
        href: undefined,
      });
    });
  });

  describe("resolveRemoteSubscribeUrl", () => {
    const targetActorUrl = "https://rf.solilu.example/users/solo";

    it("resolves Misskey and Mastodon subscribe templates via WebFinger", async () => {
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url === "https://misskey.example/.well-known/webfinger?resource=acct%3Aalice%40misskey.example") {
          return new Response(
            JSON.stringify({
              subject: "acct:alice@misskey.example",
              links: [
                {
                  rel: OSTATUS_SUBSCRIBE_REL,
                  template: "https://misskey.example/authorize-follow?acct={uri}",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/jrd+json" } },
          );
        }
        return new Response("Not Found", { status: 404 });
      };

      const res = await resolveRemoteSubscribeUrl({
        domain: "misskey.example",
        acct: "alice@misskey.example",
        targetActorUrl,
        localHost: "rf.solilu.example",
        safeFetch: mockFetch,
        validateUrl: noopValidateUrl,
      });

      expect(res).toEqual({
        ok: true,
        redirectUrl: `https://misskey.example/authorize-follow?acct=${encodeURIComponent(targetActorUrl)}`,
        resolvedHost: "misskey.example",
        source: "webfinger",
      });
    });

    it("resolves direct host-meta ostatus:subscribe for domain-only input", async () => {
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url === "https://mastodon.example/.well-known/host-meta") {
          return new Response(
            `<?xml version="1.0"?><XRD><Link rel="${OSTATUS_SUBSCRIBE_REL}" template="https://mastodon.example/authorize_interaction?uri={uri}" /></XRD>`,
            { status: 200, headers: { "Content-Type": "application/xrd+xml" } },
          );
        }
        return new Response("Not Found", { status: 404 });
      };

      const res = await resolveRemoteSubscribeUrl({
        domain: "mastodon.example",
        targetActorUrl,
        localHost: "rf.solilu.example",
        safeFetch: mockFetch,
        validateUrl: noopValidateUrl,
      });

      expect(res).toEqual({
        ok: true,
        redirectUrl: `https://mastodon.example/authorize_interaction?uri=${encodeURIComponent(targetActorUrl)}`,
        resolvedHost: "mastodon.example",
        source: "host-meta",
      });
    });

    it("follows delegated host-meta lrdd to resolve subscribe template on delegated host", async () => {
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url === "https://alias.example/.well-known/host-meta") {
          return new Response(
            `<XRD><Link rel="lrdd" template="https://hub.fedi.example/.well-known/webfinger?resource={uri}" /></XRD>`,
            { status: 200 },
          );
        }
        if (url === "https://hub.fedi.example/.well-known/webfinger?resource=acct%3Abob%40alias.example") {
          return new Response(
            JSON.stringify({
              links: [
                {
                  rel: OSTATUS_SUBSCRIBE_REL,
                  template: "https://hub.fedi.example/authorize_interaction?uri={uri}",
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("Not Found", { status: 404 });
      };

      const res = await resolveRemoteSubscribeUrl({
        domain: "alias.example",
        acct: "bob@alias.example",
        targetActorUrl,
        localHost: "rf.solilu.example",
        safeFetch: mockFetch,
        validateUrl: noopValidateUrl,
      });

      expect(res).toEqual({
        ok: true,
        redirectUrl: `https://hub.fedi.example/authorize_interaction?uri=${encodeURIComponent(targetActorUrl)}`,
        resolvedHost: "hub.fedi.example",
        source: "lrdd",
      });
    });

    it("falls back to NodeInfo software detection for domain-only Misskey / Pleroma servers", async () => {
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url === "https://sharkey.example/.well-known/nodeinfo") {
          return new Response(
            JSON.stringify({
              links: [
                {
                  rel: "http://nodeinfo.diaspora.software/ns/schema/2.1",
                  href: "https://sharkey.example/nodeinfo/2.1",
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url === "https://sharkey.example/nodeinfo/2.1") {
          return new Response(
            JSON.stringify({ software: { name: "sharkey", version: "2026.1.0" } }),
            { status: 200 },
          );
        }
        if (url === "https://akkoma.example/.well-known/nodeinfo") {
          return new Response(
            JSON.stringify({
              links: [
                {
                  rel: "http://nodeinfo.diaspora.software/ns/schema/2.0",
                  href: "https://akkoma.example/nodeinfo/2.0",
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url === "https://akkoma.example/nodeinfo/2.0") {
          return new Response(
            JSON.stringify({ software: { name: "akkoma", version: "3.13" } }),
            { status: 200 },
          );
        }
        return new Response("Not Found", { status: 404 });
      };

      const sharkeyRes = await resolveRemoteSubscribeUrl({
        domain: "sharkey.example",
        targetActorUrl,
        localHost: "rf.solilu.example",
        safeFetch: mockFetch,
        validateUrl: noopValidateUrl,
      });
      expect(sharkeyRes).toEqual({
        ok: true,
        redirectUrl: `https://sharkey.example/authorize-follow?acct=${encodeURIComponent(targetActorUrl)}`,
        resolvedHost: "sharkey.example",
        source: "nodeinfo",
      });

      const akkomaRes = await resolveRemoteSubscribeUrl({
        domain: "akkoma.example",
        targetActorUrl,
        localHost: "rf.solilu.example",
        safeFetch: mockFetch,
        validateUrl: noopValidateUrl,
      });
      expect(akkomaRes).toEqual({
        ok: true,
        redirectUrl: `https://akkoma.example/ostatus_subscribe?acct=${encodeURIComponent(targetActorUrl)}`,
        resolvedHost: "akkoma.example",
        source: "nodeinfo",
      });
    });

    it("blocks open-redirect templates pointing to unrelated domains or non-HTTPS schemes", async () => {
      const evilTemplates = [
        "https://evil-phish.example/steal?uri={uri}",
        "http://victim.example/authorize_interaction?uri={uri}",
        "javascript:alert('{uri}')",
        "https://user:pass@victim.example/authorize_interaction?uri={uri}",
      ];

      for (const template of evilTemplates) {
        const mockFetch: typeof fetch = async (input) => {
          const url = String(input);
          if (url.includes("/.well-known/webfinger")) {
            return new Response(
              JSON.stringify({ links: [{ rel: OSTATUS_SUBSCRIBE_REL, template }] }),
              { status: 200 },
            );
          }
          return new Response("Not Found", { status: 404 });
        };

        const res = await resolveRemoteSubscribeUrl({
          domain: "victim.example",
          acct: "alice@victim.example",
          targetActorUrl,
          localHost: "rf.solilu.example",
          safeFetch: mockFetch,
          validateUrl: noopValidateUrl,
        });
        expect(res.ok, `template should be rejected: ${template}`).toBe(false);
        if (!res.ok) {
          expect(res.code).toBe("invalid_subscribe_url");
        }
      }
    });

    it("propagates SSRF blocks and rejects self-domain", async () => {
      const selfRes = await resolveRemoteSubscribeUrl({
        domain: "rf.solilu.example",
        targetActorUrl,
        localHost: "rf.solilu.example",
        validateUrl: noopValidateUrl,
      });
      expect(selfRes.ok).toBe(false);
      if (!selfRes.ok) expect(selfRes.code).toBe("self_domain");

      const ssrfFetch: typeof fetch = async () => {
        throw new SsrfBlockedError("Blocked private IP");
      };
      const ssrfRes = await resolveRemoteSubscribeUrl({
        domain: "private-target.example",
        acct: "user@private-target.example",
        targetActorUrl,
        localHost: "rf.solilu.example",
        safeFetch: ssrfFetch,
        validateUrl: noopValidateUrl,
      });
      expect(ssrfRes.ok).toBe(false);
      if (!ssrfRes.ok) expect(ssrfRes.code).toBe("ssrf_blocked");
    });
  });

  describe("POST /follow/remote HTTP endpoint & UI", () => {
    it("renders remote follow form in modal, handles JSON & form POST, domain blocks, tombstones, and rate limits", async () => {
      const config = makeTestConfig();
      const dbCtx = await createDatabase("memory");
      await dbCtx.migrate();

      await initializeSoloInstance(dbCtx, config, {
        username: "solo",
        displayName: "Solo",
        siteName: "Solilu RF",
      });

      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url === "https://misskey.example/.well-known/webfinger?resource=acct%3Aalice%40misskey.example") {
          return new Response(
            JSON.stringify({
              links: [
                {
                  rel: OSTATUS_SUBSCRIBE_REL,
                  template: "https://misskey.example/authorize-follow?acct={uri}",
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url === "https://alias-blocked.example/.well-known/host-meta") {
          return new Response(
            `<XRD><Link rel="lrdd" template="https://blocked.example/.well-known/webfinger?resource={uri}" /></XRD>`,
            { status: 200 },
          );
        }
        if (url === "https://blocked.example/.well-known/webfinger?resource=acct%3Auser%40alias-blocked.example") {
          return new Response(
            JSON.stringify({
              links: [
                {
                  rel: OSTATUS_SUBSCRIBE_REL,
                  template: "https://blocked.example/authorize_interaction?uri={uri}",
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("Not Found", { status: 404 });
      };

      const { app } = createApp(dbCtx, config, {
        remoteFollowFetch: mockFetch,
        validateRemoteFollowUrl: noopValidateUrl,
      });

      // 1. Public page includes remote follow form and handle copy fallback
      const homeRes = await app.request("https://rf.solilu.example/");
      expect(homeRes.status).toBe(200);
      const homeHtml = await homeRes.text();
      expect(homeHtml).toContain('action="/follow/remote"');
      expect(homeHtml).toContain("data-remote-follow-form");
      expect(homeHtml).toContain('data-copy-handle="@solo@rf.solilu.example"');

      // 2. JSON API success
      const jsonRes = await app.request("https://rf.solilu.example/follow/remote", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ account: "@alice@misskey.example" }),
      });
      expect(jsonRes.status).toBe(200);
      expect(jsonRes.headers.get("cache-control")).toBe("no-store");
      const jsonData = (await jsonRes.json()) as { redirectUrl: string };
      expect(jsonData.redirectUrl).toBe(
        `https://misskey.example/authorize-follow?acct=${encodeURIComponent("https://rf.solilu.example/users/solo")}`,
      );

      // 3. Progressive-enhancement form POST returns 303 redirect
      const formRes = await app.request("https://rf.solilu.example/follow/remote", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ account: "@alice@misskey.example" }).toString(),
      });
      expect(formRes.status).toBe(303);
      expect(formRes.headers.get("location")).toBe(jsonData.redirectUrl);
      expect(formRes.headers.get("cache-control")).toBe("no-store");

      // 4. Invalid input & self-domain return 400
      const invalidRes = await app.request("https://rf.solilu.example/follow/remote", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ account: "localhost" }),
      });
      expect(invalidRes.status).toBe(400);

      const selfRes = await app.request("https://rf.solilu.example/follow/remote", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ account: "rf.solilu.example" }),
      });
      expect(selfRes.status).toBe(400);

      // 5. Blocked domain (direct, subdomain, and delegated lrdd) returns 403
      await dbCtx.db.insert(blockedDomains).values({ domain: "blocked.example", reason: "spam" });
      for (const blockedAcct of [
        "blocked.example",
        "sub.blocked.example",
        "user@alias-blocked.example",
      ]) {
        const blockedRes = await app.request("https://rf.solilu.example/follow/remote", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ account: blockedAcct }),
        });
        expect(blockedRes.status, `expected 403 for ${blockedAcct}`).toBe(403);
      }

      // 6. Tombstoned actor returns 410
      await dbCtx.db.update(actor).set({ state: "tombstoned" }).where(eq(actor.id, 1));
      const tombRes = await app.request("https://rf.solilu.example/follow/remote", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ account: "@alice@misskey.example" }),
      });
      expect(tombRes.status).toBe(410);

      // 7. Rate limiter triggers 429 after 15 requests from the same IP
      // (We have already sent 8 requests above; sending 8 more should hit 429)
      let got429 = false;
      for (let i = 0; i < 10; i++) {
        const res = await app.request("https://rf.solilu.example/follow/remote", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ account: "invalid" }),
        });
        if (res.status === 429) {
          got429 = true;
          break;
        }
      }
      expect(got429).toBe(true);
    });
  });
});
