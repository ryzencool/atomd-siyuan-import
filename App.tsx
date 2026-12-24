// SiYuan import: an export of SiYuan (Export Data, or a notebook's
// .sy.zip) as Markdown notes, its databases as tables of notes. Nothing
// leaves the device: the ZIP is copied into the plugin's own folder,
// unpacked there, read, and removed afterwards.
import "./atomd/assets";
import * as fs from "fs/promises";
import { Checkbox, Column, Input, Text, call, commands, dialog, settings, state, statusBar, t, toast, vault, workspace } from "atomd";
import type { Condition } from "atomd";
import { type Export, scan } from "./src/export";
import { type Entry, Importer, type Io, type Issue, type Mode, type Report } from "./src/importer";

/** Where the picked ZIP and what it unpacks to stay while importing. */
const WORK = "import";
const scope = "vault" as const;

type Settings = { folder?: string; mode?: Mode };

class Stop extends Error {}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Removes `path` in the plugin's folder, with what is in it. */
async function removeTree(path: string): Promise<void> {
  let stat;
  try {
    stat = await fs.lstat(path);
  } catch {
    return;
  }
  if (stat.isDirectory()) {
    for (const name of await fs.readdir(path)) await removeTree(`${path}/${name}`);
    await fs.rmdir(path);
  } else {
    await fs.unlink(path);
  }
}

const readText = async (path: string) => (await fs.readFile(path, "utf8")) as string;

// ------------------------------------------------------------ the vault

const ID = "frontmatter.siyuan-id" as const;
const ROW = "frontmatter.siyuan-row" as const;

async function files(where: Condition | undefined, select: string[], each: (row: { path: string; frontmatter?: Record<string, unknown> }) => void) {
  for (let cursor: string | null = null; ; ) {
    const page: Awaited<ReturnType<typeof vault.queryFiles>> = await vault.queryFiles({ ...(where ? { where } : {}), select: select as never, limit: 1000, cursor });
    if (!page.ready) throw new Stop(t("error.indexing"));
    for (const row of page.rows) each(row as { path: string; frontmatter?: Record<string, unknown> });
    if (!page.next) return;
    cursor = page.next;
  }
}

const isTaken = (error: string) => /already exists|exists already|ERR_EXISTS/i.test(error);

const io: Io = {
  async paths() {
    const out: string[] = [];
    await files(undefined, ["path"], (row) => out.push(row.path));
    return out;
  },
  async noted() {
    const out = new Map<string, string>();
    await files({ or: [{ field: ID, op: "exists" }, { field: ROW, op: "exists" }] }, ["path", ID, ROW], (row) => {
      const id = row.frontmatter?.["siyuan-id"];
      const item = row.frontmatter?.["siyuan-row"];
      if (typeof id === "string" && !out.has(id)) out.set(id, row.path);
      if (typeof item === "string" && !out.has(`row-${item}`)) out.set(`row-${item}`, row.path);
    });
    return out;
  },
  async read(path) {
    try {
      const { text, hash } = await call("atomd.vault.read", { path });
      return { text: text ?? "", hash };
    } catch {
      return null;
    }
  },
  async apply(ops) {
    const sent = ops.map((o) =>
      "from" in o ? { op: "create" as const, path: o.path, from: o.from } : o.ifHash ? { op: "write" as const, path: o.path, text: o.text, ifHash: o.ifHash } : { op: "create" as const, path: o.path, text: o.text },
    );
    const answers = await call("atomd.vault.batch", { ops: sent }, { timeout: 0 });
    return answers.map((a) => (a.error === undefined ? { hash: a.hash } : { error: a.error, taken: isTaken(a.error) }));
  },
  source: readText,
  async entries() {
    const out = new Map<string, Entry>();
    for (let after: string | undefined; ; ) {
      const { entries, next } = await call("atomd.storage.list", { prefix: "e/", values: true, limit: 1000, scope, ...(after ? { after } : {}) });
      for (const e of entries) out.set(e.key.slice(2), e.value as Entry);
      if (!next) return out;
      after = next;
    }
  },
  async save(entries) {
    for (let i = 0; i < entries.length; i += 500) {
      await call("atomd.storage.batch", { scope, ops: entries.slice(i, i + 500).map(([id, value]) => ({ op: "set" as const, key: `e/${id}`, value })) });
    }
  },
};

// ------------------------------------------------------------ the export

async function readExport(): Promise<Export | null> {
  const picked = await call("atomd.data.pick", {
    to: WORK,
    title: t("pick.file"),
    filters: [{ name: t("pick.filter"), extensions: ["zip"] }],
  }, { timeout: 0 });
  if (!picked?.length) return null;
  statusBar.set(t("status.unpacking"), { icon: "download" });
  const base = `${WORK}/export`;
  const { files: list } = await call("atomd.data.unzip", { from: picked[0].path, to: base }, { timeout: 0 });
  // Unpacked, the copy only takes disk space: an export may be gigabytes.
  await fs.unlink(picked[0].path).catch(() => {});
  const all = [...list];
  // Several notebooks at once: each is an archive of its own inside.
  const inner = list.filter((f) => /(?:^|\/)notebooks\/[^/]+\.sy\.zip$/i.test(f));
  for (const [i, from] of inner.entries()) {
    const { files } = await call("atomd.data.unzip", { from, to: `${base}/notebook-${i}` }, { timeout: 0 });
    await fs.unlink(from).catch(() => {});
    all.push(...files);
  }
  const found = await scan(base, all, readText);
  if (!found.docs.size) throw new Stop(t("error.notExport"));
  return found;
}

