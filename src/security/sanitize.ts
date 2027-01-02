import { marked } from "marked";
import sanitizeHtml from "sanitize-html";

const HASHTAG_REGEX = /(^|[\s(「『【（])#([\p{L}\p{N}_][\p{L}\p{N}_-]{0,49})/gu;
const MAX_CONSECUTIVE_EXTRA_BLANK_LINES = 10;

function preserveExtraBlankLines(markdown: string): string {
  const normalized = markdown
    .replace(/\r\n?/g, "\n")
    .replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, "");

  // Leave fenced code blocks untouched while preserving 2+ consecutive blank lines
  // (3+ newlines) as explicit <br> breaks between blocks.
  return normalized
    .split(/(```[\s\S]*?```)/g)
    .map((segment, index) => {
      if (index % 2 === 1) return segment;
      return segment.replace(/\n(?:[ \t]*\n){2,}/g, (match) => {
        const newlineCount = (match.match(/\n/g) ?? []).length;
        const extraBlankLines = Math.min(newlineCount - 2, MAX_CONSECUTIVE_EXTRA_BLANK_LINES);
        return `\n\n${Array(extraBlankLines).fill("<br>").join("\n\n")}\n\n`;
      });
    })
    .join("");
}

function ensureRubyFallbackRp(sanitizedHtml: string): string {
  return sanitizedHtml.replace(/<ruby>([\s\S]*?)<\/ruby>/g, (_full, inner: string) => {
    if (!inner.includes("<rt>") || inner.includes("<rp>")) {
      return `<ruby>${inner}</ruby>`;
    }
    const withRp = inner
      .replace(/<rt>/g, "<rp>(</rp><rt>")
      .replace(/<\/rt>/g, "</rt><rp>)</rp>");
    return `<ruby>${withRp}</ruby>`;
  });
}

/**
 * Keeps page-level <h1> unique by shifting heading levels down by one step
 * whenever sanitized body HTML contains an <h1> (h1->h2, h2->h3, ..., h5/h6->h6).
 * Content that already starts at h2+ keeps its original heading levels.
 */
function normalizeHeadingLevels(sanitizedHtml: string): string {
  if (!/<h1(?:\s|>)/i.test(sanitizedHtml)) {
    return sanitizedHtml;
  }
  return sanitizedHtml.replace(/<(\/?)h([1-6])>/gi, (_full, slash: string, levelStr: string) => {
    const nextLevel = Math.min(Number(levelStr) + 1, 6);
    return `<${slash}h${nextLevel}>`;
  });
}

/**
 * Converts HTML heading tags (h1-h6) to bold paragraphs for ActivityPub Note delivery,
 * so servers that strip heading tags (e.g. Mastodon, Misskey) still render them clearly.
 */
export function formatHtmlForActivityPub(contentHtml: string): string {
  return contentHtml.replace(
    /<h([1-6])(?:\s[^>]*)?>([\s\S]*?)<\/h\1>/gi,
    "<p><strong>$2</strong></p>",
  );
}

export function extractHashtags(markdown: string): string[] {
  // Strip fenced code blocks and inline code before scanning hashtags
  const withoutCode = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/https?:\/\/\S+/g, " ");

  const tags = new Set<string>();
  for (const match of withoutCode.matchAll(HASHTAG_REGEX)) {
    const raw = match[2];
    if (raw) {
      tags.add(raw.toLowerCase());
    }
  }
  return Array.from(tags);
}

export function renderMarkdownToSafeHtml(markdown: string, origin: string): string {
  const withBlankLines = preserveExtraBlankLines(markdown);

  // Replace bare hashtags outside code blocks, inline code, and URLs
  const preprocessed = withBlankLines
    .split(/(```[\s\S]*?```|`[^`]*`|https?:\/\/\S+)/g)
    .map((segment, index) => {
      if (index % 2 === 1) return segment;
      return segment.replace(
        HASHTAG_REGEX,
        (_full, prefix: string, tag: string) =>
          `${prefix}[#${tag}](${origin}/tags/${encodeURIComponent(tag.toLowerCase())})`,
      );
    })
    .join("");

  const rawHtml = marked.parse(preprocessed, {
    async: false,
    breaks: true,
    gfm: true,
  }) as string;

  const sanitized = sanitizeHtml(rawHtml, {
    allowedTags: [
      "p",
      "br",
      "a",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "strong",
      "em",
      "del",
      "s",
      "u",
      "small",
      "sup",
      "sub",
      "ruby",
      "rt",
      "rp",
      "hr",
      "code",
      "pre",
      "blockquote",
      "ul",
      "ol",
      "li",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
      "span",
    ],
    allowedAttributes: {
      a: ["href", "rel", "class"],
      th: ["align"],
      td: ["align"],
      span: ["class"],
    },
    allowedSchemes: ["https", "http"],
    allowedSchemesByTag: {
      a: ["https", "http"],
    },
    transformTags: {
      a: (tagName, attribs) => {
        const href = attribs.href ?? "";
        const isTagLink = href.startsWith(`${origin}/tags/`);
        return {
          tagName,
          attribs: {
            href,
            rel: isTagLink ? "tag" : "nofollow noopener noreferrer",
            ...(isTagLink ? { class: "hashtag" } : {}),
          },
        };
      },
      th: (tagName, attribs) => {
        const align = (attribs.align ?? "").toLowerCase();
        const safeAttribs: sanitizeHtml.Attributes =
          align === "left" || align === "center" || align === "right" ? { align } : {};
        return { tagName, attribs: safeAttribs };
      },
      td: (tagName, attribs) => {
        const align = (attribs.align ?? "").toLowerCase();
        const safeAttribs: sanitizeHtml.Attributes =
          align === "left" || align === "center" || align === "right" ? { align } : {};
        return { tagName, attribs: safeAttribs };
      },
    },
  }).trim();

  return ensureRubyFallbackRp(normalizeHeadingLevels(sanitized));
}

