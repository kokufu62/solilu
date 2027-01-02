import http from "node:http";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { LocalMediaStorage } from "../src/media/storage.js";
import {
  decryptSecret,
  encryptSecret,
  generateActorKeyPairPem,
  importActorKeyPairFromPem,
} from "../src/security/crypto.js";
import { getClientIp } from "../src/security/rate-limit.js";
import {
  extractHashtags,
  formatHtmlForActivityPub,
  renderMarkdownToSafeHtml,
  sanitizePlainText,
} from "../src/security/sanitize.js";
import {
  createSafeFetch,
  isBlockedIp,
  SsrfBlockedError,
  validateRemoteUrl,
} from "../src/security/ssrf.js";
import { sanitizeReturnTo } from "../src/web/routes/admin.js";

describe("Security: SSRF & DNS rebinding protection", () => {
  it("blocks RFC 1918, loopback, link-local, GCP metadata, and IPv6 private addresses", () => {
    const blocked = [
      "127.0.0.1",
      "127.255.255.254",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254", // GCP metadata IP
      "0.0.0.0",
      "100.64.0.1",
      "::1",
      "::",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:10.0.0.5",
      "::127.0.0.1",
      "2002:7f00:1::1",
      "2001:0:4136:e378::1",
      "64:ff9b:1::1",
    ];
    for (const ip of blocked) {
      expect(isBlockedIp(ip), `Expected ${ip} to be blocked`).toBe(true);
    }
  });

  it("allows valid public IPv4 and IPv6 addresses", () => {
    expect(isBlockedIp("93.184.216.34")).toBe(false);
    expect(isBlockedIp("1.1.1.1")).toBe(false);
    expect(isBlockedIp("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);
  });

  it("rejects non-HTTPS URLs, metadata hostnames, and DNS resolving to private IPs", async () => {
    await expect(validateRemoteUrl("http://example.com/actor")).rejects.toThrow(
      SsrfBlockedError,
    );
    await expect(
      validateRemoteUrl("https://metadata.google.internal/computeMetadata/v1/"),
    ).rejects.toThrow(SsrfBlockedError);
    await expect(validateRemoteUrl("https://user:pass@example.com/")).rejects.toThrow(
      SsrfBlockedError,
    );
    await expect(
      validateRemoteUrl("https://rebind.example/actor", {
        lookupFn: async () => [{ address: "169.254.169.254", family: 4 }],
      }),
    ).rejects.toThrow(SsrfBlockedError);

    const safe = await validateRemoteUrl("https://mastodon.example/users/bob", {
      lookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
    });
    expect(safe.address).toBe("93.184.216.34");
    expect(safe.family).toBe(4);
  });
});

describe("Security: Actor private key encryption & WebCrypto import", () => {
  const masterKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

  it("encrypts and decrypts secrets with AES-256-GCM", () => {
    const secret = "-----BEGIN PRIVATE KEY-----\nsuper-secret\n-----END PRIVATE KEY-----";
    const encrypted = encryptSecret(secret, masterKey);
    expect(encrypted.encryptedPrivateKey).not.toContain("super-secret");
    expect(decryptSecret(encrypted, masterKey)).toBe(secret);
  });

  it("generates and re-imports RSA-2048 and Ed25519 key pairs", async () => {
    const rsa = await generateActorKeyPairPem("RSASSA-PKCS1-v1_5");
    const rsaPair = await importActorKeyPairFromPem(
      rsa.algorithm,
      rsa.publicKeyPem,
      rsa.privateKeyPem,
    );
    expect(rsaPair.privateKey.type).toBe("private");
    expect(rsaPair.publicKey.type).toBe("public");

    const ed = await generateActorKeyPairPem("Ed25519");
    const edPair = await importActorKeyPairFromPem(
      ed.algorithm,
      ed.publicKeyPem,
      ed.privateKeyPem,
    );
    expect(edPair.privateKey.algorithm.name).toBe("Ed25519");
  });
});

describe("Security: Markdown rendering, hashtag extraction & XSS sanitization", () => {
  it("strips XSS vectors and remote img tags while linking hashtags safely", () => {
    const md = `Hello #Solilu #日本語テスト!\n\n<script>alert(1)</script><img src="https://evil.example/a.png" onerror="alert(2)">\n\n[click](javascript:alert(3))`;
    const tags = extractHashtags(md);
    expect(tags).toEqual(["solilu", "日本語テスト"]);

    const html = renderMarkdownToSafeHtml(md, "https://solilu.example");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<img");
    expect(html).toContain('rel="tag"');
    expect(html).toContain("https://solilu.example/tags/solilu");
  });

  it("supports minimal practical text formatting and <ruby> with automatic <rp> fallback", () => {
    const md = [
      "**太字** *斜体* ~~打消~~ <s>取消</s> <u>下線</u> <small>補足</small> m<sup>2</sup> H<sub>2</sub>O",
      "",
      "---",
      "",
      "<ruby>東京<rt>とうきょう</rt></ruby> / <ruby>大阪<rp>（</rp><rt>おおさか</rt><rp>）</rp></ruby>",
      "",
      "Inline code: `<ruby>変換しない<rt>テスト</rt></ruby>`",
    ].join("\n");

    const html = renderMarkdownToSafeHtml(md, "https://solilu.example");
    expect(html).toContain("<strong>太字</strong>");
    expect(html).toContain("<em>斜体</em>");
    expect(html).toContain("<del>打消</del>");
    expect(html).toContain("<s>取消</s>");
    expect(html).toContain("<u>下線</u>");
    expect(html).toContain("<small>補足</small>");
    expect(html).toContain("m<sup>2</sup>");
    expect(html).toContain("H<sub>2</sub>O");
    expect(html).toContain("<hr");

    // Auto <rp> fallback for <ruby> without <rp>, preserving custom <rp> without duplication
    expect(html).toContain("<ruby>東京<rp>(</rp><rt>とうきょう</rt><rp>)</rp></ruby>");
    expect(html).toContain("<ruby>大阪<rp>（</rp><rt>おおさか</rt><rp>）</rp></ruby>");

    // Code spans must remain escaped literals
    expect(html).toContain("<code>&lt;ruby&gt;変換しない&lt;rt&gt;テスト&lt;/rt&gt;&lt;/ruby&gt;</code>");
  });

  it("strips attributes and XSS payloads from formatting tags", () => {
    const md = [
      `<ruby onclick="alert(1)" style="color:red">漢字<rt class="evil">かんじ</rt></ruby>`,
      `<small onmouseover="alert(2)">note</small>`,
      `<u style="background:url(javascript:alert(3))">under</u>`,
      `<ruby><script>alert(4)</script>漢字<rt><img src=x onerror=alert(5)>かんじ</rt></ruby>`,
    ].join("\n");

    const html = renderMarkdownToSafeHtml(md, "https://solilu.example");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("onmouseover");
    expect(html).not.toContain("style=");
    expect(html).not.toContain('class="evil"');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).toContain("<ruby>漢字<rp>(</rp><rt>かんじ</rt><rp>)</rp></ruby>");
    expect(html).toContain("<small>note</small>");
    expect(html).toContain("<u>under</u>");
  });

  it("preserves single line breaks, paragraph gaps, and multiple blank lines without altering fenced code blocks", () => {
    const origin = "https://solilu.example";
    expect(renderMarkdownToSafeHtml("A\nB", origin)).toBe("<p>A<br />B</p>");
    expect(renderMarkdownToSafeHtml("A\n\nB", origin)).toBe("<p>A</p>\n<p>B</p>");
    expect(renderMarkdownToSafeHtml("A\n\n\nB", origin)).toBe("<p>A</p>\n<br /><p>B</p>");
    expect(renderMarkdownToSafeHtml("A\r\n\r\n\r\n\r\nB", origin)).toBe(
      "<p>A</p>\n<br /><br /><p>B</p>",
    );
    expect(renderMarkdownToSafeHtml("A\n \n \nB", origin)).toBe("<p>A</p>\n<br /><p>B</p>");
    expect(renderMarkdownToSafeHtml("A\n\n\n- item 1\n- item 2", origin)).toBe(
      "<p>A</p>\n<br /><ul>\n<li>item 1</li>\n<li>item 2</li>\n</ul>",
    );
    expect(renderMarkdownToSafeHtml("```\nline1\n\n\nline2\n```", origin)).toBe(
      "<pre><code>line1\n\n\nline2\n</code></pre>",
    );
    // Caps excessive blank lines safely
    const capped = renderMarkdownToSafeHtml(`A${"\n".repeat(30)}B`, origin);
    expect((capped.match(/<br \/>/g) ?? []).length).toBe(10);
  });

  it("allows headings with automatic h1-level shift, avoids hashtag collision, and converts headings for ActivityPub", () => {
    const origin = "https://solilu.example";

    // Starts at ## -> preserves h2/h3 levels without shifting
    const h2Start = "## Release Notes\n\n### Highlights #solilu\n\nBody text";
    expect(extractHashtags(h2Start)).toEqual(["solilu"]);
    const h2Html = renderMarkdownToSafeHtml(h2Start, origin);
    expect(h2Html).toContain("<h2>Release Notes</h2>");
    expect(h2Html).toContain(
      '<h3>Highlights <a href="https://solilu.example/tags/solilu" rel="tag" class="hashtag">#solilu</a></h3>',
    );
    expect(h2Html).not.toContain("<h1");

    // Contains # (h1) -> shifts all heading levels down by one so page <h1> stays unique
    const h1Start = "# Title\n\n## Section\n\n### Detail";
    expect(extractHashtags(h1Start)).toEqual([]);
    const h1Html = renderMarkdownToSafeHtml(h1Start, origin);
    expect(h1Html).toContain("<h2>Title</h2>");
    expect(h1Html).toContain("<h3>Section</h3>");
    expect(h1Html).toContain("<h4>Detail</h4>");
    expect(h1Html).not.toContain("<h1");

    // Code block containing literal <h1> does not trigger heading level shift
    const withCodeH1 = "## Heading\n\n```html\n<h1>literal</h1>\n```";
    const withCodeH1Html = renderMarkdownToSafeHtml(withCodeH1, origin);
    expect(withCodeH1Html).toContain("<h2>Heading</h2>");
    expect(withCodeH1Html).toContain("&lt;h1&gt;literal&lt;/h1&gt;");

    // ActivityPub fallback turns h1-h6 into bold paragraphs while keeping other markup intact
    const apHtml = formatHtmlForActivityPub(h2Html);
    expect(apHtml).not.toContain("<h2");
    expect(apHtml).not.toContain("<h3");
    expect(apHtml).toContain("<p><strong>Release Notes</strong></p>");
    expect(apHtml).toContain(
      '<p><strong>Highlights <a href="https://solilu.example/tags/solilu" rel="tag" class="hashtag">#solilu</a></strong></p>',
    );
    expect(apHtml).toContain("<p>Body text</p>");
  });

  it("allows GFM tables with whitelisted alignment attributes while stripping XSS payloads", () => {
    const origin = "https://solilu.example";
    const md = [
      "| Name | Count | Note |",
      "| :--- | :---: | ---: |",
      "| Alpha | 10 | **bold** |",
      "",
      `<table onclick="alert(1)"><tr><td align="center" style="color:red">ok</td><td align="bogus">bad-align</td></tr></table>`,
    ].join("\n");

    const html = renderMarkdownToSafeHtml(md, origin);
    expect(html).toContain("<table>");
    expect(html).toContain("<thead>");
    expect(html).toContain("<tbody>");
    expect(html).toContain('<th align="left">Name</th>');
    expect(html).toContain('<th align="center">Count</th>');
    expect(html).toContain('<th align="right">Note</th>');
    expect(html).toContain('<td align="right"><strong>bold</strong></td>');
    expect(html).toContain('<td align="center">ok</td>');
    expect(html).toContain("<td>bad-align</td>");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("style=");
    expect(html).not.toContain("bogus");
  });
});

describe("Security: Hardening regressions (Node 22 safeFetch, path traversal, returnTo, rate-limit IP)", () => {
  it("createSafeFetch works on Node 22+ with custom pinned lookup", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok-from-pinned-ip");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    try {
      const safeFetch = createSafeFetch({ allowPrivateAddress: true, timeoutMs: 5000 });
      const res = await safeFetch(`http://127.0.0.1:${port}/test`);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("ok-from-pinned-ip");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("blocks path traversal and sibling-prefix escapes in LocalMediaStorage", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "solilu-media-test-"));
    const mediaDir = path.join(tmpRoot, "media");
    const siblingDir = path.join(tmpRoot, "media-secret");
    await fs.mkdir(mediaDir, { recursive: true });
    await fs.mkdir(siblingDir, { recursive: true });
    await fs.writeFile(path.join(siblingDir, "secret.txt"), "top-secret");

    try {
      const storage = new LocalMediaStorage(mediaDir, "https://solilu.example");
      expect(await storage.getLocalFile("..../etc/passwd")).toBeNull();
      expect(await storage.getLocalFile("../media-secret/secret.txt")).toBeNull();
      expect(await storage.getLocalFile("posts/../../media-secret/secret.txt")).toBeNull();
      await expect(storage.put("../escape.txt", Buffer.from("x"), "text/plain")).rejects.toThrow();

      const stored = await storage.put("posts/ok.webp", Buffer.from("img"), "image/webp");
      expect(stored.storagePath).toBe("posts/ok.webp");
      expect((await storage.getLocalFile("posts/ok.webp"))?.toString()).toBe("img");
      await storage.delete("posts/ok.webp");
      expect(await storage.getLocalFile("posts/ok.webp")).toBeNull();
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("rejects control-character open redirects in sanitizeReturnTo", () => {
    expect(sanitizeReturnTo("/posts/123?foo=1")).toBe("/posts/123?foo=1");
    expect(sanitizeReturnTo("/\t/evil.example")).toBe("/");
    expect(sanitizeReturnTo("/\r\nLocation: https://evil.example")).toBe("/");
    expect(sanitizeReturnTo("//evil.example")).toBe("/");
    expect(sanitizeReturnTo("/\\evil.example")).toBe("/");
    expect(sanitizeReturnTo("https://evil.example")).toBe("/");
  });

  it("strips HTML tags in sanitizePlainText without double-escaping plain text entities", () => {
    expect(sanitizePlainText("Q&A <b>hi</b> 1 < 2 & \"quote\" 'single'")).toBe(
      `Q&A hi 1 < 2 & "quote" 'single'`,
    );
    expect(sanitizePlainText("<script>alert(1)</script>safe")).toBe("safe");
  });

  it("ignores spoofed X-Real-IP when trustProxy=false and uses rightmost X-Forwarded-For when trustProxy=true", () => {
    const headers = new Headers({
      "x-real-ip": "1.2.3.4",
      "x-forwarded-for": "9.9.9.9, 203.0.113.5",
    });
    expect(getClientIp(headers, false, "198.51.100.1")).toBe("198.51.100.1");
    expect(getClientIp(headers, true, "198.51.100.1")).toBe("203.0.113.5");
  });
});
