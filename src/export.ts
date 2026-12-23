// What an unpacked export holds: notebooks, their documents, the assets,
// the databases. Two exports are read, and both lay out the same parts:
//
//   Export Data (Settings → Export → Export Data): `data/` of the
//   workspace, every notebook at `data/<box id>/`, `data/assets/`,
//   `data/storage/av/`, `data/emojis/`.
//   A notebook's or a document's `.sy.zip` (its menu → Export →
//   SiYuan .sy.zip): one notebook folder with its documents, its assets
//   and the databases they show.
//
//   A document's `.sy.zip`: a folder named as the document, holding it.
//   Several notebooks' (`notebooks/*.sy.zip` with `.siyuan/notebooks.json`):
//   each inner archive is unpacked too, before this reads them.
//
// A notebook is a folder with `.siyuan/conf.json`; a document is
// `<id>.sy`, and the documents under it are in the folder `<id>/` beside.
import { pause } from "./pause";
import { type SyNode, kids } from "./sy";

export const ID = /^\d{14}-[0-9a-z]{7}$/;

/** A notebook; `locked`: encrypted, its documents can't be read. */
export type Box = { id: string; name: string; sort: number; icon: string; locked: boolean };

export type Doc = {
  id: string;
  box: string;
  /** The `.sy` file in the unpacked export. */
  file: string;
  parent: string | null;
  children: string[];
  title: string;
  /** It has attributes a note keeps: an icon, tags, an alias… */
  marked: boolean;
};

export type Export = {
  boxes: Box[];
  docs: Map<string, Doc>;
  /** Files of the export by their name in a document: `assets/x.png`, `emojis/x.png`. */
  files: Map<string, string>;
  /** Databases' files by their id. */
  databases: Map<string, string>;
};