export function sanitizePlainText(input: string, maxLength = 500): string {
  // Strip any HTML tags while decoding entities back to plain text so ActivityPub JSON-LD
  // and Hono JSX do not double-escape '&', '<', or '>'.
  return sanitizeHtml(input, { allowedTags: [], allowedAttributes: {} })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(?:39|x27);/gi, "'")
    .replace(/&amp;/g, "&")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

export function sanitizeReturnTo(raw: string | undefined | null, fallback = "/"): string {
  const trimmed = (raw ?? "").trim();
  // Reject control characters (CR/LF/TAB/etc.) and backslashes to prevent open redirects & header errors
  if (
    !trimmed ||
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /[\x00-\x1f\x7f]/.test(trimmed)
  ) {
    return fallback;
  }
  try {
    const parsed = new URL(trimmed, "https://solilu.invalid");
    if (parsed.origin !== "https://solilu.invalid") return fallback;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

const PROFILE_URL_REGEX = /https?:\/\/[^\s<>"'`\u3000]+/gi;
const TRAILING_URL_PUNCT_REGEX = /[.,!?;:'"」』）】〉》〕\]]+$/;

function escapeHtmlBasic(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function splitUrlTrailingPunctuation(rawUrl: string): { url: string; trailing: string } {
  let url = rawUrl;
  let trailing = "";

  // Strip balanced/unbalanced trailing punctuation carefully
  while (url.length > 0) {
    const punctMatch = TRAILING_URL_PUNCT_REGEX.exec(url);
    if (punctMatch) {
      trailing = punctMatch[0] + trailing;
      url = url.slice(0, -punctMatch[0].length);
      continue;
    }
    if (url.endsWith(")")) {
      const opens = (url.match(/\(/g) ?? []).length;
      const closes = (url.match(/\)/g) ?? []).length;
      if (closes > opens) {
        trailing = ")" + trailing;
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }

  return { url, trailing };
}

/**
 * Renders an operator profile bio (plain text with newlines) into safe HTML
 * with automatic clickable links for http(s) URLs.
 */
export function renderProfileSummaryHtml(summary: string): string {
  if (!summary) return "";
  const normalized = summary.replace(/\r\n?/g, "\n");
  let result = "";
  let lastIndex = 0;

  for (const match of normalized.matchAll(PROFILE_URL_REGEX)) {
    const matchIndex = match.index ?? 0;
    const rawMatched = match[0];
    if (matchIndex > lastIndex) {
      result += escapeHtmlBasic(normalized.slice(lastIndex, matchIndex));
    }

    const { url, trailing } = splitUrlTrailingPunctuation(rawMatched);
    let safeHref: string | null = null;
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        safeHref = parsed.href;
      }
    } catch {
      safeHref = null;
    }

    if (safeHref) {
      const displayLabel = url.replace(/^https?:\/\//i, "").replace(/\/$/, "");
      result += `<a href="${escapeHtmlBasic(safeHref)}" target="_blank" rel="me nofollow noopener noreferrer" class="text-green-700 underline decoration-green-300/80 underline-offset-2 hover:text-green-900 break-all">${escapeHtmlBasic(displayLabel || url)}</a>`;
    } else {
      result += escapeHtmlBasic(url);
    }

    if (trailing) {
      result += escapeHtmlBasic(trailing);
    }
    lastIndex = matchIndex + rawMatched.length;
  }

  if (lastIndex < normalized.length) {
    result += escapeHtmlBasic(normalized.slice(lastIndex));
  }

  const withBreaks = result.replace(/\n/g, "<br>");

  return sanitizeHtml(withBreaks, {
    allowedTags: ["a", "br"],
    allowedAttributes: {
      a: ["href", "target", "rel", "class"],
    },
    allowedSchemes: ["https", "http"],
    allowedSchemesByTag: {
      a: ["https", "http"],
    },
  });
}
