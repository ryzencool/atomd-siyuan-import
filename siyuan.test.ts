// SiYuan's trees and databases as notes and tables, and an import into a
// vault made here: what is written, and what a second import does.
import { expect, test } from "nsh/test";
import { type Export, scan } from "./src/export";
import { type Entry, Importer, type Io, assetKey, cover, fileName, icon, relative } from "./src/importer";
import { type Context, document, tagName } from "./src/markdown";
import type { SyNode } from "./src/sy";
import { read, write } from "./src/table";

// ------------------------------------------------------------ trees

let n = 0;
const id = () => `20250101000000-${String(n++).padStart(7, "a")}`;
const text = (data: string): SyNode => ({ Type: "NodeText", Data: data });
const mark = (type: string, content: string, own: Partial<SyNode> = {}): SyNode => ({ Type: "NodeTextMark", TextMarkType: type, TextMarkTextContent: content, ...own });
const p = (...children: SyNode[]): SyNode => ({ ID: id(), Type: "NodeParagraph", Children: children });
const h = (level: number, words: string, own: Partial<SyNode> = {}): SyNode => ({ ID: id(), Type: "NodeHeading", HeadingLevel: level, Children: [text(words)], ...own });
const item = (children: SyNode[], own: Partial<SyNode> = {}): SyNode => ({ ID: id(), Type: "NodeListItem", Children: children, ...own });
const list = (typ: number, items: SyNode[]): SyNode => ({ ID: id(), Type: "NodeList", ListData: { Typ: typ }, Children: items });
const doc = (title: string, children: SyNode[], props: Record<string, string> = {}, docId = id()): SyNode =>
  ({ ID: docId, Type: "NodeDocument", Spec: "2", Properties: { id: docId, title, type: "doc", updated: "20250102030405", ...props }, Children: children });

const cx = (own: Partial<Context> = {}): Context => ({
  ref: (target, label) => `[[N#^${target}${label ? `|${label}` : ""}]]`,
  embed: (target) => `![[N#^${target}]]`,
  anchors: new Set(),
  asset: (src) => (src.startsWith("assets/") ? `../${src}` : null),
  table: (av) => `![[${av}.table]]`,
  dropped: () => {},
  ...own,
});
const md = (children: SyNode[], own?: Partial<Context>) => document(doc("T", children), cx(own));

test("marks, inside out, spaces outside", () => {
  expect(md([p(text("a "), mark("strong", "b "), mark("code", "c&lt;d"), mark("strong em", "e"), text("f"))])).toBe("a **b** `c<d`***e***f");
  expect(md([p(mark("text", "hi", { Properties: { style: "background-color: var(--b3-font-background1);" } }))])).toBe("==hi==");
  expect(md([p(text("x"), mark("strong", "“q”"), text("y"))])).toBe("x<b>“q”</b>y");
  expect(md([p(mark("kbd", "Ctrl"), text("+"), mark("u sup", "u"))])).toBe("`Ctrl`+<u><sup>u</sup></u>");
  expect(md([p(mark("inline-math", "", { TextMarkInlineMathContent: "a^2" }), text(" "), mark("a", "site", { TextMarkAHref: "https://x.y/a b" }))])).toBe("$a^2$ [site](<https://x.y/a b>)");
});

test("tags lose what tags can't hold, and keep apart from the words after", () => {
  expect(md([p(mark("tag", "读书 笔记/书"), text("：好"), text(" "), mark("tag", "a"), text("b"))])).toBe("#读书-笔记/书：好 #a b");
  expect(tagName(" a.b ")).toBe("a-b");
});

