// A SiYuan document's blocks as Markdown. Most have the same thing in
// Markdown; the rest become the nearest thing it has: a super block's
// blocks one after another, a tab a callout of its title, a mind map a
// list, a memo on a word a footnote. Block refs and embeds become wiki
// links to the note and block they name (`[[Note#^id]]`); the blocks
// something points at get their id (`^id`) at the end of their line.
import { type SyNode, bytes, kids, plain, unescape } from "./sy";

export type Dropped = "widget" | "query" | "custom" | "annotation" | "ref" | "embed" | "table" | "asset";

export type Context = {
  /** A wiki link to block `id`, with `label` when it says more; null: the block wasn't imported. */
  ref(id: string, label: string): string | null;
  /** `![[…]]` of block `id`; null: it wasn't imported. */
  embed(id: string): string | null;
  /** The blocks something points at, which say their id. */
  anchors: ReadonlySet<string>;
  /** Where an asset the document names (`assets/…`) is, as a link from
   * the note; null: it isn't an asset, or the export doesn't have it. */
  asset(src: string): string | null;
  /** `![[….table]]` of a database; null: it wasn't imported. */
  table(av: string): string | null;
  /** Told of what has no Markdown, or names what isn't there. */
  dropped(kind: Dropped, detail: string): void;
};

type State = Context & {
  memos: string[];
  labels: Set<string>;
  next: number;
};

/** The document `doc` (a `NodeDocument`) as Markdown, without front matter. */
export function document(doc: SyNode, cx: Context): string {
  const labels = new Set<string>();
  walk(doc, (n) => {
    if (n.Type === "NodeFootnotesDef" || n.Type === "NodeFootnotesRef") labels.add(bytes(n.FootnotesRefLabel).replace(/^\^/, ""));
  });
  const st: State = { ...cx, memos: [], labels, next: 1 };
  const body = blocks(kids(doc), st);
  const notes = st.memos.length ? `\n\n${st.memos.join("\n")}` : "";
  return (body + notes).trim();
}

export function walk(n: SyNode, visit: (n: SyNode) => void) {
  visit(n);
  for (const c of kids(n)) walk(c, visit);
}

// ------------------------------------------------------------ blocks

const SKIP = new Set([
  "NodeKramdownBlockIAL", "NodeBlockquoteMarker", "NodeSuperBlockOpenMarker", "NodeSuperBlockLayoutMarker",
  "NodeSuperBlockCloseMarker", "NodeTaskListItemMarker", "NodeToC", "NodeYamlFrontMatter",
]);

function blocks(nodes: SyNode[], st: State, sep = "\n\n"): string {
  const out: string[] = [];
  for (const n of nodes) {
    if (SKIP.has(n.Type)) continue;
    const md = block(n, st);
    if (md.trim()) out.push(md);
  }
  return out.join(sep);
}

/** `^id` after a block that isn't a line of text. */
const after = (md: string, n: SyNode, st: State) =>
  n.ID && st.anchors.has(n.ID) && md.trim() ? `${md}\n\n^${n.ID}` : md;
/** `^id` at the end of a line of text. */
const tail = (n: SyNode, st: State) => (n.ID && st.anchors.has(n.ID) ? ` ^${n.ID}` : "");

const quote = (md: string, mark = "> ") => md.split("\n").map((l) => (l ? mark + l : mark.trimEnd())).join("\n");

