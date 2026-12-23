// The import itself: the notebooks chosen, document by document, into the
// vault. Every name is known before the first note is written (the export
// is all here), so links are written as they are, not filled in later.
import { type Box, type Detail, type Doc, type Export, type Facts, ID_LENGTH, detail, facts, parse } from "./export";
import { type Context, type Dropped, destination, document, tagName } from "./markdown";
import { type SyNode, idTime, kids, plain, stamp } from "./sy";
import { pause } from "./pause";
import { type Column, type Database, type Item, type J, type Note, TAKEN, read as readDatabase, value, write as writeTable } from "./table";
import { type Yaml, frontMatter } from "./yaml";

/** Files per call that makes them, and the text that sends one sooner. */
const BATCH = 200;
const BATCH_SIZE = 4 << 20;

export type Mode = "update" | "skip" | "copy";

/** What the last import wrote of a document, a row or a table. */
export type Entry = { path: string; hash: string };

export type Io = {
  /** Every file of the vault. */
  paths(): Promise<string[]>;
  /** The notes that say which document of SiYuan they are (`siyuan-id`),
   * and which row of a database (`siyuan-row`, as `row-<id>`). */
  noted(): Promise<Map<string, string>>;
  read(path: string): Promise<{ text: string; hash: string } | null>;
  /** Makes each file in one go: `text` new (`ifHash`: over that version),
   * or a copy of the export's file `from`. Each answers in order. */
  apply(ops: Op[]): Promise<Applied[]>;
  /** The export's file `path`. */
  source(path: string): Promise<string>;
  entries(): Promise<Map<string, Entry>>;
  save(entries: [string, Entry][]): Promise<void>;
};

export type Op = { path: string; text: string; ifHash?: string } | { path: string; from: string };
/** `taken`: a new file's path is in use. */
export type Applied = { hash: string } | { error: string; taken?: boolean };

export type Issue = {
  kind: "failed" | "kept" | "asset" | "ref" | "query" | "widget" | "annotation" | "template" | "rollup" | "view";
  /** The document or database. */
  where: string;
  detail: string;
};

export type Report = { notes: number; tables: number; same: number; stopped: boolean; issues: Issue[]; first: string | null };

export type Labels = { untitled: string; table: string };