test("refs, block links, embeds and memos", () => {
  const target = "20240101000000-abcdefg";
  expect(md([p(mark("block-ref", "see", { TextMarkBlockRefID: target, TextMarkBlockRefSubtype: "s" }), text(" "), mark("a", "there", { TextMarkAHref: `siyuan://blocks/${target}` }))]))
    .toBe(`[[N#^${target}|see]] [[N#^${target}|there]]`);
  const embed: SyNode = { ID: id(), Type: "NodeBlockQueryEmbed", Children: [{ Type: "NodeBlockQueryEmbedScript", Data: `select * from blocks where id='${target}'` }] };
  const sql: SyNode = { ID: id(), Type: "NodeBlockQueryEmbed", Children: [{ Type: "NodeBlockQueryEmbedScript", Data: "SELECT * FROM blocks WHERE type = 'p'" }] };
  const dropped: string[] = [];
  expect(md([embed, sql], { dropped: (kind) => dropped.push(kind) })).toBe(`![[N#^${target}]]\n\n\`\`\`sql\nSELECT * FROM blocks WHERE type = 'p'\n\`\`\``);
  expect(dropped).toEqual(["query"]);
  expect(md([p(mark("inline-memo", "word", { TextMarkInlineMemoContent: "a_esc_newline_note" }))])).toBe("word[^1]\n\n[^1]: a note");
  // A ref to what wasn't imported keeps its words.
  expect(md([p(mark("block-ref", "gone", { TextMarkBlockRefID: target }))], { ref: () => null })).toBe("gone");
});

test("blocks something points at say their id", () => {
  const para = p(text("one"));
  const quote: SyNode = { ID: id(), Type: "NodeBlockquote", Children: [{ Type: "NodeBlockquoteMarker", Data: ">" }, p(text("q"))] };
  const first = p(text("item"));
  const li = item([first]);
  expect(md([para, quote, list(0, [li])], { anchors: new Set([para.ID!, quote.ID!, li.ID!]) }))
    .toBe(`one ^${para.ID}\n\n> q\n\n^${quote.ID}\n\n- item ^${li.ID}`);
});

test("lists, tasks and what hangs under an item", () => {
  const nested = list(0, [item([p(text("in"))])]);
  expect(md([list(1, [item([p(text("one")), nested]), item([p(text("two")), p(text("more"))])])]))
    .toBe("1. one\n   - in\n\n2. two\n\n   more");
  const done: SyNode = { Type: "NodeTaskListItemMarker", TaskListItemChecked: true };
  expect(md([list(3, [item([done, p(text("a"))]), item([{ Type: "NodeTaskListItemMarker" }, p(text("b"))])])])).toBe("- [x] a\n- [ ] b");
  expect(md([p(text("- not a list\n# nor a heading"))])).toBe("\\- not a list\n\\# nor a heading");
});

test("callouts, tabs, super blocks, mind maps", () => {
  const callout: SyNode = { ID: id(), Type: "NodeCallout", CalloutType: "WARNING", CalloutTitle: "Warning", Children: [p(text("mind"))] };
  const titled: SyNode = { ID: id(), Type: "NodeCallout", CalloutType: "NOTE", CalloutTitle: "Read", CalloutTitleExplicit: true, Children: [p(text("x"))] };
  expect(md([callout, titled])).toBe("> [!warning]\n> mind\n\n> [!note] Read\n> x");
  const tabs: SyNode = { ID: id(), Type: "NodeTabs", Children: [{ ID: id(), Type: "NodeTabItem", TabItemTitle: "A", Children: [p(text("a"))] }, { ID: id(), Type: "NodeTabItem", TabItemTitle: "B", Children: [p(text("b"))] }] };
  expect(md([tabs])).toBe("> [!note] A\n> a\n\n> [!note] B\n> b");
  const sb: SyNode = { ID: id(), Type: "NodeSuperBlock", Children: [{ Type: "NodeSuperBlockOpenMarker" }, { Type: "NodeSuperBlockLayoutMarker", Data: "col" }, p(text("l")), p(text("r")), { Type: "NodeSuperBlockCloseMarker" }] };
  expect(md([sb])).toBe("l\n\nr");
  const mind: SyNode = { ID: id(), Type: "NodeMindmap", ListData: {}, Children: [{ ID: id(), Type: "NodeMindmapItem", Children: [p(text("root"))] }] };
  expect(md([mind])).toBe("- root");
});

