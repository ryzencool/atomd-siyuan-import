// A SiYuan database (an "attribute view", `storage/av/<id>.json`) as a note
// table (`.table`): its fields, options and views. Its rows are notes, as
// a Notion database's are (../notion-import): a row bound to a document is
// that document's note, the others notes of their own; their values are
// in the notes' front matter.
import type { Yaml } from "./yaml";

// deno-lint-ignore no-explicit-any
export type J = any;

/** A column: what it is in the notes and in the table. */
export type Column = {
  id: string;
  name: string;
  type: string;
  key: J;
  /** Its key in the notes' front matter; null: the notes don't keep it. */
  fm: string | null;
  field: number;
};

/** A row: its id, the block it is bound to (null: none), its title. */
export type Item = { id: string; block: string | null; title: string; created: number | null; updated: number | null };

export type Database = {
  id: string;
  name: string;
  columns: Column[];
  items: Item[];
  /** Each column's value of each row: column id → row id → value. */
  values: Map<string, Map<string, J>>;
  views: J[];
  /** Date columns with a range in some row: written as text. */
  ranged: Set<string>;
  /** Date columns with a time in some row. */
  timed: Set<string>;
};

/** A number for an id of SiYuan: the same at every import, so a table
 * written again keeps its views. 52 bits, as JSON's numbers hold exactly. */