const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Finds the parts in the files unpacked into `base` (`list`, paths as the unpacking gave them). */
export async function scan(base: string, list: string[], read: (path: string) => Promise<string>): Promise<Export> {
  const out: Export = { boxes: [], docs: new Map(), files: new Map(), databases: new Map() };
  const roots = new Map<string, Box>();
  for (const path of list) {
    await pause();
    const m = /(?:^|\/)\.siyuan\/conf\.json$/.exec(path);
    if (!m) continue;
    const root = path.slice(0, m.index);
    if (root.includes("/.siyuan") || /(?:^|\/)storage(?:\/|$)/.test(root)) continue;
    let conf: Record<string, unknown> = {};
    try {
      conf = JSON.parse((await read(path)).replace(/^\ufeff/, ""));
    } catch {
      // A notebook with no name is still one.
    }
    const folder = nameOf(root);
    const name = String(conf.name ?? "").trim() || folder || "SiYuan";
    // A notebook's own export names its folder, not its id: its name is
    // what stays the same from one export to the next.
    let id = typeof conf.id === "string" && ID.test(conf.id) ? conf.id : ID.test(folder) ? folder : `name:${name}`;
    for (let n = 2; [...roots.values()].some((b) => b.id === id); n++) id = `name:${name} ${n}`;
    const box: Box = {
      id, name, sort: Number(conf.sort) || 0, icon: String(conf.icon ?? ""),
      locked: conf.encrypted === true,
    };
    roots.set(root, box);
  }
  // A document's own export has no notebook: its folder is one.
  for (const path of list) {
    await pause();
    if (!path.endsWith(".sy") || !path.startsWith(`${base}/`)) continue;
    const top = path.slice(base.length + 1).split("/")[0];
    const root = `${base}/${top}`;
    if (top.endsWith(".sy") || [...roots.keys()].some((r) => path.startsWith(`${r}/`))) continue;
    roots.set(root, { id: `doc-${top}`, name: top, sort: 0, icon: "", locked: false });
  }
  // Longest first: a notebook's folder inside another's is its own.
  const sorted = [...roots.keys()].sort((a, b) => b.length - a.length);
  const boxOf = (path: string) => sorted.find((r) => r === "" || path.startsWith(`${r}/`));

  for (const path of list) {
    await pause();
    if (/(?:^|\/)__MACOSX\//.test(path)) continue;
    const at = /(?:^|\/)(assets|emojis)\/(.+)$/.exec(path);
    if (at && !path.endsWith(".sy")) {
      const key = `${at[1]}/${at[2]}`;
      if (!out.files.has(key)) out.files.set(key, path);
      continue;
    }
    const av = /(?:^|\/)storage\/av\/(\d{14}-[0-9a-z]{7})\.json$/.exec(path);
    if (av) {
      out.databases.set(av[1], path);
      continue;
    }
    if (!path.endsWith(".sy") || path.includes("/.siyuan/")) continue;
    const root = boxOf(path);
    const id = nameOf(path).slice(0, -3);
    if (root === undefined || !ID.test(id)) continue;
    const inside = path.slice(root ? root.length + 1 : 0);
    const up = nameOf(parentOf(inside));
    out.docs.set(id, {
      id, box: roots.get(root)!.id, file: path, parent: ID.test(up) ? up : null, children: [], title: "", marked: false,
    });
  }
  for (const doc of out.docs.values()) {
    if (doc.parent && out.docs.has(doc.parent)) out.docs.get(doc.parent)!.children.push(doc.id);
    else doc.parent = null;
  }
  out.boxes = [...roots.values()].filter((b) => [...out.docs.values()].some((d) => d.box === b.id));
  out.boxes.sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
  return out;
}

/** A `.sy` file's tree; null when it isn't one. */
export function parse(text: string): SyNode | null {
  try {
    const tree = JSON.parse(text.replace(/^\ufeff/, ""));
    return tree && tree.Type === "NodeDocument" ? tree : null;
  } catch {
    return null;
  }
}

/** What the import needs to know of a document before writing any. Kept
 * as strings: thousands of documents' worth of maps don't fit a plugin's heap. */
export type Facts = {
  /** Every block in it with an id, the ids one after another. */
  ids: string;
  /** Its headings: a line each, the block's id and then its text. */
  headings: string;
  /** Each list item's id and then its first paragraph's. */
  firsts: string;
  /** The blocks it points at (refs and embeds). */
  refs: string[];
  /** The databases it shows. */
  databases: string[];
  /** It has something to say: blocks with text. */
  said: boolean;
};

/** A block id's length: `20210808180117-czj9bvb`. */
export const ID_LENGTH = 22;
const IS_ID = /^\d{14}-[0-9a-z]{7}$/;
const BLOCK_LINK = /^siyuan:\/\/blocks\/(\d{14}-[0-9a-z]{7})/;
const EMBED = /^\s*select\s+\*\s+from\s+blocks\s+where\s+id\s*=\s*['"](\d{14}-[0-9a-z]{7})['"]\s*;?\s*$/i;

export function facts(tree: SyNode, heading: (n: SyNode) => string): Facts {
  const ids: string[] = [];
  const headings: string[] = [];
  const firsts: string[] = [];
  const refs = new Set<string>();
  const f: Facts = { ids: "", headings: "", firsts: "", refs: [], databases: [], said: false };
  const visit = (n: SyNode, depth: number) => {
    const id = n.ID && IS_ID.test(n.ID) ? n.ID : "";
    if (id && depth > 0) ids.push(id);
    switch (n.Type) {
      case "NodeHeading":
        if (id) headings.push(id + heading(n).replace(/\n/g, " "));
        break;
      case "NodeListItem":
      case "NodeMindmapItem": {
        const first = kids(n).find((c) => c.Type !== "NodeTaskListItemMarker" && c.Type !== "NodeKramdownBlockIAL");
        if (id && first?.Type === "NodeParagraph" && first.ID && IS_ID.test(first.ID)) firsts.push(id + first.ID);
        break;
      }
      case "NodeTextMark":
        if (n.TextMarkType?.split(" ").includes("block-ref") && n.TextMarkBlockRefID) refs.add(n.TextMarkBlockRefID);
        else if (n.TextMarkType?.split(" ").includes("a")) {
          const m = BLOCK_LINK.exec(n.TextMarkAHref ?? "");
          if (m) refs.add(m[1]);
        }
        break;
      case "NodeLinkDest": {
        const m = BLOCK_LINK.exec(n.Data ?? "");
        if (m) refs.add(m[1]);
        break;
      }
      case "NodeBlockRefID":
        if (n.Data) refs.add(n.Data);
        break;
      case "NodeBlockQueryEmbedScript": {
        const m = EMBED.exec(n.Data ?? "");
        if (m) refs.add(m[1]);
        break;
      }
      case "NodeAttributeView":
        if (n.AttributeViewID) f.databases.push(n.AttributeViewID);
        break;
    }
    if (!f.said && depth > 0 && n.Type !== "NodeParagraph" && n.Type !== "NodeKramdownBlockIAL" && !kids(n).length && (n.Data ?? "").trim()) f.said = true;
    if (!f.said && (n.Type === "NodeText" || n.Type === "NodeTextMark") && (n.Data ?? n.TextMarkTextContent ?? "").replace(/\u200b/g, "").trim()) f.said = true;
    if (!f.said && /^Node(Image|Video|Audio|IFrame|AttributeView|BlockQueryEmbed|ThematicBreak|Table|CodeBlock|MathBlock|HTMLBlock)$/.test(n.Type)) f.said = true;
    for (const c of kids(n)) visit(c, depth + 1);
  };
  visit(tree, 0);
  f.ids = ids.join("");
  f.headings = headings.join("\n");
  f.firsts = firsts.join("");
  f.refs = [...refs];
  return f;
}

/** A document's headings and list items, read back from its facts. */
export type Detail = { headings: Map<string, string>; same: Map<string, number>; firsts: Map<string, string> };

export function detail(f: Facts): Detail {
  const d: Detail = { headings: new Map(), same: new Map(), firsts: new Map() };
  for (const line of f.headings ? f.headings.split("\n") : []) {
    const text = line.slice(ID_LENGTH);
    d.headings.set(line.slice(0, ID_LENGTH), text);
    d.same.set(text, (d.same.get(text) ?? 0) + 1);
  }
  for (let i = 0; i < f.firsts.length; i += 2 * ID_LENGTH) d.firsts.set(f.firsts.slice(i, i + ID_LENGTH), f.firsts.slice(i + ID_LENGTH, i + 2 * ID_LENGTH));
  return d;
}