export type Options = {
  folder: string;
  mode: Mode;
  /** The notebooks to import, by id. */
  boxes: Set<string>;
  labels: Labels;
  progress(done: number, total: number): void;
  stopped(): boolean;
};

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** `title` as a file's name, links and every system take it. */
export function fileName(title: string, untitled: string): string {
  let out = title.replace(/[\\/:*?"<>|#^[\]\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "");
  // 200 bytes: what file systems take, with room for a number and an ending.
  let bytes = 0;
  let end = 0;
  for (const c of out) {
    const n = c.codePointAt(0)!;
    bytes += n < 0x80 ? 1 : n < 0x800 ? 2 : n < 0x10000 ? 3 : 4;
    if (bytes > 200) break;
    end += c.length;
  }
  out = out.slice(0, end).trim();
  if (/^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(out)) out = `${out}_`;
  return out || untitled;
}

/** A doc's icon: an emoji's code points (`1f680`, `1f468-200d-1f4bb`), or a picture of `emojis/`. */
export function icon(raw: string | undefined): { emoji: string } | { file: string } | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  if (/^[0-9a-f]{2,6}(?:-[0-9a-f]{2,6})*$/i.test(s)) {
    try {
      return { emoji: String.fromCodePoint(...s.split("-").map((h) => parseInt(h, 16))) };
    } catch {
      return null;
    }
  }
  if (/\.(?:png|jpe?g|gif|svg|webp|ico|bmp|avif)$/i.test(s) && !/^(?:api\/|https?:)/i.test(s)) return { file: `emojis/${s.replace(/^\/?(?:emojis\/)?/, "")}` };
  return null;
}

/** The picture of a doc's `title-img` (`background-image:url("assets/x.png")`); gradients have none. */
export function cover(raw: string | undefined): string | null {
  const m = /url\(\s*(['"]?)([^'")]+)\1\s*\)/i.exec(raw ?? "");
  return m ? m[2].trim() : null;
}

/** An asset's name as a document writes it (`assets/x.png?…`, `./assets/x%20y.png`), as the export names it. */
export function assetKey(src: string): string | null {
  let s = src.trim().replace(/^\.?\//, "").split(/[?#]/, 1)[0];
  try {
    s = decodeURIComponent(s);
  } catch {
    // A literal % in a name.
  }
  return /^(assets|emojis)\//.test(s) && !s.includes("..") ? s : null;
}

/** A path as a link's address from the folder `from`. */
export function relative(from: string, to: string): string {
  const a = from ? from.split("/") : [];
  const b = to.split("/");
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  const parts = [...a.slice(i).map(() => ".."), ...b.slice(i)];
  return parts.map((p) => (p === ".." ? p : encodeURIComponent(p).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29")))).join("/");
}

/** Attributes that are SiYuan's own and say nothing in a note. */
const OWN = /^custom-(?:avs|riff-decks|hidden$|sy-|dailynote-)/;

/** Whether a document's attributes say something a note keeps. */
function marked(p: Record<string, string>): boolean {
  return Boolean(p.icon || p["title-img"] || p.alias || p.tags || p.bookmark || p.memo || Object.keys(p).some((k) => k.startsWith("custom-") && !OWN.test(k)));
}

/** Runs `work` over `list`, a few at once. */
async function each<T>(list: T[], work: (one: T) => Promise<void>, atOnce = 6): Promise<void> {
  let next = 0;
  const failed: unknown[] = [];
  await Promise.all(Array.from({ length: Math.min(atOnce, list.length) }, async () => {
    while (next < list.length && !failed.length) await work(list[next++]).catch((e) => failed.push(e));
  }));
  if (failed.length) throw failed[0];
}

type Row = { db: Database; item: Item; table: Table };
type Table = { db: Database; path: string; link: string; rows: string; host: string };
/** A row of no document: a note of its own. */
type Loose = { row: Row; path: string };

export class Importer {
  readonly report: Report = { notes: 0, tables: 0, same: 0, stopped: false, issues: [], first: null };
  private taken = new Set<string>();
  /** Files and folders this import took: the rest of `taken` were there before. */
  private made = new Set<string>();
  private started = false;
  /** How many files have each name: a link names the path when it isn't one. */
  private names = new Map<string, number>();
  private entries = new Map<string, Entry>();
  private noted = new Map<string, string>();
  private changed: [string, Entry][] = [];

  private docs: Doc[] = [];
  private facts = new Map<string, Facts>();
  private details = new Map<string, Detail>();
  /** The document of every block, by block. */
  private home = new Map<string, string>();
  /** Where each document's note is (none: an empty folder of documents). */
  private paths = new Map<string, string>();
  /** Where what is under a document goes. */
  private dirs = new Map<string, string>();
  private anchors = new Set<string>();
  /** Headings whose text is their link (`#Heading`), by block. */
  private byText = new Map<string, string>();
  private tables = new Map<string, Table>();
  /** The rows each document is, by document. */
  private rowsOf = new Map<string, Row[]>();
  private loose: Loose[] = [];
  /** Each row's note, by the row's id. */
  private rowNotes = new Map<string, string>();
  private assets = new Map<string, string>();

  constructor(private readonly ex: Export, private readonly io: Io, private readonly o: Options) {}

  async run(): Promise<Report> {
    for (const path of await this.io.paths()) {
      await pause();
      this.claim(path);
    }
    this.started = true;
    this.entries = await this.io.entries();
    if (this.o.mode !== "copy") this.noted = await this.io.noted();
    const open = new Set(this.ex.boxes.filter((b) => !b.locked && this.o.boxes.has(b.id)).map((b) => b.id));
    this.docs = [...this.ex.docs.values()].filter((d) => open.has(d.box));
    let done = 0;
    const total = this.docs.length;

    // 1. What each document holds, so links know where they go.
    await each(this.docs, async (doc) => {
      if (this.o.stopped()) return;
      const tree = parse(await this.io.source(doc.file));
      if (tree) {
        doc.title = (tree.Properties?.title ?? "").trim();
        doc.marked = marked(tree.Properties ?? {});
        const f = facts(tree, (n) => plain(n).replace(/\s+/g, " ").trim());
        this.facts.set(doc.id, f);
      }
      this.o.progress(++done, total * 2);
    });
    if (this.stop()) return this.report;

    // 2. The databases shown, then where everything goes.
    await this.databases();
    await this.place();

    // 3. The notes, then the tables and rows of their own.
    await each(this.docs, async (doc) => {
      if (this.o.stopped()) return;
      await this.document(doc);
      this.o.progress(++done, total * 2);
    });
    if (!this.stop()) {
      for (const table of this.tables.values()) await this.table(table);
      for (const loose of this.loose) await this.row(loose);
    }
    await this.flush(true);
    await this.io.save(this.changed);
    return this.report;
  }

  private stop(): boolean {
    if (this.o.stopped()) this.report.stopped = true;
    return this.report.stopped;
  }

  private issue(kind: Issue["kind"], where: string, detail = "") {
    this.report.issues.push({ kind, where, detail });
  }

  // ---------------------------------------------------------- names

  /** Whether `path` was in the vault before the import. */
  private existed(path: string): boolean {
    const key = path.toLowerCase();
    return this.taken.has(key) && !this.made.has(key);
  }

  /** Takes `path`, a file's or (`file` false) a folder's, and the folders above it. */
  private claim(path: string, file = true) {
    const key = path.toLowerCase();
    if (this.taken.has(key)) return;
    this.taken.add(key);
    if (this.started) this.made.add(key);
    for (let at = key.lastIndexOf("/"); at > 0; at = key.lastIndexOf("/", at - 1)) {
      const dir = key.slice(0, at);
      if (this.taken.has(dir)) break;
      this.taken.add(dir);
      if (this.started) this.made.add(dir);
    }
    if (!file) return;
    const name = nameOf(key).replace(/\.md$/, "");
    this.names.set(name, (this.names.get(name) ?? 0) + 1);
  }

  private has(path: string) {
    return this.taken.has(path.toLowerCase());
  }

  /** The first of `at(""), at(" 2")…` that is free, taken; `file` false: a folder. */
  private free(at: (n: string) => string, file = true): string {
    for (let i = 1; ; i++) {
      const path = at(i === 1 ? "" : ` ${i}`);
      if (!this.has(path)) {
        this.claim(path, file);
        return path;
      }
    }
  }

  /** The first of `base`, `base 2`… in `dir` free with each of `ends`
   * (`""`: a folder), all taken. */
  private freeStem(dir: string, base: string, ends: string[]): string {
    for (let i = 1; ; i++) {
      const stem = `${base}${i === 1 ? "" : ` ${i}`}`;
      const paths = ends.map((e) => join(dir, stem + e));
      if (paths.some((p) => this.has(p))) continue;
      paths.forEach((p, j) => this.claim(p, ends[j] !== ""));
      return join(dir, stem);
    }
  }

  /** A folder the last import made for `key` (a notebook, a folder of documents), when it is still there. */
  private beforeDir(key: string): string | null {
    if (this.o.mode === "copy") return null;
    const path = this.entries.get(key)?.path;
    if (!path || !this.existed(path)) return null;
    this.changed.push([key, { path, hash: "" }]);
    return path;
  }

  private madeDir(key: string, path: string) {
    this.changed.push([key, { path, hash: "" }]);
  }

  /** How a wiki link names `path`: its name when no other file has it. */
  private linkName(path: string): string {
    const bare = path.replace(/\.md$/i, "");
    const name = nameOf(path).toLowerCase().replace(/\.md$/, "");
    return (this.names.get(name) ?? 0) > 1 ? bare : nameOf(bare);
  }

  /** What was imported before as `key`, where it is now: as its note
   * says (a note moved is found), else where the last import put it. */
  private before(key: string, noted = true): string | null {
    if (this.o.mode === "copy") return null;
    const known = noted ? this.noted.get(key) : undefined;
    if (known) return known;
    const path = this.entries.get(key)?.path;
    return path && this.existed(path) ? path : null;
  }

  // ---------------------------------------------------------- planning

  private async databases() {
    const shown = new Map<string, string>();
    for (const doc of this.docs) for (const av of this.facts.get(doc.id)?.databases ?? []) if (!shown.has(av)) shown.set(av, doc.id);
    for (const [av, host] of shown) {
      const file = this.ex.databases.get(av);
      if (!file) continue;
      let raw: J;
      try {
        raw = JSON.parse((await this.io.source(file)).replace(/^\ufeff/, ""));
      } catch (e) {
        this.issue("failed", av, said(e));
        continue;
      }
      if (!raw?.id) raw.id = av;
      const db = readDatabase(raw);
      if (!db.name) db.name = this.o.labels.table;
      this.tables.set(av, { db, path: "", link: "", rows: "", host });
    }
  }

  /** Where every note, table and row goes. */
  private async place() {
    const chosen = new Set(this.docs.map((d) => d.id));
    // Which document holds each block something points at.
    const wanted = new Set<string>();
    for (const doc of this.docs) for (const id of this.facts.get(doc.id)?.refs ?? []) wanted.add(id);
    for (const table of this.tables.values()) for (const item of table.db.items) if (item.block) wanted.add(item.block);
    for (const doc of this.docs) {
      await pause();
      const ids = this.facts.get(doc.id)?.ids ?? "";
      for (let i = 0; i < ids.length; i += ID_LENGTH) {
        const id = ids.slice(i, i + ID_LENGTH);
        if (wanted.has(id)) this.home.set(id, doc.id);
      }
    }
    // Rows bound to an imported document are that document; the rest are notes of their own.
    for (const table of this.tables.values()) {
      for (const item of table.db.items) {
        await pause();
        const row: Row = { db: table.db, item, table };
        const doc = item.block && chosen.has(item.block) ? item.block : null;
        if (doc) {
          const list = this.rowsOf.get(doc) ?? [];
          list.push(row);
          this.rowsOf.set(doc, list);
        } else {
          this.loose.push({ row, path: "" });
          // A row of a block in a document: its note embeds the block.
          if (item.block && this.home.has(item.block)) this.refer(item.block);
        }
      }
    }
    for (const doc of this.docs) {
      await pause();
      for (const id of this.facts.get(doc.id)?.refs ?? []) this.refer(id);
    }

    const boxDir = new Map<string, string>();
    for (const box of this.ex.boxes) {
      if (!this.o.boxes.has(box.id) || box.locked) continue;
      let dir = this.beforeDir(`box-${box.id}`);
      if (!dir) {
        dir = this.free((n) => join(this.o.folder, fileName(box.name, this.o.labels.untitled) + n), false);
        this.madeDir(`box-${box.id}`, dir);
      }
      boxDir.set(box.id, dir);
    }
    const tablesIn = new Map<string, Table[]>();
    for (const t of this.tables.values()) tablesIn.set(t.host, [...(tablesIn.get(t.host) ?? []), t]);
    const order = (ids: string[]) => ids.map((id) => this.ex.docs.get(id)!).filter((d) => chosen.has(d.id)).sort((a, b) => a.id.localeCompare(b.id));

    const visit = async (doc: Doc, dir: string) => {
      await pause();
      const base = fileName(doc.title, this.o.labels.untitled);
      const children = order(doc.children);
      const parent = children.length > 0 || tablesIn.has(doc.id);
      const existing = this.before(doc.id);
      let path: string | null = existing;
      let under: string;
      if (path) {
        under = parent ? (nameOf(folderOf(path)) === nameOf(path).replace(/\.md$/i, "") ? folderOf(path) : join(folderOf(path), nameOf(path).replace(/\.md$/i, ""))) : folderOf(path);
      } else if (parent) {
        // A folder of documents: its note is inside, unless it says nothing.
        const known = this.beforeDir(`dir-${doc.id}`);
        under = known ?? this.free((n) => join(dir, base + n), false);
        if (!known) this.madeDir(`dir-${doc.id}`, under);
        if (this.worth(doc)) path = this.free((n) => join(under, `${nameOf(under)}${n}.md`));
      } else {
        under = dir;
        path = this.free((n) => join(dir, `${base}${n}.md`));
      }
      if (path) this.paths.set(doc.id, path);
      this.dirs.set(doc.id, under);
      for (const child of children) await visit(child, under);
    };
    for (const box of this.ex.boxes) {
      if (!boxDir.has(box.id)) continue;
      const tops = [...this.docs].filter((d) => d.box === box.id && !d.parent).sort((a, b) => a.id.localeCompare(b.id));
      for (const doc of tops) await visit(doc, boxDir.get(box.id)!);
    }

    for (const table of this.tables.values()) {
      const dir = this.dirs.get(table.host) ?? this.o.folder;
      const name = fileName(table.db.name, this.o.labels.table);
      const existing = this.before(`av-${table.db.id}`, false);
      const stem = existing ? existing.replace(/\.table$/, "") : this.freeStem(dir, name, [".table", ""]);
      table.path = `${stem}.table`;
      table.rows = stem;
    }
    for (const table of this.tables.values()) table.link = `[[${this.linkName(table.path)}]]`;
    for (const loose of this.loose) {
      await pause();
      const { item, table } = loose.row;
      const existing = this.before(`row-${item.id}`);
      const title = item.block && this.paths.has(item.block) ? this.titleOf(item.block) : item.title;
      loose.path = existing ?? this.free((n) => join(table.rows, `${fileName(title, this.o.labels.untitled)}${n}.md`));
      this.rowNotes.set(item.id, loose.path);
    }
    for (const [doc, rows] of this.rowsOf) {
      const path = this.paths.get(doc);
      if (path) for (const r of rows) this.rowNotes.set(r.item.id, path);
    }
  }

  private titleOf(doc: string): string {
    return this.ex.docs.get(doc)?.title ?? "";
  }

  /** Whether a folder of documents needs a note of its own. */
  private worth(doc: Doc): boolean {
    if (this.facts.get(doc.id)?.said || this.rowsOf.has(doc.id) || this.anchors.has(doc.id)) return true;
    return doc.marked || Boolean(this.before(doc.id));
  }

  /** A block something points at: its id goes in its note, or its heading's text is the link. */
  private refer(id: string) {
    const doc = this.home.get(id);
    if (!doc || id === doc) {
      if (this.ex.docs.has(id)) this.anchors.add(id);
      return;
    }
    const f = this.about(doc);
    const text = f.headings.get(id);
    if (text !== undefined) {
      if (text && f.same.get(text) === 1 && !/[#^|[\]]/.test(text)) {
        this.byText.set(id, text);
        return;
      }
    }
    // An item and its first paragraph are one line: one id for both.
    const first = f.firsts.get(id);
    this.anchors.add(first && this.anchors.has(first) ? first : id);
  }

  /** Headings and list items of a document blocks are pointed at in. */
  private about(doc: string): Detail {
    let d = this.details.get(doc);
    if (!d) {
      const f = this.facts.get(doc);
      d = f ? detail(f) : { headings: new Map(), same: new Map(), firsts: new Map() };
      this.details.set(doc, d);
    }
    return d;
  }

  /** The link to block `id`: `[[Note#^id]]`, `[[Note#Heading]]`, `[[Note]]`. */
  private target(id: string): { path: string; anchor: string } | null {
    const doc = this.home.get(id) ?? (this.ex.docs.has(id) ? id : null);
    if (!doc) return null;
    const path = this.paths.get(doc);
    if (!path) return null;
    if (id === doc) return { path, anchor: "" };
    const text = this.byText.get(id);
    if (text) return { path, anchor: `#${text}` };
    const first = this.about(doc).firsts.get(id);
    return { path, anchor: `#^${first && this.anchors.has(first) && !this.anchors.has(id) ? first : id}` };
  }

  // ---------------------------------------------------------- writing

  private context(doc: Doc, path: string, where: string): Context {
    const dir = folderOf(path);
    return {
      anchors: this.anchors,
      ref: (id, label) => {
        const to = this.target(id);
        if (!to) return null;
        // In the same note: `[[#^id]]`.
        const name = to.path === path && to.anchor ? "" : this.linkName(to.path);
        const shown = nameOf(to.path).replace(/\.md$/i, "");
        const text = label.replace(/[[\]|]/g, " ").trim();
        return `[[${name}${to.anchor}${text && !(to.anchor === "" && text === shown) ? `|${text}` : ""}]]`;
      },
      embed: (id) => {
        const to = this.target(id);
        return to ? `![[${to.path === path && to.anchor ? "" : this.linkName(to.path)}${to.anchor}]]` : null;
      },
      asset: (src) => {
        const at = this.asset(src, where);
        return at ? destination(relative(dir, at)) : null;
      },
      table: (av) => {
        const t = this.tables.get(av);
        return t ? `!${t.link}` : null;
      },
      dropped: (kind: Dropped, detail) => {
        if (kind === "ref" || kind === "embed") this.issue("ref", where, detail);
        else if (kind === "query") this.issue("query", where, detail.replace(/\s+/g, " ").slice(0, 120));
        else if (kind === "widget") this.issue("widget", where, detail);
        else if (kind === "annotation") this.issue("annotation", where, detail);
        else if (kind === "asset") this.issue("asset", where, detail);
      },
    };
  }

  /** Where asset `src` is in the vault, copied there the first time; null: not an asset of the export. */
  private asset(src: string, where: string): string | null {
    const key = assetKey(src);
    if (!key) return null;
    const known = this.assets.get(key);
    if (known !== undefined) return known || null;
    const from = this.ex.files.get(key);
    if (!from) {
      this.assets.set(key, "");
      this.issue("asset", where, key);
      return null;
    }
    // SiYuan's own layout: `assets/`, custom icons in `assets/emojis/`.
    const to = join(this.o.folder, key.startsWith("emojis/") ? `assets/${key}` : key);
    this.assets.set(key, to);
    this.queue({ path: to, from }, (done) => {
      // Already there: copied by an earlier import.
      if ("error" in done && !done.taken) this.issue("asset", to, done.error);
    });
    return to;
  }

  /** Files waiting to be made, flushed in batches. */
  private pending: { op: Op; then: (done: Applied) => void }[] = [];
  private pendingSize = 0;

  private queue(op: Op, then: (done: Applied) => void) {
    this.pending.push({ op, then });
    this.pendingSize += "text" in op ? op.text.length : 0;
  }

  /** Makes the waiting files once there are enough of them; `all`: every one. */
  private async flush(all = false) {
    while (this.pending.length && (all || this.pending.length >= BATCH || this.pendingSize >= BATCH_SIZE)) {
      const list = this.pending.splice(0, BATCH);
      this.pendingSize = this.pending.reduce((n, p) => n + ("text" in p.op ? p.op.text.length : 0), 0);
      let answers: Applied[];
      try {
        answers = await this.io.apply(list.map((p) => p.op));
      } catch (e) {
        answers = list.map(() => ({ error: said(e) }));
      }
      list.forEach((p, i) => p.then(answers[i] ?? { error: "no answer" }));
      if (this.changed.length >= 200) await this.io.save(this.changed.splice(0));
    }
  }

  /** Front matter a doc's attributes give. */
  private attributes(doc: Doc, p: Record<string, string>, path: string, where: string): [string, Yaml][] {
    const out: [string, Yaml][] = [];
    const aliases = (p.alias ?? "").split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    const title = doc.title.trim();
    if (title && nameOf(path).replace(/\.md$/i, "") !== title && !aliases.includes(title)) aliases.unshift(title);
    out.push(["aliases", aliases]);
    out.push(["tags", (p.tags ?? "").split(/[,，]/).map((s) => tagName(s)).filter(Boolean)]);
    const i = icon(p.icon);
    if (i && "emoji" in i) out.push(["icon", i.emoji]);
    else if (i) {
      const at = this.asset(i.file, where);
      if (at) out.push(["icon", `[[${at}]]`]);
    }
    const pic = cover(p["title-img"]);
    if (pic) {
      const at = this.asset(pic, where);
      if (at) out.push(["cover", `[[${at}]]`]);
      else if (/^https?:/i.test(pic)) out.push(["cover", pic]);
    }
    out.push(["created", idTime(doc.id)]);
    out.push(["updated", stamp(p.updated)]);
    for (const k of ["bookmark", "name", "memo"]) if (p[k]) out.push([k === "name" ? "siyuan-name" : k, p[k].replace(/_esc_newline_/g, "\n")]);
    const used = new Set(out.map(([k]) => k.toLowerCase()).concat(TAKEN));
    for (const [k, v] of Object.entries(p)) {
      if (!k.startsWith("custom-") || OWN.test(k)) continue;
      let key = k.slice("custom-".length);
      if (used.has(key.toLowerCase())) key = `siyuan-${key}`;
      used.add(key.toLowerCase());
      out.push([key, v.replace(/_esc_newline_/g, "\n")]);
    }
    return out;
  }

  /** A row's values, as front matter. */
  private values(row: Row, where: string): [string, Yaml][] {
    const out: [string, Yaml][] = [];
    for (const c of row.db.columns) {
      if (c.fm === null) continue;
      const v = row.db.values.get(c.id)!.get(row.item.id);
      if (c.type === "relation") {
        const ids: string[] = v?.relation?.blockIDs ?? [];
        out.push([c.fm, ids.map((id) => this.rowNotes.get(id)).filter((p): p is string => !!p).map((p) => `[[${this.linkName(p)}]]`)]);
      } else if (c.type === "mAsset") {
        const list: string[] = [];
        for (const a of v?.mAsset ?? []) {
          const content = String(a?.content ?? "");
          const at = this.asset(content, where);
          if (at) list.push(`[[${at}]]`);
          else if (content) list.push(content);
        }
        out.push([c.fm, list]);
      } else if (c.fm === "tags") {
        out.push([c.fm, ((value(row.db, c, v, row.item) ?? []) as string[]).map(tagName).filter(Boolean)]);
      } else out.push([c.fm, value(row.db, c, v, row.item)]);
    }
    return out;
  }

  private bases(rows: Row[]): [string, Yaml][] {
    const links = [...new Set(rows.map((r) => r.table.link))];
    return links.length ? [["base", links.length === 1 ? links[0] : links]] : [];
  }

  private async document(doc: Doc) {
    const path = this.paths.get(doc.id);
    if (!path) return;
    const where = doc.title || this.o.labels.untitled;
    try {
      const tree = parse(await this.io.source(doc.file));
      if (!tree) throw new Error("not a document");
      const rows = this.rowsOf.get(doc.id) ?? [];
      const entries: [string, Yaml][] = [["siyuan-id", doc.id], ...this.bases(rows), ...this.attributes(doc, tree.Properties ?? {}, path, where)];
      for (const r of rows) entries.push(...this.values(r, where));
      const body = document(tree, this.context(doc, path, where));
      await this.put(doc.id, path, `${frontMatter(dedupe(entries))}${body ? `${body}\n` : ""}`, where);
    } catch (e) {
      this.issue("failed", where, said(e));
    }
    await this.flush();
  }

  private async row(loose: Loose) {
    const { row, path } = loose;
    const where = `${row.db.name} · ${row.item.title}`;
    try {
      const entries: [string, Yaml][] = [["siyuan-row", row.item.id], ...this.bases([row]), ...this.values(row, where)];
      const link = row.item.block ? this.target(row.item.block) : null;
      const body = link ? `![[${this.linkName(link.path)}${link.anchor}]]\n` : "";
      await this.put(`row-${row.item.id}`, path, `${frontMatter(dedupe(entries))}${body}`, where);
    } catch (e) {
      this.issue("failed", where, said(e));
    }
    await this.flush();
  }

  private async table(table: Table) {
    try {
      const { text, notes } = writeTable(table.db, {
        link: table.link,
        folder: table.rows,
        placed: (av) => {
          const t = this.tables.get(av);
          return t ? { path: t.path, db: t.db } : null;
        },
        labels: { table: this.o.labels.table },
      });
      for (const n of notes) this.issue(n.kind satisfies Note["kind"], table.db.name, n.name);
      await this.put(`av-${table.db.id}`, table.path, text, table.db.name, () => this.report.tables++);
    } catch (e) {
      this.issue("failed", table.db.name, said(e));
    }
  }

  /** Writes `text` at `path` as the note of `id`, unless it was changed
   * here since the last import, or is the same; `wrote` runs once it is. */
  private async put(id: string, path: string, text: string, where: string, wrote?: () => void) {
    const isTable = path.endsWith(".table");
    const now = this.existed(path) ? await this.io.read(path) : null;
    if (now) {
      if (this.o.mode === "skip" || now.text === text) {
        this.report.same++;
        this.changed.push([id, { path, hash: now.hash }]);
        return;
      }
      const old = this.entries.get(id);
      if (!old || old.hash !== now.hash) {
        this.issue("kept", path);
        return;
      }
    }
    this.queue(now ? { path, text, ifHash: now.hash } : { path, text }, (done) => {
      if ("error" in done) return this.issue("failed", where, done.error);
      this.changed.push([id, { path, hash: done.hash }]);
      if (!isTable) this.report.notes++;
      this.report.first ??= isTable ? null : path;
      wrote?.();
    });
    await this.flush();
  }
}

/** The first of each key. */
function dedupe(entries: [string, Yaml][]): [string, Yaml][] {
  const seen = new Set<string>();
  return entries.filter(([k]) => {
    const key = k.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export type { Box, Column, SyNode };
export { kids };
