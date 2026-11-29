import { Parser } from "htmlparser2";

export interface XbrlContext {
  id: string;
  instant?: string;
  startDate?: string;
  endDate?: string;
  /** Explicit dimension members keyed by local dimension name, e.g. MaturitiesOrExpirationPeriodsDimension -> WithinOneYear. */
  dims: Record<string, string>;
}

export interface NumericFact {
  kind: "numeric";
  name: string;
  contextRef: string;
  value: number | null;
  scale: number;
  hidden: boolean;
}

export interface TextFact {
  kind: "text";
  name: string;
  contextRef: string;
  text: string;
  hidden: boolean;
}

export type Fact = NumericFact | TextFact;

export interface ParsedIxbrl {
  contexts: Map<string, XbrlContext>;
  facts: Fact[];
  /** Human-readable text of the visible document (no tags, no hidden header). */
  text: string;
}

const BLOCK_TAGS = new Set([
  "p",
  "div",
  "br",
  "tr",
  "table",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "ul",
  "ol",
  "section",
  "article",
  "header",
  "footer",
  "hr",
]);
const CELL_TAGS = new Set(["td", "th"]);
const SKIP_TAGS = new Set(["script", "style", "head", "ix:header", "noscript"]);

/** Strip a namespace prefix: "uk-core:NetAssetsLiabilities" -> "NetAssetsLiabilities". */
export function localName(qname: string): string {
  const i = qname.indexOf(":");
  return i >= 0 ? qname.slice(i + 1) : qname;
}

function isHiddenStyle(style: string | undefined): boolean {
  if (!style) return false;
  return /display\s*:\s*none/i.test(style);
}

