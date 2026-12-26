import { marked } from "marked";
import sanitizeHtml from "sanitize-html";

const HASHTAG_REGEX = /(^|[\s(「『【（])#([\p{L}\p{N}_][\p{L}\p{N}_-]{0,49})/gu;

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
  // Replace bare hashtags outside URLs with markdown links before rendering
  const withHashtagLinks = markdown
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

  const rawHtml = marked.parse(withHashtagLinks, {
    async: false,
    breaks: true,
    gfm: true,
  }) as string;

  return sanitizeHtml(rawHtml, {
    allowedTags: [
      "p",
      "br",
      "a",
      "strong",
      "em",
      "del",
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
}

export function sanitizePlainText(input: string, maxLength = 500): string {
  return sanitizeHtml(input, { allowedTags: [], allowedAttributes: {} })
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}
