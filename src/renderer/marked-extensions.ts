import hljs from "highlight.js";
import { markedEmoji } from "marked-emoji";
import type { MarkedExtension, Token } from "marked";
import nameToEmoji from "../generated/name-to-emoji.json";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

/**
 * Phrasing tags that are safe inside a paragraph. Flow and replaced elements
 * (`div`, `canvas`, `video`, …) are escaped when they appear mid-line so the
 * browser does not close the paragraph or swallow the rest of the sentence.
 * Block HTML is left untouched.
 */
const INLINE_PHRASING_TAGS = new Set([
  "a",
  "abbr",
  "b",
  "bdi",
  "bdo",
  "br",
  "cite",
  "code",
  "del",
  "dfn",
  "em",
  "i",
  "ins",
  "kbd",
  "mark",
  "q",
  "s",
  "samp",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "time",
  "u",
  "var",
  "wbr",
]);

/** Marked emits the body of these tags as raw text until the closing tag. */
const RAW_INLINE_TAG = /^(<\/?)(pre|code|kbd|script)(?=[\s>])/i;

function imageTagHasSource(text: string): boolean {
  const match = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(text);
  if (!match) return false;
  const value = match[1] ?? match[2] ?? match[3] ?? "";
  return value.trim().length > 0;
}

function inlineHtmlIsAllowed(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.startsWith("<!--")) return true;
  const match = /^<\/?([a-zA-Z][\w:-]*)/.exec(trimmed);
  if (!match) return false;
  const name = match[1].toLowerCase();
  if (INLINE_PHRASING_TAGS.has(name)) return true;
  return name === "img" && !trimmed.startsWith("</") && imageTagHasSource(trimmed);
}

function nestedTokenLists(token: Token): Token[][] {
  switch (token.type) {
    case "list":
      return [token.items];
    case "table": {
      const lists: Token[][] = [];
      for (const cell of token.header) lists.push(cell.tokens);
      for (const row of token.rows) {
        for (const cell of row) lists.push(cell.tokens);
      }
      return lists;
    }
    default:
      if ("tokens" in token && token.tokens) return [token.tokens];
      return [];
  }
}

function neutralizeInlineHtml(tokens: Token[]): void {
  let hiddenRaw = 0;
  const visit = (list: Token[]) => {
    for (const token of list) {
      if (token.type === "html" && token.block === false) {
        const raw = RAW_INLINE_TAG.exec(token.text.trim());
        const allowed = hiddenRaw === 0 && inlineHtmlIsAllowed(token.text);
        if (!allowed) {
          if (raw?.[1] === "<") hiddenRaw += 1;
          else if (raw && hiddenRaw > 0) hiddenRaw -= 1;
          token.text = escapeHtml(token.text);
        }
      } else if (token.type === "text" && hiddenRaw > 0 && token.escaped) {
        token.escaped = false;
      }
      for (const children of nestedTokenLists(token)) visit(children);
    }
  };
  visit(tokens);
}

const inlineHtmlExtension: MarkedExtension = {
  hooks: {
    processAllTokens(tokens) {
      neutralizeInlineHtml(tokens);
      return tokens;
    },
  },
};

function mermaidSourceAttr(text: string): string {
  try {
    return escapeHtml(encodeURIComponent(text));
  } catch {
    return "";
  }
}

/** Stable id for Motion `layoutId` + host `data-markedly-expand-layout` (ASCII, URL-safe). */
export function mermaidExpandLayoutIdFromSource(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i += 1) {
    h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
  }
  return `markedly-m-${Math.abs(h).toString(36)}`;
}

/** Fences with no ```lang``` still treat obvious Mermaid sources as diagrams (common in READMEs). */
export function firstLineLooksLikeMermaid(text: string): boolean {
  const line = text.trimStart().split(/\r?\n/, 1)[0]?.trim() ?? "";
  return /^(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie|gitGraph|mindmap|timeline|sankey-beta|sankey|block-beta|block|C4Context|C4Container|C4Deployment|C4Dynamic|zenuml|packet-beta|packet|kanban|architecture(?:-beta)?|quadrantChart|requirementDiagram|xychart(?:-beta)?|treemap)\b/i.test(
    line,
  );
}

const underlineExtension: MarkedExtension = {
  extensions: [
    {
      name: "underline",
      level: "inline",
      start(src: string) {
        const index = src.indexOf("++");
        return index === -1 ? undefined : index;
      },
      tokenizer(src: string) {
        const match = /^\+\+([^\n]+?)\+\+/.exec(src);
        if (!match) return;
        return {
          type: "underline",
          raw: match[0],
          text: match[1],
          tokens: this.lexer.inlineTokens(match[1]),
        };
      },
      renderer(token) {
        const inner = token.tokens
          ? this.parser.parseInline(token.tokens)
          : escapeHtml(token.text);
        return `<u>${inner}</u>`;
      },
    },
  ],
};

export const markedRenderingExtensions: MarkedExtension[] = [
  inlineHtmlExtension,
  underlineExtension,
  markedEmoji({
    emojis: nameToEmoji as Record<string, string>,
    renderer(token: { emoji: string }) {
      return token.emoji;
    },
  }),
  {
    gfm: true,
    breaks: false,
    pedantic: false,
    renderer: {
      code({ text, lang }) {
        const langTrimmed = lang?.trim() ?? "";
        if (
          langTrimmed === "mermaid" ||
          (langTrimmed === "" && firstLineLooksLikeMermaid(text))
        ) {
          const expandLayout = escapeHtml(
            mermaidExpandLayoutIdFromSource(text),
          );
          return `<div class="mermaid-host" data-markedly-expand-layout="${expandLayout}"><div class="mermaid" data-mermaid-source="${mermaidSourceAttr(text)}">${escapeHtml(text)}</div></div>`;
        }
        if (langTrimmed && hljs.getLanguage(langTrimmed)) {
          try {
            const highlighted = hljs.highlight(text, {
              language: langTrimmed,
            }).value;
            return `<pre><code class="hljs language-${escapeHtml(langTrimmed)}">${highlighted}</code></pre>`;
          } catch {
            /* fall through */
          }
        }
        return `<pre><code class="hljs">${escapeHtml(text)}</code></pre>`;
      },
    },
  },
];