/** Parse the displayed text of an ix:nonFraction element into a number, honouring the iXBRL format. */
export function parseIxNumber(raw: string, format: string | undefined): number | null {
  const fmt = localName(format ?? "").toLowerCase();
  const text = raw.replace(/\s+/g, "").trim();
  if (fmt === "nocontent" || fmt === "fixedzero" || fmt === "fixed-zero") return 0;
  if (text === "" || /^[-\u2013\u2014]+$/.test(text)) {
    return fmt.includes("dash") || fmt.includes("zero") || text !== "" ? 0 : null;
  }
  let cleaned: string;
  if (fmt === "numcommadecimal" || fmt === "num-comma-decimal") {
    cleaned = text.replace(/[.\s\u00a0']/g, "").replace(",", ".");
  } else {
    cleaned = text.replace(/[,\s\u00a0']/g, "");
  }
  cleaned = cleaned.replace(/[^0-9.]/g, "");
  if (cleaned === "" || cleaned === ".") return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

interface OpenCapture {
  tag: string;
  depth: number;
  buffer: string;
  attrs: Record<string, string>;
  hidden: boolean;
}

/**
 * Single-pass iXBRL parser: collects contexts, tagged facts and a plain-text rendering.
 * Deliberately small and dependency-light; it handles the conventions used by UK small and
 * micro-entity accounts in the Companies House bulk product.
 */
export function parseIxbrl(html: string): ParsedIxbrl {
  const contexts = new Map<string, XbrlContext>();
  const facts: Fact[] = [];
  const out: string[] = [];

  let depth = 0;
  let skipDepth = 0; // >0 while inside a skipped/hidden subtree
  const skipStack: number[] = [];
  let headerDepth = 0;
  let cellDepth = 0;
  const captures: OpenCapture[] = [];

  let ctx: XbrlContext | null = null;
  let ctxField: "instant" | "startDate" | "endDate" | "member" | null = null;
  let memberDim = "";
  let ctxText = "";

  const parser = new Parser(
    {
      onopentag(name, attrs) {
        depth++;
        if (name === "ix:header") headerDepth++;
        const hiddenHere = SKIP_TAGS.has(name) || isHiddenStyle(attrs.style);
        if (hiddenHere) {
          skipStack.push(depth);
          skipDepth++;
        }
        if (CELL_TAGS.has(name)) cellDepth++;
        if (skipDepth === 0) {
          if (CELL_TAGS.has(name)) out.push(" | ");
          else if (BLOCK_TAGS.has(name)) out.push(cellDepth > 0 && name !== "table" ? " " : "\n");
        }
        if (name === "xbrli:context" && attrs.id) {
          ctx = { id: attrs.id, dims: {} };
        } else if (ctx && name === "xbrli:instant") {
          ctxField = "instant";
          ctxText = "";
        } else if (ctx && name === "xbrli:startdate") {
          ctxField = "startDate";
          ctxText = "";
        } else if (ctx && name === "xbrli:enddate") {
          ctxField = "endDate";
          ctxText = "";
        } else if (ctx && name === "xbrldi:explicitmember") {
          ctxField = "member";
          memberDim = localName(attrs.dimension ?? "");
          ctxText = "";
        }
        if (name === "ix:nonfraction" || name === "ix:nonnumeric") {
          captures.push({
            tag: name,
            depth,
            buffer: "",
            attrs,
            hidden: headerDepth > 0 || skipDepth > 0,
          });
        }
      },
      ontext(text) {
        if (ctxField) ctxText += text;
        for (const c of captures) c.buffer += text;
        // Source line breaks are just whitespace in HTML; layout comes from block tags only.
        if (skipDepth === 0) out.push(text.replace(/\s+/g, " "));
      },
      onclosetag(name) {
        if (ctx && ctxField) {
          const value = ctxText.trim();
          if (ctxField === "member") ctx.dims[memberDim] = localName(value);
          else ctx[ctxField] = value;
          ctxField = null;
        }
        if (name === "xbrli:context" && ctx) {
          contexts.set(ctx.id, ctx);
          ctx = null;
        }
        const top = captures[captures.length - 1];
        if (top && top.depth === depth && top.tag === name) {
          captures.pop();
          const a = top.attrs;
          const qname = a.name ?? "";
          if (name === "ix:nonfraction") {
            const scale = Number(a.scale ?? "0") || 0;
            let value = parseIxNumber(top.buffer, a.format);
            if (value !== null) {
              value = value * Math.pow(10, scale);
              if (a.sign === "-") value = -value;
              value = Math.round(value * 100) / 100;
            }
            facts.push({
              kind: "numeric",
              name: localName(qname),
              contextRef: a.contextref ?? "",
              value,
              scale,
              hidden: top.hidden,
            });
          } else {
            facts.push({
              kind: "text",
              name: localName(qname),
              contextRef: a.contextref ?? "",
              text: top.buffer.replace(/\s+/g, " ").trim(),
              hidden: top.hidden,
            });
          }
        }
        if (skipStack.length && skipStack[skipStack.length - 1] === depth) {
          skipStack.pop();
          skipDepth--;
        }
        if (CELL_TAGS.has(name)) cellDepth--;
        if (skipDepth === 0 && BLOCK_TAGS.has(name)) {
          out.push(cellDepth > 0 && name !== "table" ? " " : "\n");
        }
        if (name === "ix:header") headerDepth--;
        depth--;
      },
    },
    {
      decodeEntities: true,
      lowerCaseTags: true,
      lowerCaseAttributeNames: true,
      recognizeSelfClosing: true,
    },
  );
  parser.write(html);
  parser.end();

  return { contexts, facts, text: tidyText(out.join("")) };
}

/** Collapse whitespace while keeping line structure and table cell separators readable. */
export function tidyText(s: string): string {
  return s
    .replace(/\u00a0/g, " ")
    .split("\n")
    .map((line) =>
      line
        .replace(/[ \t]+/g, " ")
        .replace(/(\s*\|\s*)+/g, " | ")
        .replace(/^\s*\|\s*/, "")
        .replace(/\s*\|\s*$/, "")
        .trim(),
    )
    .filter((line) => line.length > 0)
    .join("\n");
}
