import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
function setup(overrides = {}, options = {}) {
  const event = { addListener() {} };
  const tab = { id: 1, windowId: 3, groupId: 8, index: 2, active: true,
    cookieStoreId: "firefox-default", url: "about:newtab", status: "complete", ...overrides };
  const tabs = new Map([[1, tab]]);
  const browser = {
    sessions: { async setTabValue() {}, async removeTabValue() {} },
    storage: { session: { get: async () => options.manual ? {} : { "group-8": "work" } } },
    windows: { get: async () => ({ type: "normal" }) },
    runtime: { onInstalled: event, onStartup: event },
    tabGroups: { onRemoved: event },
    tabs: {
      onCreated: event, onUpdated: event, onAttached: event,
      async get(id) {
        if (!tabs.has(id)) throw Error("closed");
        return { ...tabs.get(id) };
      },
      async create(props) {
        if (options.fail) throw Error("failed");
        if (options.navigate) tab.url = "https://example.org/";
        tab.active = false;
        const next = { ...props, id: 2, groupId: -1 };
        tabs.set(2, next);
        return next;
      },
      async group({ groupId, tabIds }) { tabs.get(tabIds[0]).groupId = groupId; },
      async ungroup(id) { tabs.get(id).groupId = -1; },
      async remove(id) { tabs.delete(id); }
    }
  };
  const context = vm.createContext({ browser });
  vm.runInContext(source, context);
  return { tab, tabs, drop: () => context.organise(1, 8) };
}

test("blank drop creates a Work tab directly in the same window", async () => {
  const h = setup();
  await h.drop();
  assert.equal(h.tabs.has(1), false);
  assert.deepEqual({ ...h.tabs.get(2) }, {
    id: 2, groupId: 8, windowId: 3, active: true, index: 3, cookieStoreId: "work"
  });
});

for (const props of [{ url: "https://example.org/" }, { url: "about:blank" },
  { status: "loading" }, { openerTabId: 9 }, { active: false }]) {
  test("keep original for " + JSON.stringify(props), async () => {
    const h = setup(props);
    await h.drop();
    assert.equal(h.tabs.size, 1);
    assert.equal(h.tabs.get(1).groupId, -1);
  });
}

test("navigation during creation keeps the live page", async () => {
  const h = setup({}, { navigate: true });
  await h.drop();
  assert.equal(h.tabs.get(1).url, "https://example.org/");
  assert.equal(h.tab.groupId, -1);
});

test("failure preserves the original outside Work", async () => {
  const h = setup({}, { fail: true });
  await assert.rejects(h.drop(), /failed/);
  assert.equal(h.tabs.get(1).groupId, -1);
});

test("ignore manual groups, private windows, pinned tabs and correct containers", async () => {
  for (const h of [setup({}, { manual: true }), setup({ incognito: true }),
    setup({ pinned: true }), setup({ cookieStoreId: "work" })]) {
    await h.drop();
    assert.equal(h.tabs.size, 1);
    assert.equal(h.tabs.get(1).groupId, 8);
  }
});

test("recover a changed ID only for a fully marked single-store group", async () => {
  for (const [stores, marks, expected] of [
    [["work","work"], ["work","work"], "work"],
    [["work","work"], ["work",undefined], undefined],
    [["work","personal"], ["work","personal"], undefined],
    [["work"], [undefined], undefined]
  ]) {
    const event = { addListener() {} };
    const cache = {};
    const browser = {
      runtime: { onStartup: event, onInstalled: event },
      tabGroups: { onRemoved: event },
      contextualIdentities: { async get() {} },
      storage: { session: { get: async () => cache, set: async obj => Object.assign(cache,obj) } },
      sessions: { getTabValue: async id => marks[id] },
      tabs: { onCreated: event, onUpdated: event, onAttached: event,
        query: async () => stores.map((cookieStoreId,id) => ({ cookieStoreId,id })) }
    };
    const context = vm.createContext({ browser });
    vm.runInContext(source, context);
    await context.recover({ id: 42, title: "Work", windowId: 4 });
    assert.equal(await context.owner(42), expected);
  }
});

test("reuse only a unique same-window group with matching name and container", async () => {
  for (const [titles, stores, expected] of [
    [["Work"], [["work", "work"]], 1],
    [["Work"], [["work", "firefox-default"]], null],
    [["Work"], [["personal"]], null],
    [["Projects"], [["work"]], undefined],
    [["Work", "Work"], [["work"], ["work"]], null],
    [["Work", "Work"], [["personal"], ["work"]], 2]
  ]) {
    const event = { addListener() {} };
    const cache = {}, marks = [];
    const browser = {
      runtime: { onInstalled: event, onStartup: event },
      storage: { session: { get: async () => cache, set: async obj => Object.assign(cache, obj) } },
      sessions: { async setTabValue(id, key, store) { marks.push([id, store]); } },
      tabGroups: { onRemoved: event, async query({ windowId }) {
        assert.equal(windowId, 3);
        return titles.map((title, i) => ({ title, id: i+1, windowId }));
      } },
      tabs: { onCreated: event, onUpdated: event, onAttached: event,
        async query({ windowId, groupId }) {
          assert.equal(windowId, 3);
          return stores[groupId-1].map((cookieStoreId, id) => ({ id, cookieStoreId }));
        } }
    };
    const context = vm.createContext({ browser });
    vm.runInContext(source, context);
    assert.equal(await context.destination(3, { name: "Work", cookieStoreId: "work" }), expected);
    assert.deepEqual(marks, expected ? stores[expected-1].map((s, i) => [i, s]) : []);
    assert.deepEqual(cache, expected ? { ["group-" + expected]: "work" } : {});
  }
});