export function idOf(...parts: string[]): number {
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  for (const c of parts.join("\u0000")) {
    const n = c.codePointAt(0)!;
    a = Math.imul(a ^ n, 2654435761);
    b = Math.imul(b ^ n, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return ((b >>> 0) & 0xfffff) * 4294967296 + (a >>> 0) || 1;
}

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/** The `n`th of a list's sort keys. */
export function order(n: number): string {
  if (n < 62) return `a${DIGITS[n]}`;
  const m = n - 62;
  return m < 3844 ? `b${DIGITS[Math.floor(m / 62)]}${DIGITS[m % 62]}` : `c${DIGITS[Math.floor((m - 3844) / 3844) % 62]}${DIGITS[Math.floor((m - 3844) / 62) % 62]}${DIGITS[(m - 3844) % 62]}`;
}

/** The time a SiYuan id begins with, as milliseconds here. */
function idMillis(id: string): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(id);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : null;
}

/** The keys the import and atomd write themselves. */
export const TAKEN = ["siyuan-id", "siyuan-row", "base", "tags", "aliases", "icon", "cover", "title", "created", "updated", "id"];

/** Reads a database's file. Files of every version since 2023 (spec 0–18). */
export function read(av: J): Database {
  const byId = new Map<string, J>();
  for (const kv of av.keyValues ?? []) if (kv?.key?.id) byId.set(kv.key.id, kv);
  const ids: string[] = Array.isArray(av.keyIDs) && av.keyIDs.length ? av.keyIDs.filter((id: string) => byId.has(id)) : [...byId.keys()];
  for (const id of byId.keys()) if (!ids.includes(id)) ids.push(id);
  // The row's title comes first.
  ids.sort((a, b) => Number(byId.get(b).key.type === "block") - Number(byId.get(a).key.type === "block"));

  const used = new Set(TAKEN);
  let tagged = false;
  const columns: Column[] = ids.map((id) => {
    const key = byId.get(id).key;
    const type = String(key.type ?? "text");
    let fm: string | null = null;
    // A multi-select named tags is the note's tags, as in the Notion import.
    if (type === "mSelect" && /^(?:tags?|标签|標籤)$/i.test(String(key.name ?? "").trim()) && !tagged) {
      tagged = true;
      fm = "tags";
    } else if (!["block", "template", "rollup", "lineNumber"].includes(type)) {
      const base = String(key.name ?? "").replace(/\s+/g, " ").trim() || type;
      let free = base;
      for (let n = 2; used.has(free.toLowerCase()); n++) free = `${base} ${n}`;
      used.add(free.toLowerCase());
      fm = free;
    }
    return { id, name: String(key.name ?? ""), type, key, fm, field: idOf(av.id, id) };
  });

  const values = new Map<string, Map<string, J>>();
  for (const c of columns) {
    const map = new Map<string, J>();
    for (const v of byId.get(c.id).values ?? []) if (v?.blockID) map.set(v.blockID, v);
    values.set(c.id, map);
  }

  const primary = columns.find((c) => c.type === "block");
  const items: Item[] = [];
  for (const v of primary ? values.get(primary.id)!.values() : []) {
    const block = v.block ?? {};
    // Bound rows name their block in `block.id`; in files before 2026 it is
    // also the row's id, and a detached row's `block.id` is its own.
    const bound = v.isDetached ? null : String(block.id || v.blockID);
    const created = Number(v.createdAt || block.created) || idMillis(v.blockID);
    const updated = Number(v.updatedAt || block.updated) || created;
    items.push({ id: v.blockID, block: bound, title: String(block.content ?? "").replace(/\s+/g, " ").trim(), created, updated });
  }
  // Rows in the order of the first view that says one.
  const first = (av.views ?? [])[0];
  const said: string[] = first?.itemIds ?? first?.table?.rowIds ?? first?.gallery?.cardIds ?? [];
  if (said.length) {
    const at = new Map(said.map((id: string, i: number) => [id, i]));
    items.sort((a, b) => (at.get(a.id) ?? 1e9) - (at.get(b.id) ?? 1e9));
  }

  const db: Database = { id: av.id, name: String(av.name ?? "").trim(), columns, items, values, views: av.views ?? [], ranged: new Set(), timed: new Set() };
  for (const c of columns) {
    if (c.type !== "date") continue;
    for (const v of values.get(c.id)!.values()) {
      if (!filled(v)) continue;
      if (v.date.hasEndDate && v.date.content2) db.ranged.add(c.id);
      if (!v.date.isNotTime) db.timed.add(c.id);
    }
  }
  return db;
}

const filled = (v: J) => v?.date && v.date.content && v.date.isNotEmpty !== false;

// ------------------------------------------------------------ values

const two = (n: number) => String(n).padStart(2, "0");
/** Milliseconds as a day, or a day and a time, on this device's clock. */
export function day(ms: number, time: boolean): string {
  const d = new Date(ms);
  const date = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  return time ? `${date}T${two(d.getHours())}:${two(d.getMinutes())}` : date;
}

/** What a value is in front matter. Relations and assets aren't here:
 * they name files, which the import knows. */
export function value(db: Database, c: Column, v: J, item: Item): Yaml {
  switch (c.type) {
    case "text": return v?.text?.content || null;
    case "number": return v?.number && v.number.isNotEmpty !== false && typeof v.number.content === "number" ? v.number.content : null;
    case "checkbox": return Boolean(v?.checkbox?.checked);
    case "select": return v?.mSelect?.[0]?.content || null;
    case "mSelect": return (v?.mSelect ?? []).map((o: J) => String(o.content ?? "")).filter(Boolean);
    case "url": return v?.url?.content || null;
    case "email": return v?.email?.content || null;
    case "phone": return v?.phone?.content || null;
    case "location": {
      const l = v?.location;
      if (!l) return null;
      return l.name || l.originalInput || (l.latitude != null && l.longitude != null ? `${l.latitude}, ${l.longitude}` : null);
    }
    case "date": {
      if (!filled(v)) return null;
      const time = !v.date.isNotTime;
      const start = day(v.date.content, time);
      return db.ranged.has(c.id) ? (v.date.hasEndDate && v.date.content2 ? `${start} to ${day(v.date.content2, time)}` : start) : start;
    }
    case "created": return item.created ? day(item.created, true) : null;
    case "updated": return item.updated ? day(item.updated, true) : null;
    default: return null;
  }
}

// ------------------------------------------------------------ the file

/** SiYuan's colors 1–14 (`--b3-font-background1`…) as atomd's palette slots. */
const COLORS: Record<string, number> = { 1: 4, 2: 3, 3: 0, 4: 1, 5: 9, 6: 8, 7: 13, 8: 14, 9: 5, 10: 7, 11: 11, 12: 2, 13: 19, 14: 6 };
const color = (c: unknown) => COLORS[String(c)] ?? (Number(c) > 14 ? Number(c) % 20 : 9);

const CURRENCIES: Record<string, string> = {
  USD: "$", CNY: "¥", EUR: "€", GBP: "£", JPY: "¥", KRW: "₩", INR: "₹", RUB: "₽", BRL: "R$", TRY: "₺", CHF: "CHF",
  HKD: "HK$", TWD: "NT$", SGD: "S$", AUD: "A$", CAD: "CA$", NZD: "NZ$", MXN: "MX$", ZAR: "R", SEK: "kr", NOK: "kr",
  DKK: "kr", PLN: "zł", THB: "฿", ILS: "₪", HUF: "Ft", CZK: "Kč", IDR: "Rp", PHP: "₱", AED: "AED", SAR: "SAR", MYR: "RM", VND: "₫",
};

/** SiYuan's sums (`calc.operator`) as atomd's lookups'. */
const ROLLUPS: Record<string, string> = {
  "": "values", "Count all": "count_all", "Count values": "count", "Count unique values": "count_unique", "Count empty": "empty",
  "Count not empty": "count", "Percent empty": "percent_empty", "Percent not empty": "percent_not_empty",
  "Percent unique values": "count_unique", Sum: "sum", Average: "average", Median: "median", Min: "min", Max: "max", Range: "range",
  Earliest: "min", Latest: "max", "Checked": "checked", "Unchecked": "unchecked", "Percent checked": "percent_checked",
  "Percent unchecked": "percent_unchecked",
};

export type Note = { kind: "template" | "rollup" | "view"; name: string };

/** Where a database went: a relation's other end. */
export type Placed = { path: string; db: Database };

/** The `.table` of `db`, whose rows' `base` is `link`. */
export function write(db: Database, at: {
  link: string;
  folder: string;
  placed(av: string): Placed | null;
  labels: { table: string };
}): { text: string; notes: Note[] } {
  const t = idOf(db.id);
  const notes: Note[] = [];
  const lines: Record<string, unknown>[] = [
    { atomd_table: 3 },
    {
      k: "table", id: t, name: db.name, next_auto: 1, o: "a0",
      source: { notes: { in: [], where: { field: "frontmatter.base", op: "eq", value: at.link }, new_in: at.folder } },
    },
  ];
  const options = (c: Column) => {
    const seen = new Set<string>();
    const out: { id: number; name: string; color: number }[] = [];
    const add = (name: string, colour: unknown) => {
      if (!name || seen.has(name)) return;
      seen.add(name);
      out.push({ id: idOf(db.id, c.id, name), name, color: color(colour) });
    };
    for (const o of c.key.options ?? []) add(String(o.name ?? ""), o.color);
    // Options a value names that the column has lost.
    for (const v of db.values.get(c.id)!.values()) for (const o of v?.mSelect ?? []) add(String(o.content ?? ""), o.color);
    return out;
  };
  const made = new Set<string>();
  let n = 0;
  const field = (c: Column, type: string, opts: Record<string, unknown> | null = null, bind: string | null = c.fm === null ? null : `fm.${c.fm}`) => {
    lines.push({ k: "field", id: c.field, t, o: order(n++), name: c.name || c.type, type, ...(opts && Object.keys(opts).length ? { opts } : {}), ...(bind ? { bind } : {}) });
    made.add(c.id);
  };

  for (const c of db.columns) {
    switch (c.type) {
      case "block": field(c, "text", null, "file.name"); break;
      case "text": field(c, "text"); break;
      case "url": field(c, "url"); break;
      case "email": field(c, "email"); break;
      case "phone": field(c, "phone"); break;
      case "location": field(c, "text"); break;
      case "checkbox": field(c, "checkbox"); break;
      case "number": {
        const format = String(c.key.numberFormat ?? "");
        if (format === "percent") field(c, "number", { style: "percent" });
        else if (format === "commas") field(c, "number", { style: "thousands" });
        else if (CURRENCIES[format.toUpperCase()]) field(c, "currency", { currency: CURRENCIES[format.toUpperCase()] });
        else field(c, "number");
        break;
      }
      case "select": field(c, "single_select", { options: options(c) }); break;
      case "mSelect": field(c, "multi_select", { options: options(c) }); break;
      case "mAsset": field(c, "attachment"); break;
      case "date":
        if (db.ranged.has(c.id)) field(c, "text");
        else field(c, "date", { date: "dash", ...(db.timed.has(c.id) ? { time: true } : {}) });
        break;
      case "created":
      case "updated": field(c, "date", { date: "dash", time: true }); break;
      case "relation": {
        const to = at.placed(String(c.key.relation?.avID ?? ""));
        field(c, "link", { link: to ? { path: to.path, table: idOf(to.db.id), notes: true } : { notes: true } });
        break;
      }
      case "rollup": {
        const own = c.key.rollup ?? {};
        const via = db.columns.find((x) => x.id === own.relationKeyID && x.type === "relation");
        const to = via && at.placed(String(via.key.relation?.avID ?? ""));
        const target = to?.db.columns.find((x) => x.id === own.keyID);
        const fold = ROLLUPS[String(own.calc?.operator ?? "")];
        if (via && target && fold && (target.type === "block" || target.fm !== null)) {
          field(c, "lookup", { via: via.field, target: target.field, ...(fold === "values" ? {} : { rollup: fold }) }, null);
        } else notes.push({ kind: "rollup", name: c.name });
        break;
      }
      case "template": notes.push({ kind: "template", name: c.name }); break;
      case "lineNumber": break;
      default: field(c, "text");
    }
  }

  let v = 0;
  const view = (id: string, name: string, kind: string, rows: Record<string, unknown>, data: Record<string, unknown>) =>
    lines.push({
      k: "view", id: idOf(db.id, "view", id), t, o: order(v++), name, kind,
      ...(Object.keys(rows).length ? { rows } : {}), ...(Object.keys(data).length ? { data } : {}),
    });
  const fieldOf = (key: string) => db.columns.find((c) => c.id === key && made.has(c.id));
  const hiddenIn = (list: J[] | undefined) =>
    (list ?? []).filter((x: J) => x?.hidden).map((x: J) => fieldOf(x.id)?.field).filter((x: number | undefined): x is number => x !== undefined);
  const orderIn = (list: J[] | undefined) =>
    (list ?? []).map((x: J) => fieldOf(x.id)?.field).filter((x: number | undefined): x is number => x !== undefined);

  for (const one of db.views) {
    const name = String(one.name ?? "") || at.labels.table;
    const type = String(one.type ?? "table");
    const layout = one[type] ?? {};
    if (type === "kanban") {
      const stack = fieldOf(String(one.group?.field ?? ""));
      if (stack && (stack.type === "select" || stack.type === "mSelect")) {
        const cover = Number(layout.coverFrom) === 2 ? fieldOf(String(layout.coverFromAssetKeyID ?? ""))?.field : undefined;
        const hidden = hiddenIn(layout.fields);
        view(one.id, name, "kanban", hidden.length ? { hidden } : {}, { stack: stack.field, ...(cover !== undefined ? { cover } : {}) });
        continue;
      }
      notes.push({ kind: "view", name });
    } else if (type === "calendar") {
      const date = fieldOf(String(layout.settings?.dateKeyID ?? ""));
      const end = fieldOf(String(layout.settings?.endDateKeyID ?? ""));
      if (date && !db.ranged.has(date.id)) {
        view(one.id, name, "calendar", {}, { date: date.field, ...(end && !db.ranged.has(end.id) ? { end: end.field } : {}) });
        continue;
      }
      notes.push({ kind: "view", name });
    } else if (type === "gallery" || type === "chart") {
      notes.push({ kind: "view", name });
    }
    // Tables and lists, and what atomd has no view for, as a grid.
    const columns = type === "table" || type === "list" ? layout.columns : layout.fields;
    const hidden = hiddenIn(columns);
    const ordered = orderIn(columns);
    view(one.id, name, "grid", hidden.length ? { hidden } : {}, ordered.length ? { order: ordered } : {});
  }
  if (!v) view("grid", at.labels.table, "grid", {}, {});

  return { text: `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, notes };
}