test("code, math, tables, media and databases", () => {
  const code = (info: string, data: string): SyNode => ({
    ID: id(), Type: "NodeCodeBlock", IsFencedCodeBlock: true,
    Children: [{ Type: "NodeCodeBlockFenceOpenMarker", Data: "```" }, { Type: "NodeCodeBlockFenceInfoMarker", CodeBlockInfo: btoa(info) }, { Type: "NodeCodeBlockCode", Data: data }, { Type: "NodeCodeBlockFenceCloseMarker", Data: "```" }],
  });
  // Code SiYuan draws is kept escaped; the rest as it is.
  expect(md([code("mermaid", "a --&gt; b\n"), code("html", "<b>&lt;</b>\n")])).toBe("```mermaid\na --> b\n```\n\n```html\n<b>&lt;</b>\n```");
  const math: SyNode = { ID: id(), Type: "NodeMathBlock", Children: [{ Type: "NodeMathBlockContent", Data: "x" }] };
  const cell = (...c: SyNode[]): SyNode => ({ Type: "NodeTableCell", Children: c });
  const table: SyNode = {
    ID: id(), Type: "NodeTable", TableAligns: [0, 2],
    Children: [{ Type: "NodeTableHead", Children: [{ Type: "NodeTableRow", Children: [cell(text("a")), cell(text("b"))] }] }, { Type: "NodeTableRow", Children: [cell(text("x|y")), cell(text("1"), { Type: "NodeBr" }, text("2"))] }],
  };
  expect(md([math, table])).toBe("$$\nx\n$$\n\n| a | b |\n| --- | :-: |\n| x\\|y | 1<br>2 |");
  const image: SyNode = { Type: "NodeImage", Children: [{ Type: "NodeBang" }, { Type: "NodeOpenBracket" }, { Type: "NodeLinkText", Data: "pic" }, { Type: "NodeCloseBracket" }, { Type: "NodeOpenParen" }, { Type: "NodeLinkDest", Data: "assets/a b-20250101000000-abcdefg.png" }, { Type: "NodeCloseParen" }] };
  const video: SyNode = { ID: id(), Type: "NodeVideo", Data: '<video controls="controls" src="assets/v.mp4"></video>' };
  const widget: SyNode = { ID: id(), Type: "NodeWidget", Data: '<iframe src="/widgets/w/"></iframe>' };
  const av: SyNode = { ID: id(), Type: "NodeAttributeView", AttributeViewID: "20250101000000-dbdbdbd", AttributeViewType: "table" };
  expect(md([p(image), video, widget, av])).toBe("![pic](../assets/a b-20250101000000-abcdefg.png)\n\n![](../assets/v.mp4)\n\n![[20250101000000-dbdbdbd.table]]");
});

test("names, icons, covers and asset paths", () => {
  expect(fileName(" a/b: c? ", "x")).toBe("a b c");
  expect(fileName("", "Untitled")).toBe("Untitled");
  expect(icon("1f468-200d-1f4bb")).toEqual({ emoji: "👨‍💻" });
  expect(icon("folder/pic.png")).toEqual({ file: "emojis/folder/pic.png" });
  expect(icon("api/icon/getDynamicIcon?type=1")).toBe(null);
  expect(cover('background-image:url("assets/c.png")')).toBe("assets/c.png");
  expect(cover("background-image:linear-gradient(#fff, #000)")).toBe(null);
  expect(assetKey("./assets/a%20b.png?w=1")).toBe("assets/a b.png");
  expect(assetKey("https://x/assets/a.png")).toBe(null);
  expect(relative("S/nb/doc", "S/assets/a b.png")).toBe("../../assets/a%20b.png");
});

// ------------------------------------------------------------ databases

