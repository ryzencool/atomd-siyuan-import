// SiYuan's documents as its export holds them: a `.sy` file is the JSON of
// a Lute tree (github.com/88250/lute, ast/node.go). Only the fields the
// import reads are typed; `[]byte` fields come as base64.

export type ListData = {
  /** 0 bullets, 1 numbers, 3 tasks. */
  Typ?: number;
  Tight?: boolean;
  Start?: number;
  /** `.` (46) or `)` (41). */
  Delimiter?: number;
  Num?: number;
};

export type SyNode = {
  ID?: string;
  Type: string;
  Data?: string;
  Spec?: string;
  Properties?: Record<string, string>;
  Children?: SyNode[];

  HeadingLevel?: number;
  ListData?: ListData;
  TaskListItemChecked?: boolean;
  /** The character in the brackets, as a number. */
  TaskListItemMarker?: number;
  IsFencedCodeBlock?: boolean;
  CodeBlockInfo?: string;
  TableAligns?: number[];
  FootnotesRefLabel?: string;
  LinkRefLabel?: string;

  TextMarkType?: string;
  TextMarkTextContent?: string;
  TextMarkAHref?: string;
  TextMarkATitle?: string;
  TextMarkInlineMathContent?: string;
  TextMarkInlineMemoContent?: string;
  TextMarkBlockRefID?: string;
  TextMarkBlockRefSubtype?: string;
  TextMarkFileAnnotationRefID?: string;

  AttributeViewID?: string;
  AttributeViewType?: string;

  CalloutType?: string;
  CalloutTitle?: string;
  CalloutTitleExplicit?: boolean;
  CalloutIcon?: string;
  TabItemTitle?: string;
};

/** Base64 as Go's JSON writes `[]byte`, as text. */
export function bytes(b64: string | undefined): string {
  if (!b64) return "";
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(out);
  } catch {
    return "";
  }
}

export const kids = (n: SyNode): SyNode[] => n.Children ?? [];

/** When a block was made: its id begins with the time (`20250625164914-…`). */
export function idTime(id: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})-/.exec(id);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}` : null;
}

/** `20250625164914` as `2025-06-25T16:49:14`. */
export function stamp(s: string | undefined): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(s ?? "");
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}` : null;
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: "\u00a0" };

/** `&lt;` and its kind back to what they stand for. */
export function unescape(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
    }
    return ENTITIES[e.toLowerCase()] ?? all;
  });
}

/** What a block says, without marks: a heading's text, a row's title. */
export function plain(n: SyNode): string {
  if (n.Type === "NodeText") return n.Data ?? "";
  if (n.Type === "NodeTextMark") {
    if (n.TextMarkType?.split(" ").includes("inline-math")) return n.TextMarkInlineMathContent ?? "";
    return n.TextMarkTextContent ?? "";
  }
  if (n.Type === "NodeBackslashContent" || n.Type === "NodeCodeSpanContent" || n.Type === "NodeInlineMathContent") return n.Data ?? "";
  if (n.Type === "NodeLinkText") return n.Data ?? "";
  if (n.Type === "NodeImage" || n.Type === "NodeKramdownSpanIAL" || n.Type === "NodeHeadingC8hMarker") return "";
  return kids(n).map(plain).join("");
}

/** The first plain text of a block, for a title. */
export function firstText(nodes: SyNode[]): string {
  for (const n of nodes) {
    const text = plain(n).replace(/\u200b/g, "").trim();
    if (text) return text.split("\n")[0];
  }
  return "";
}