// ------------------------------------------------------------ asking

type Choice = { boxes: Set<string>; folder: string };

async function ask(found: Export, folder: string): Promise<Choice | null> {
  const counts = new Map<string, number>();
  for (const d of found.docs.values()) counts.set(d.box, (counts.get(d.box) ?? 0) + 1);
  const open = found.boxes.filter((b) => !b.locked);
  const initial: Record<string, unknown> = { folder };
  open.forEach((_, i) => (initial[`box-${i}`] = true));
  let error = "";
  let values = initial;
  for (;;) {
    const answer = await dialog.show(
      { title: t("pick.title"), buttons: [{ id: "cancel", label: t("cancel") }, { id: "ok", label: t("import"), variant: "primary" }] },
      () => {
        const form = state({ ...values });
        return (
          <Column gap={10}>
            <Column gap={4}>
              {open.map((b, i) => <Checkbox key={`box-${i}`} id={`box-${i}`} label={t("pick.box", { name: b.name, count: counts.get(b.id) ?? 0 })} value={form.bind(`box-${i}`)} />)}
              {found.boxes.filter((b) => b.locked).map((b, i) => <Text key={`locked-${i}`} tone="muted">{t("pick.locked", { name: b.name })}</Text>)}
            </Column>
            <Text size="sm">{t("pick.folder")}</Text>
            <Input id="folder" value={form.bind("folder")} />
            {error ? <Text tone="danger">{error}</Text> : null}
          </Column>
        );
      },
    );
    if (answer.button !== "ok") return null;
    values = { ...values, ...answer.state };
    const at = String(values.folder ?? "").trim().replace(/^\/+|\/+$/g, "");
    const boxes = new Set(open.filter((_, i) => values[`box-${i}`] !== false).map((b) => b.id));
    if (!at || at.split("/").some((p) => !p || p.startsWith(".") || /[\\:*?"<>|]/.test(p))) error = t("error.folder");
    else if (!boxes.size) error = t("error.none");
    else return { boxes, folder: at };
  }
}

// ------------------------------------------------------------ the command

let busy = false;
let stopping = false;

async function run() {
  if (busy) return toast.show(t("error.busy"));
  busy = true;
  stopping = false;
  try {
    await removeTree(WORK);
    const found = await readExport();
    statusBar.set(null);
    if (!found) return;
    const saved = await settings.get<Settings>();
    const choice = await ask(found, saved.folder ?? "SiYuan");
    if (!choice) return;
    if (choice.folder !== saved.folder) await settings.set("folder", choice.folder);
    // The count shows a few times a second, not on every note.
    let shown = 0;
    const report = await new Importer(found, io, {
      folder: choice.folder,
      mode: saved.mode ?? "update",
      boxes: choice.boxes,
      labels: { untitled: t("untitled"), table: t("name.table") },
      progress: (done, total) => {
        if (done < total && Date.now() - shown < 200) return;
        shown = Date.now();
        statusBar.set(t("status.importing", { done, total }), { icon: "download", tooltip: t("status.stop") });
      },
      stopped: () => stopping,
    }).run();
    statusBar.set(null);
    await tell(report);
  } catch (e) {
    toast.show(e instanceof Stop ? e.message : t("error.failed", { error: message(e) }));
  } finally {
    busy = false;
    statusBar.set(null);
    await removeTree(WORK).catch(() => {});
  }
}

const ISSUES: Issue["kind"][] = ["failed", "kept", "asset", "ref", "query", "widget", "annotation", "template", "rollup", "view"];

async function tell(report: Report) {
  const lines = [
    t("done.count", { notes: report.notes, tables: report.tables }),
    ...(report.same ? [t("done.same", { count: report.same })] : []),
  ];
  if (!report.issues.length && !report.stopped) toast.show(lines.join(" · "));
  else {
    await dialog.show({ title: t(report.stopped ? "done.stopped" : "done.title"), buttons: [{ id: "ok", label: t("ok"), variant: "primary" }] }, () => (
      <Column gap={12}>
        <Text>{lines.join(" · ")}</Text>
        {ISSUES.map((kind) => {
          const of = report.issues.filter((i) => i.kind === kind);
          return of.length ? (
            <Column key={kind} gap={2}>
              <Text weight="semibold">{t(`issue.${kind}` as "issue.failed", { count: of.length })}</Text>
              {of.slice(0, 20).map((i, n) => <Text key={`${kind}${n}`} size="sm" tone="muted">{[i.where, i.detail].filter(Boolean).join(" · ")}</Text>)}
              {of.length > 20 ? <Text size="sm" tone="muted">…</Text> : null}
            </Column>
          ) : null;
        })}
      </Column>
    ));
  }
  if (report.first) await workspace.openFile(report.first).catch(() => {});
}

statusBar.onPressed(async () => {
  if (busy && !stopping && await dialog.confirm(t("stop.title"), { confirmLabel: t("stop.confirm"), danger: true })) stopping = true;
});

commands.onInvoked((id) => {
  if (id === "siyuan-import.import") void run();
});