const AV = "20250101000000-avavava";
const AUTHORS = "20250101000000-avauthr";
const database = (own: Record<string, unknown> = {}) => ({
  spec: 3, id: AV, name: "Books",
  keyValues: [
    { key: { id: "k-name", name: "Name", type: "block" }, values: [
      { id: "v1", keyID: "k-name", blockID: "r-doc", block: { id: "20250101000005-boundoc", content: "Bound" } },
      { id: "v2", keyID: "k-name", blockID: "r-loose", isDetached: true, block: { id: "r-loose", content: "Loose one" }, createdAt: 1735689600000 },
    ] },
    { key: { id: "k-tags", name: "Tags", type: "mSelect", options: [{ name: "sf", color: "1" }] }, values: [{ keyID: "k-tags", blockID: "r-loose", type: "mSelect", mSelect: [{ content: "sf", color: "1" }, { content: "old", color: "3" }] }] },
    { key: { id: "k-n", name: "Price", type: "number", numberFormat: "CNY" }, values: [{ keyID: "k-n", blockID: "r-doc", type: "number", number: { content: 12, isNotEmpty: true } }] },
    { key: { id: "k-d", name: "Read", type: "date" }, values: [{ keyID: "k-d", blockID: "r-loose", type: "date", date: { content: new Date(2025, 0, 2).getTime(), isNotEmpty: true, isNotTime: true } }] },
    { key: { id: "k-by", name: "Author", type: "relation", relation: { avID: AUTHORS } }, values: [{ keyID: "k-by", blockID: "r-loose", type: "relation", relation: { blockIDs: ["a-1"] } }] },
    { key: { id: "k-t", name: "Calc", type: "template", template: "{{.x}}" }, values: [] },
    { key: { id: "k-asset", name: "Picture", type: "mAsset" }, values: [{ keyID: "k-asset", blockID: "r-loose", type: "mAsset", mAsset: [{ type: "image", name: "c", content: "assets/c.png" }] }] },
  ],
  views: [
    { id: "v-t", name: "All", type: "table", table: { columns: [{ id: "k-name" }, { id: "k-n", hidden: true }, { id: "k-tags" }] }, itemIds: ["r-loose", "r-doc"] },
    { id: "v-k", name: "Board", type: "kanban", group: { field: "k-tags" }, kanban: { fields: [] } },
    { id: "v-g", name: "Cards", type: "gallery", gallery: { fields: [] } },
  ],
  ...own,
});
const authors = {
  spec: 18, id: AUTHORS, name: "Authors",
  keyValues: [{ key: { id: "a-name", name: "Name", type: "block" }, values: [{ blockID: "a-1", isDetached: true, block: { content: "Verne" } }] }],
  views: [{ id: "va", name: "", type: "table", table: { columns: [] } }],
};

test("a database's columns, rows and views", () => {
  const db = read(database());
  expect(db.items.map((i) => [i.id, i.block, i.title])).toEqual([["r-loose", null, "Loose one"], ["r-doc", "20250101000005-boundoc", "Bound"]]);
  const { text, notes } = write(db, { link: "[[Books.table]]", folder: "S/Books", placed: () => null, labels: { table: "Table" } });
  const lines = text.trim().split("\n").map((l) => JSON.parse(l));
  expect(lines[1].source.notes.where).toEqual({ field: "frontmatter.base", op: "eq", value: "[[Books.table]]" });
  const fields = lines.filter((l) => l.k === "field");
  expect(fields.map((f) => [f.name, f.type, f.bind ?? null])).toEqual([
    ["Name", "text", "file.name"], ["Tags", "multi_select", "fm.tags"], ["Price", "currency", "fm.Price"], ["Read", "date", "fm.Read"],
    ["Author", "link", "fm.Author"], ["Picture", "attachment", "fm.Picture"],
  ]);
  expect(fields[1].opts.options.map((o: { name: string; color: number }) => [o.name, o.color])).toEqual([["sf", 4], ["old", 0]]);
  const views = lines.filter((l) => l.k === "view");
  expect(views.map((v) => [v.name, v.kind])).toEqual([["All", "grid"], ["Board", "kanban"], ["Cards", "grid"]]);
  expect(views[0].rows.hidden).toEqual([fields[2].id]);
  expect(views[1].data.stack).toBe(fields[1].id);
  expect(notes).toEqual([{ kind: "template", name: "Calc" }, { kind: "view", name: "Cards" }]);
});

// ------------------------------------------------------------ the import

const BOX = "20250101000000-boxboxb";
const ROOT = "20250101000001-rootdoc";
const CHILD = "20250101000002-childdc";
const BOUND = "20250101000005-boundoc";
const EMPTY = "20250101000003-emptyfo";
const LEAF = "20250101000004-leafdoc";

