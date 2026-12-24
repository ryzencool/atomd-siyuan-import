// The command as a person runs it: the ZIP, the notebooks, the import,
// against the in-memory vault of atomd/test.ts. The unpacked export is
// read from `exported` through a stand-in `fs`.
import { expect, open, test } from "nsh/test";
import type { UiSpec } from "atomd";
import { fakeAtomd, uiTexts } from "atomd/test";
import en from "./i18n/en.json";

const BOX = "20250101000000-boxboxb";
const DOC = "20250101000001-rootdoc";
const NEXT = "20250101000002-nextdoc";
const BASE = "import/export";
const doc = (id: string, title: string, words: string) => JSON.stringify({
  ID: id, Type: "NodeDocument", Spec: "2", Properties: { id, title, type: "doc", updated: "20250101000000" },
  Children: [{ ID: `${id.slice(0, 15)}para000`, Type: "NodeParagraph", Children: [{ Type: "NodeText", Data: words }] }],
});
const exported: Record<string, string> = {
  [`${BASE}/data-1/${BOX}/.siyuan/conf.json`]: JSON.stringify({ name: "Work", sort: 1 }),
  [`${BASE}/data-1/${BOX}/${DOC}.sy`]: doc(DOC, "Hello", "first words"),
  // A notebook's own export: its folder is its name.
  [`${BASE}/notebook-0/Diary/.siyuan/conf.json`]: JSON.stringify({ name: "Diary", sort: 2 }),
  [`${BASE}/notebook-0/Diary/${NEXT}.sy`]: doc(NEXT, "Day", "a day"),
  [`${BASE}/data-1/assets/x.png`]: "PNG",
};

function setup(answers: { button: string; state?: Record<string, unknown> }[], files = exported) {
  const atomd = fakeAtomd({}, { i18n: { en } });
  const storage = new Map<string, unknown>();
  const settings: Record<string, unknown> = {};
  const modals: UiSpec[] = [];
  const fake = atomd.host.handlers as Record<string, (data: never) => unknown>;
  const handlers: Record<string, (data: any) => unknown> = {
    ...fake,
    "atomd.data.pick": ({ to }) => [{ path: `${to}/siyuan.zip`, name: "siyuan.zip", size: 1 }],
    "atomd.data.unzip": () => ({ files: Object.keys(files), bytes: 1 }),
    "atomd.dialog.show": ({ spec }) => {
      modals.push(spec);
      const answer = answers.shift() ?? { button: "ok" };
      return { button: answer.button, values: {}, state: { ...spec.state, ...answer.state } };
    },
    "atomd.statusBar.set": () => null,
    "atomd.workspace.openFile": () => null,
    "atomd.settings.get": () => settings,
    "atomd.settings.set": ({ key, value }) => {
      settings[key] = value;
      return settings;
    },
    "atomd.storage.list": ({ prefix }) => ({
      entries: [...storage].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })),
      next: null,
    }),
    "atomd.storage.batch": ({ ops }) => {
      for (const op of ops) {
        if (op.op === "set") storage.set(op.key, op.value);
        else storage.delete(op.key);
      }
      return null;
    },
  };
  const removed: string[] = [];
  const fs = {
    unlink: (path: string) => void removed.push(path),
    readFile: (path: string) => {
      if (!(path in files)) throw new Error(`no ${path}`);
      return files[path];
    },
    lstat: () => {
      throw new Error("ENOENT");
    },
  };
  const options = { host: { ...atomd.host, handlers }, modules: { "fs/promises": fs } };
  return { atomd, options, settings, modals, storage, removed };
}

test("the notebooks chosen become notes in the folder given", async () => {
  const { atomd, options, settings, modals, removed } = setup([{ button: "ok", state: { folder: "From SiYuan", "box-1": false } }]);
  using app = await open("./App.tsx", options);
  await atomd.command(app, "siyuan-import.import");
  await app.waitUntil(() => atomd.notices.length > 0);
  expect(uiTexts(modals[0])).toContain("Folder");
  expect(modals[0].state).toEqual({ folder: "SiYuan", "box-0": true, "box-1": true });
  expect(atomd.notices.at(-1)?.message).toBe("1 notes, 0 tables");
  expect([...atomd.notes.keys()]).toEqual(["From SiYuan/Work/Hello.md"]);
  expect(atomd.notes.get("From SiYuan/Work/Hello.md")).toContain('siyuan-id: "20250101000001-rootdoc"\n');
  expect(atomd.notes.get("From SiYuan/Work/Hello.md")).toContain("\nfirst words\n");
  expect(settings).toEqual({ folder: "From SiYuan" });
  // The copy of the ZIP goes once it is unpacked.
  expect(removed).toEqual(["import/siyuan.zip"]);
});

test("again: what is there and unchanged is left", async () => {
  const { atomd, options } = setup([{ button: "ok" }, { button: "ok" }]);
  using app = await open("./App.tsx", options);
  await atomd.command(app, "siyuan-import.import");
  await app.waitUntil(() => atomd.notices.length === 1);
  expect(atomd.notices.at(-1)?.message).toBe("2 notes, 0 tables");
  await atomd.command(app, "siyuan-import.import");
  await app.waitUntil(() => atomd.notices.length === 2);
  expect(atomd.notices.at(-1)?.message).toBe("0 notes, 0 tables · 2 unchanged");
  expect([...atomd.notes.keys()].sort()).toEqual(["SiYuan/Diary/Day.md", "SiYuan/Work/Hello.md"]);
});

test("nothing chosen asks again; cancel leaves", async () => {
  const { atomd, options, modals } = setup([
    { button: "ok", state: { "box-0": false, "box-1": false } },
    { button: "cancel" },
  ]);
  using app = await open("./App.tsx", options);
  await atomd.command(app, "siyuan-import.import");
  await app.waitUntil(() => modals.length === 2);
  expect(uiTexts(modals[1])).toContain(en["error.none"]);
  expect(atomd.notes.size).toBe(0);
});

test("a ZIP that isn't SiYuan's says how to make one", async () => {
  const { atomd, options } = setup([], { [`${BASE}/notes/a.md`]: "# a" });
  using app = await open("./App.tsx", options);
  await atomd.command(app, "siyuan-import.import");
  await app.waitUntil(() => atomd.notices.length > 0);
  expect(atomd.notices.at(-1)?.message).toBe(en["error.notExport"]);
});