function block(n: SyNode, st: State): string {
  switch (n.Type) {
    case "NodeParagraph": {
      const text = inline(kids(n), st).replace(/^\n+|\n+$/g, "");
      if (!text.trim()) return "";
      return text.split("\n").map(escapeStart).join("\n") + tail(n, st);
    }
    case "NodeHeading": {
      const text = inline(kids(n), st).replace(/\n/g, " ").trim();
      return `${"#".repeat(Math.min(6, Math.max(1, n.HeadingLevel ?? 1)))} ${text}${tail(n, st)}`;
    }
    case "NodeThematicBreak":
      return "---";
    case "NodeBlockquote":
      return after(quote(blocks(kids(n), st)), n, st);
    case "NodeCallout": {
      const type = (n.CalloutType || "note").toLowerCase().replace(/[^a-z0-9-]/g, "") || "note";
      const title = n.CalloutTitleExplicit ? ` ${(n.CalloutTitle ?? "").replace(/\n/g, " ").trim()}` : "";
      const inner = blocks(kids(n), st);
      return after(`> [!${type}]${title}${inner ? `\n${quote(inner)}` : ""}`, n, st);
    }
    case "NodeList":
    case "NodeMindmap":
      return after(list(n, st), n, st);
    case "NodeListItem":
    case "NodeMindmapItem":
      // An item out of a list: as one of its own.
      return list({ Type: "NodeList", ListData: n.ListData, Children: [n] }, st);
    case "NodeCodeBlock":
      return after(code(n), n, st);
    case "NodeMathBlock": {
      const tex = unescape(kids(n).find((c) => c.Type === "NodeMathBlockContent")?.Data ?? "").replace(/^\n+|\n+$/g, "");
      return after(`$$\n${tex}\n$$`, n, st);
    }
    case "NodeTable":
      return after(table(n, st), n, st);
    case "NodeHTMLBlock":
      return after((n.Data ?? "").trim(), n, st);
    case "NodeIFrame":
      return after(media(n, st), n, st);
    case "NodeVideo":
    case "NodeAudio":
      return after(media(n, st), n, st);
    case "NodeWidget":
      st.dropped("widget", src(n.Data ?? "") ?? "");
      return "";
    case "NodeBlockQueryEmbed":
      return after(query(n, st), n, st);
    case "NodeAttributeView": {
      const link = n.AttributeViewID ? st.table(n.AttributeViewID) : null;
      if (!link) st.dropped("table", n.AttributeViewID ?? "");
      return link ? after(link, n, st) : "";
    }
    case "NodeSuperBlock":
      // Rows and columns go one after another.
      return after(blocks(kids(n), st), n, st);
    case "NodeTabs":
      return after(blocks(kids(n), st), n, st);
    case "NodeTabItem": {
      const title = (n.TabItemTitle ?? "").replace(/\n/g, " ").trim();
      const inner = blocks(kids(n).filter((c) => c.Properties?.["tabs-title"] !== "true"), st);
      return after(`> [!note]${title ? ` ${title}` : ""}${inner ? `\n${quote(inner)}` : ""}`, n, st);
    }
    case "NodeFootnotesDefBlock":
      return blocks(kids(n), st, "\n");
    case "NodeFootnotesDef": {
      const label = bytes(n.FootnotesRefLabel).replace(/^\^/, "");
      const inner = blocks(kids(n), st);
      const [first, ...rest] = inner.split("\n");
      return `[^${label}]: ${first ?? ""}${rest.length ? `\n${rest.map((l) => (l ? `    ${l}` : l)).join("\n")}` : ""}`;
    }
    case "NodeLinkRefDefBlock":
      return blocks(kids(n), st, "\n");
    case "NodeLinkRefDef":
      return `[${bytes(n.LinkRefLabel)}]: ${kids(n).map((c) => inline([c], st)).join("")}`;
    case "NodeCustomBlock":
      st.dropped("custom", "");
      return "";
    case "NodeGitConflict":
      return kids(n).map((c) => c.Data ?? "").join("\n");
    case "NodeDocument":
      return blocks(kids(n), st);
    default:
      if (kids(n).length) {
        const inner = kids(n).some((c) => /^Node(Paragraph|Heading|List|Blockquote|CodeBlock|Table)$/.test(c.Type)) ? blocks(kids(n), st) : inline(kids(n), st);
        return after(inner, n, st);
      }
      return n.Data ?? "";
  }
}