function sources(change = "") {
  const target = p(text("target"));
  target.ID = "20250101000009-target1";
  const files: Record<string, string> = {
    "w/x/data-1/.siyuan/conf.json": "{}",
    [`w/x/data-1/${BOX}/.siyuan/conf.json`]: JSON.stringify({ name: "Notes" }),
    [`w/x/data-1/${BOX}/${ROOT}.sy`]: JSON.stringify(doc("Root", [
      p(text(`hi${change}`), text(" "), mark("block-ref", "Child", { TextMarkBlockRefID: CHILD, TextMarkBlockRefSubtype: "d" })),
      { ID: id(), Type: "NodeAttributeView", AttributeViewID: AV },
      p({ Type: "NodeImage", Children: [{ Type: "NodeLinkText", Data: "" }, { Type: "NodeLinkDest", Data: "assets/pic.png" }] }),
    ], { icon: "1f4d6", tags: "a,b c", alias: "R" }, ROOT)),
    [`w/x/data-1/${BOX}/${ROOT}/${CHILD}.sy`]: JSON.stringify(doc("Child", [target, h(2, "Part"), p(mark("block-ref", "back", { TextMarkBlockRefID: "20250101000009-target1" }))], { "custom-mood": "ok", "custom-avs": AV }, CHILD)),
    [`w/x/data-1/${BOX}/${ROOT}/${BOUND}.sy`]: JSON.stringify(doc("Bound", [p(text("row body"))], {}, BOUND)),
    [`w/x/data-1/${BOX}/${EMPTY}.sy`]: JSON.stringify(doc("Folder", [p()], {}, EMPTY)),
    [`w/x/data-1/${BOX}/${EMPTY}/${LEAF}.sy`]: JSON.stringify(doc("Leaf", [p(mark("block-ref", "part", { TextMarkBlockRefID: "PART" }))], {}, LEAF)),
    [`w/x/data-1/storage/av/${AV}.json`]: JSON.stringify(database()),
    [`w/x/data-1/storage/av/${AUTHORS}.json`]: JSON.stringify(authors),
    "w/x/data-1/assets/pic.png": "PNG",
    "w/x/data-1/assets/c.png": "PNG",
  };
  return files;
}

/** A vault in memory with the import's storage. */
function vaultIo(files: Record<string, string>, vault = new Map<string, string>(), ledger = new Map<string, Entry>()) {
  const hash = (s: string) => `h${s.length}:${[...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7)}`;
  const io: Io = {
    paths: async () => [...vault.keys()],
    noted: async () => {
      const out = new Map<string, string>();
      for (const [path, t] of vault) {
        const a = /^siyuan-id: "?([^"\n]+)/m.exec(t);
        const r = /^siyuan-row: "?([^"\n]+)/m.exec(t);
        if (a) out.set(a[1], path);
        if (r) out.set(`row-${r[1]}`, path);
      }
      return out;
    },
    read: async (path) => (vault.has(path) ? { text: vault.get(path)!, hash: hash(vault.get(path)!) } : null),
    apply: async (ops) =>
      ops.map((op) => {
        if (!("ifHash" in op && op.ifHash) && vault.has(op.path)) return { error: "exists", taken: true };
        const t = "from" in op ? files[op.from] : op.text;
        vault.set(op.path, t);
        return { hash: hash(t) };
      }),
    source: async (path) => files[path],
    entries: async () => new Map(ledger),
    save: async (list) => list.forEach(([k, v]) => ledger.set(k, v)),
  };
  return { io, vault, ledger };
}

const options = { folder: "S", mode: "update" as const, boxes: new Set([BOX]), labels: { untitled: "Untitled", table: "Table" }, progress: () => {}, stopped: () => false };

async function exported(files: Record<string, string>): Promise<Export> {
  return scan("w/x", Object.keys(files), async (path) => files[path]);
}

