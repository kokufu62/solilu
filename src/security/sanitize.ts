import { marked } from "marked";
import sanitizeHtml from "sanitize-html";

const HASHTAG_REGEX = /(^|[\s(「『【（])#([\p{L}\p{N}_][\p{L}\p{N}_-]{0,49})/gu;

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
  // Replace bare hashtags outside code blocks, inline code, and URLs
  const preprocessed = markdown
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
      "span",
    ],
    allowedAttributes: {
      a: ["href", "rel", "class"],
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
    },
  }).trim();

  return ensureRubyFallbackRp(sanitized);
}

export function sanitizePlainText(input: string, maxLength = 500): string {
  return sanitizeHtml(input, { allowedTags: [], allowedAttributes: {} })
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}