/** A paragraph's first characters as text, not as the start of a block. */
function escapeStart(text: string): string {
  return text.replace(/^( {0,3})(#{1,6}(?=\s|$)|>|[-+*](?=\s)|\d{1,9}[.)](?=\s)|={3,}\s*$|-{3,}\s*$)/, "$1\\$2");
}

function list(n: SyNode, st: State): string {
  const data = n.ListData ?? {};
  const items = kids(n).filter((c) => c.Type === "NodeListItem" || c.Type === "NodeMindmapItem");
  // Items one under another, unless one holds blocks a blank line parts.
  const tight = items.every((i) => {
    const parts = kids(i).filter((c) => !SKIP.has(c.Type));
    return parts.length <= 1 || (parts.length === 2 && /^Node(List|Mindmap)$/.test(parts[1].Type));
  });
  let number = data.Start || 1;
  const out = items.map((item) => {
    const own = item.ListData ?? data;
    const ordered = (own.Typ ?? data.Typ) === 1;
    const delimiter = own.Delimiter === 41 ? ")" : ".";
    let marker = ordered ? `${number++}${delimiter} ` : "- ";
    const task = kids(item).find((c) => c.Type === "NodeTaskListItemMarker");
    if (task) {
      const c = task.TaskListItemMarker ? String.fromCharCode(task.TaskListItemMarker) : task.TaskListItemChecked ? "x" : " ";
      marker += `[${c === "X" ? "x" : c}] `;
    }
    const parts = kids(item).filter((c) => !SKIP.has(c.Type));
    // The item's id goes on its first line: Obsidian's block id of an item.
    let body = "";
    parts.forEach((c, i) => {
      let md = block(c, st);
      if (i === 0 && c.Type === "NodeParagraph" && item.ID && st.anchors.has(item.ID) && !(c.ID && st.anchors.has(c.ID))) {
        md = `${md || ""} ^${item.ID}`.trimStart();
      }
      if (!md.trim()) return;
      // A list goes right under the line it hangs from; other blocks after a blank line.
      body += body ? (/^Node(List|Mindmap)$/.test(c.Type) ? "\n" : "\n\n") + md : md;
    });
    if (item.ID && st.anchors.has(item.ID) && parts[0]?.Type !== "NodeParagraph") body = body ? `${body}\n\n^${item.ID}` : `^${item.ID}`;
    const pad = " ".repeat(marker.length);
    const lines = body.split("\n");
    return (marker + (lines[0] ?? "")).trimEnd() + lines.slice(1).map((l) => `\n${l ? pad + l : ""}`).join("");
  });
  return out.join(tight ? "\n" : "\n\n");
}

/** Languages whose code SiYuan keeps with `&lt;` and its kind: those it draws (Lute's `languagesNoHighlight`). */
const DRAWN = new Set(["mermaid", "echarts", "abc", "graphviz", "flowchart", "plantuml", "infographic"]);

function code(n: SyNode): string {
  const info = bytes(kids(n).find((c) => c.Type === "NodeCodeBlockFenceInfoMarker")?.CodeBlockInfo).trim();
  let text = kids(n).find((c) => c.Type === "NodeCodeBlockCode")?.Data ?? "";
  if (DRAWN.has(info.split(/\s/)[0])) text = unescape(text);
  text = text.replace(/\n$/, "");
  const longest = Math.max(2, ...[...text.matchAll(/^\s*(`{3,})/gm)].map((m) => m[1].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${info}\n${text}\n${fence}`;
}

function table(n: SyNode, st: State): string {
  const rows: string[][] = [];
  const visit = (r: SyNode) => {
    if (r.Type === "NodeTableRow") rows.push(kids(r).filter((c) => c.Type === "NodeTableCell").map((c) => cell(c, st)));
    else if (r.Type === "NodeTableHead") kids(r).forEach(visit);
  };
  kids(n).forEach(visit);
  if (!rows.length) return "";
  const width = Math.max(...rows.map((r) => r.length), 1);
  const aligns = n.TableAligns ?? [];
  const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? "").join(" | ")} |`;
  const rule = `|${Array.from({ length: width }, (_, i) => ({ 1: " :-- ", 2: " :-: ", 3: " --: " } as Record<number, string>)[aligns[i]] ?? " --- ").join("|")}|`;
  return [line(rows[0]), rule, ...rows.slice(1).map(line)].join("\n");
}

function cell(c: SyNode, st: State): string {
  return inline(kids(c), st, true).replace(/\n/g, "<br>").replace(/(^|[^\\])\|/g, "$1\\|").trim();
}

/** The `src` of an element written as HTML. */
function src(html: string): string | null {
  const m = /\bsrc\s*=\s*"([^"]*)"|\bsrc\s*=\s*'([^']*)'/i.exec(html);
  return m ? unescape(m[1] ?? m[2] ?? "") : null;
}

function media(n: SyNode, st: State): string {
  const html = (n.Data ?? "").trim();
  const from = src(html);
  if (from && n.Type !== "NodeIFrame") {
    const at = st.asset(from);
    if (at) return `![](${at})`;
    if (/^https?:/i.test(from)) return `![](${destination(from)})`;
  }
  return html;
}

const EMBED = /^\s*select\s+\*\s+from\s+blocks\s+where\s+id\s*=\s*['"]([0-9]{14}-[0-9a-z]{7})['"]\s*;?\s*$/i;

function query(n: SyNode, st: State): string {
  const sql = unescape(kids(n).find((c) => c.Type === "NodeBlockQueryEmbedScript")?.Data ?? "").trim();
  const one = EMBED.exec(sql);
  if (one) {
    const link = st.embed(one[1]);
    if (link) return link;
    st.dropped("embed", one[1]);
    return "";
  }
  // Not SQL: text SiYuan read as an embed (`{{#tags}}`), as it was written.
  if (!/^\s*select\b/i.test(sql)) return `\\{{${sql}}}`;
  st.dropped("query", sql);
  return `\`\`\`sql\n${sql}\n\`\`\``;
}

// ------------------------------------------------------------ text

/** A link's address as Markdown takes it. */
export function destination(url: string): string {
  return /[\s()<>]/.test(url) ? `<${url.replace(/[<>]/g, encodeURIComponent)}>` : url;
}

const fenced = (text: string) => {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const tick = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${tick}${pad}${text}${pad}${tick}`;
};

/** Characters of a tag: letters, digits, `_`, `-`, `/` and emoji; the rest as `-`. */
export function tagName(name: string): string {
  return name.trim().replace(/[^\p{L}\p{N}\p{M}_\-/\p{Extended_Pictographic}\u200d\ufe0f]+/gu, "-").replace(/^-+|-+$/g, "");
}

/** A link to a block of SiYuan: `siyuan://blocks/<id>`. */
const BLOCK_LINK = /^siyuan:\/\/blocks\/(\d{14}-[0-9a-z]{7})\b/;

const PUNCT = /[\p{P}\p{S}]/u;
const SPACE = /\s/;

/** Text in emphasis marks that Markdown reads as such: spaces outside,
 * and HTML where a mark would touch punctuation on the inside and a
 * letter on the outside. */
function wrap(inner: string, raw: string, open: string, close: string, html: string, before: string, next: string): string {
  const lead = /^\s*/.exec(inner)![0];
  const trail = /\s*$/.exec(inner)![0];
  const core = inner.slice(lead.length, inner.length - trail.length);
  if (!core) return inner;
  const prev = lead ? " " : before;
  const after = trail ? " " : next;
  // The text's own first and last characters decide, not marks inside.
  const words = raw.trim() || core;
  const tight = (inside: string, outside: string) => outside !== "" && !SPACE.test(outside) && !PUNCT.test(outside) && PUNCT.test(inside);
  if (open.startsWith("<") || (!tight(words[0], prev) && !tight(words[words.length - 1], after))) {
    return `${lead}${open}${core}${close}${trail}`;
  }
  return `${lead}<${html}>${core}</${html}>${trail}`;
}

const MARKS: Record<string, [string, string, string]> = {
  strong: ["**", "**", "b"],
  em: ["*", "*", "i"],
  s: ["~~", "~~", "s"],
  mark: ["==", "==", "mark"],
  u: ["<u>", "</u>", "u"],
  sup: ["<sup>", "</sup>", "sup"],
  sub: ["<sub>", "</sub>", "sub"],
};

/** The first character a node writes, as its neighbor sees it. */
function edge(n: SyNode | undefined, last: boolean): string {
  if (!n) return "";
  const text = n.Type === "NodeText" ? n.Data ?? "" : n.Type === "NodeTextMark" ? n.TextMarkTextContent ?? "" : "";
  if (n.Type === "NodeTextMark" && /\b(a|block-ref|code|kbd|inline-math|tag)\b/.test(n.TextMarkType ?? "")) return "[";
  if (!text) return n.Type === "NodeText" ? "" : "[";
  return last ? text[text.length - 1] : text[0];
}

function inline(nodes: SyNode[], st: State, inCell = false): string {
  let out = "";
  nodes.forEach((n, i) => {
    out += piece(n, st, edge(nodes[i - 1], true) || out.slice(-1), edge(nodes[i + 1], false), inCell);
  });
  return out.replace(/\u200b/g, "");
}

function piece(n: SyNode, st: State, before: string, next: string, inCell: boolean): string {
  switch (n.Type) {
    case "NodeText":
      return n.Data ?? "";
    case "NodeTextMark":
      return textMark(n, st, before, next, inCell);
    case "NodeBr":
    case "NodeHardBreak":
      return inCell ? "<br>" : "\n";
    case "NodeSoftBreak":
      return "\n";
    case "NodeBackslash":
      return `\\${kids(n).map((c) => c.Data ?? "").join("")}`;
    case "NodeImage":
    case "NodeLink":
      return link(n, st);
    case "NodeKramdownSpanIAL":
    case "NodeHeadingC8hMarker":
    case "NodeTaskListItemMarker":
      return "";
    case "NodeTag":
      return `#${tagName(plain(n))}`;
    case "NodeBlockRef": {
      const id = kids(n).find((c) => c.Type === "NodeBlockRefID")?.Data ?? "";
      const label = kids(n).filter((c) => c.Type === "NodeBlockRefText" || c.Type === "NodeBlockRefDynamicText").map(plain).join("");
      return ref(id, label, st);
    }
    case "NodeFileAnnotationRef": {
      const label = kids(n).filter((c) => c.Type === "NodeFileAnnotationRefText").map(plain).join("");
      const id = kids(n).find((c) => c.Type === "NodeFileAnnotationRefID")?.Data ?? "";
      return annotation(id, label, st);
    }
    case "NodeFootnotesRef":
      return `[^${bytes(n.FootnotesRefLabel).replace(/^\^/, "")}]`;
    case "NodeEmoji":
      return kids(n).map((c) => (c.Type === "NodeEmojiUnicode" ? c.Data ?? "" : c.Type === "NodeEmojiImg" ? `:${/alt="([^"]*)"/.exec(c.Data ?? "")?.[1] ?? "emoji"}:` : c.Data ?? "")).join("");
    case "NodeInlineMath":
      return `$${kids(n).find((c) => c.Type === "NodeInlineMathContent")?.Data ?? ""}$`;
    default:
      return (n.Data ?? "") + kids(n).map((c, i, all) => piece(c, st, edge(all[i - 1], true), edge(all[i + 1], false), inCell)).join("");
  }
}

function ref(id: string, label: string, st: State): string {
  const text = label.replace(/\n/g, " ").trim();
  const link = id ? st.ref(id, text) : null;
  if (link) return link;
  st.dropped("ref", id);
  return text;
}

function annotation(id: string, label: string, st: State): string {
  // `assets/book.pdf/20230101120000-abcdefg`: the file, then the mark in it.
  const file = id.replace(/\/[^/]*$/, "");
  const at = st.asset(file);
  st.dropped("annotation", id);
  const text = label.replace(/[[\]]/g, "\\$&") || file.slice(file.lastIndexOf("/") + 1);
  return at ? `[${text}](${at})` : text;
}

function link(n: SyNode, st: State): string {
  const text = kids(n).filter((c) => c.Type === "NodeLinkText").map((c) => c.Data ?? "").join("");
  let dest = unescape(kids(n).find((c) => c.Type === "NodeLinkDest")?.Data ?? "");
  const title = kids(n).find((c) => c.Type === "NodeLinkTitle")?.Data ?? "";
  const image = n.Type === "NodeImage";
  const block = image ? null : BLOCK_LINK.exec(dest);
  if (block) return ref(block[1], text, st);
  const at = st.asset(dest);
  if (at) dest = at;
  else dest = destination(dest);
  const said = title ? ` "${title.replace(/"/g, '\\"')}"` : "";
  return `${image ? "!" : ""}[${text.replace(/[[\]]/g, "\\$&")}](${dest}${said})`;
}

function textMark(n: SyNode, st: State, before: string, next: string, inCell: boolean): string {
  const types = new Set((n.TextMarkType ?? "").split(" ").filter(Boolean));
  let text = n.TextMarkTextContent ?? "";
  let out: string;
  if (types.has("inline-math")) {
    let tex = (n.TextMarkInlineMathContent ?? "").replace(/_esc_newline_/g, " ").trim();
    if (inCell) tex = tex.replace(/\n/g, " ");
    out = `$${tex}$`;
  } else if (types.has("code") || types.has("kbd")) {
    // A key has no Markdown of its own: as code it reads the same anywhere.
    out = fenced(unescape(text));
  } else if (types.has("tag")) {
    // A letter right after would be read as more of the tag.
    return `#${tagName(text)}${/^[\p{L}\p{N}_\-/]/u.test(next) ? " " : ""}`;
  } else {
    out = text;
  }
  // Inside out: what draws the text, then the link around it.
  const style = n.Properties?.style ?? "";
  if (types.has("text") && /background-color/.test(style) && !types.has("mark")) types.add("mark");
  for (const type of ["sub", "sup", "u", "s", "mark", "em", "strong"]) {
    if (!types.has(type)) continue;
    const [open, close, html] = MARKS[type];
    out = wrap(out, text, open, close, html, before, next);
  }
  if (types.has("block-ref")) {
    return ref(n.TextMarkBlockRefID ?? "", plain(n), st);
  }
  if (types.has("file-annotation-ref")) {
    return annotation(n.TextMarkFileAnnotationRefID ?? "", text, st);
  }
  if (types.has("a")) {
    const href = unescape(n.TextMarkAHref ?? "");
    const block = BLOCK_LINK.exec(href);
    if (block) return ref(block[1], plain(n), st);
    const at = st.asset(href);
    const title = n.TextMarkATitle ? ` "${unescape(n.TextMarkATitle).replace(/"/g, '\\"')}"` : "";
    const label = types.has("code") || types.has("kbd") || types.has("inline-math") ? out : out.replace(/[[\]]/g, "\\$&");
    out = `[${label}](${at ?? destination(href)}${title})`;
  }
  if (types.has("inline-memo")) {
    const memo = (n.TextMarkInlineMemoContent ?? "").replace(/_esc_newline_/g, " ").replace(/\s+/g, " ").trim();
    if (memo) {
      let label = String(st.next++);
      while (st.labels.has(label)) label = String(st.next++);
      st.labels.add(label);
      st.memos.push(`[^${label}]: ${memo}`);
      out += `[^${label}]`;
    }
  }
  return out;
}