test("an export as notes, a table and its rows", async () => {
  const files = sources();
  const ex = await exported(files);
  expect(ex.boxes.map((b) => b.name)).toEqual(["Notes"]);
  const { io, vault } = vaultIo(files);
  const report = await new Importer(ex, io, options).run();
  expect(report.issues.map((i) => i.kind).sort()).toEqual(["ref", "template", "view"]);
  expect([...vault.keys()].sort()).toEqual([
    "S/Notes/Folder/Leaf.md",
    "S/Notes/Root/Books.table",
    "S/Notes/Root/Books/Loose one.md",
    "S/Notes/Root/Bound.md",
    "S/Notes/Root/Child.md",
    "S/Notes/Root/Root.md",
    "S/assets/c.png",
    "S/assets/pic.png",
  ]);
  expect(vault.get("S/Notes/Root/Root.md")).toBe([
    "---",
    'siyuan-id: "20250101000001-rootdoc"',
    "aliases:",
    "  - Root",
    "  - R",
    "tags:",
    "  - a",
    "  - b-c",
    "icon: 📖",
    "created: 2025-01-01T00:00:01",
    "updated: 2025-01-02T03:04:05",
    "---",
    "hi [[Child]]",
    "",
    "![[Books.table]]",
    "",
    "![](../../assets/pic.png)",
    "",
  ].join("\n").replace("aliases:\n  - Root\n  - R", "aliases:\n  - R"));
  const child = vault.get("S/Notes/Root/Child.md")!;
  expect(child).toContain("mood: ok\n");
  expect(child).not.toContain("avs");
  expect(child).toContain("target ^20250101000009-target1\n\n## Part\n\n[[#^20250101000009-target1|back]]");
  // The row bound to a document is that document, with its values.
  expect(vault.get("S/Notes/Root/Bound.md")).toContain('base: "[[Books.table]]"\n');
  expect(vault.get("S/Notes/Root/Bound.md")).toContain("Price: 12\n");
  expect(vault.get("S/Notes/Root/Books/Loose one.md")).toBe([
    "---", 'siyuan-row: r-loose', 'base: "[[Books.table]]"', "tags:", "  - sf", "  - old", "Read: 2025-01-02", "Picture:", '  - "[[S/assets/c.png]]"', "---", "",
  ].join("\n"));
  // A folder of documents that says nothing is only a folder.
  expect(vault.has("S/Notes/Folder/Folder.md")).toBe(false);
  expect(vault.get("S/Notes/Folder/Leaf.md")).toContain("\npart\n");
});

test("again: nothing changed is left; a change here stays; a moved note is found", async () => {
  const { io, vault, ledger } = vaultIo(sources());
  await new Importer(await exported(sources()), io, options).run();
  const again = await new Importer(await exported(sources()), io, options).run();
  expect([again.notes, again.tables, again.same]).toEqual([0, 0, 6]);

  vault.set("S/Notes/Root/Child.md", `${vault.get("S/Notes/Root/Child.md")}mine\n`);
  vault.set("S/Moved.md", vault.get("S/Notes/Root/Root.md")!);
  vault.delete("S/Notes/Root/Root.md");
  const files = sources(" there");
  const third = await new Importer(await exported(files), vaultIo(files, vault, ledger).io, options).run();
  expect(third.issues.filter((i) => i.kind === "kept").map((i) => i.where)).toEqual(["S/Notes/Root/Child.md"]);
  expect(vault.get("S/Moved.md")).toContain("hi there [[Child]]");
  expect(vault.has("S/Notes/Root/Root.md")).toBe(false);

  const copy = await new Importer(await exported(files), vaultIo(files, vault, ledger).io, { ...options, mode: "copy" }).run();
  expect(copy.notes).toBe(5);
  expect(vault.has("S/Notes 2/Root/Root.md")).toBe(true);
});

test("a document's own export, and an encrypted notebook", async () => {
  const files: Record<string, string> = {
    [`w/x/Page/${ROOT}.sy`]: JSON.stringify(doc("Page", [p(text("solo"))], {}, ROOT)),
    [`w/x/Locked/.siyuan/conf.json`]: JSON.stringify({ name: "Secret", encrypted: true }),
    [`w/x/Locked/${LEAF}.sy`]: "ciphertext",
  };
  const ex = await exported(files);
  expect(ex.boxes.map((b) => [b.name, b.locked])).toEqual([["Page", false], ["Secret", true]]);
  const { io, vault } = vaultIo(files);
  await new Importer(ex, io, { ...options, boxes: new Set(ex.boxes.map((b) => b.id)) }).run();
  expect([...vault.keys()]).toEqual(["S/Page/Page.md"]);
});
