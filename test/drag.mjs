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
    contextualIdentities: { onUpdated: event },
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

// Fire the real listeners. Any fixed startup delay counts as already over.
function restoreHarness() {
  const listeners = {}, tabs = new Map(), groups = new Map(), marks = new Map(), cache = {};
  const capture = name => ({ addListener(fn) { listeners[name] = fn; } });
  const browser = {
    runtime: { onInstalled: capture("installed"), onStartup: capture("startup") },
    storage: { session: {
      get: async k => k in cache ? { [k]: cache[k] } : {},
      set: async obj => { Object.assign(cache, obj); }
    } },
    sessions: {
      getTabValue: async id => marks.get(id),
      async setTabValue(id, key, store) { marks.set(id, store); },
      async removeTabValue(id) { marks.delete(id); }
    },
    windows: { get: async () => ({ type: "normal" }) },
    contextualIdentities: { onUpdated: capture("container"),
      get: async store => ({ cookieStoreId: store, name: "Work", color: "blue" }),
      query: async () => [{ cookieStoreId: "work", name: "Work", color: "blue" }] },
    tabGroups: { onRemoved: capture("groupRemoved"),
      get: async id => ({ ...groups.get(id) }),
      query: async ({ windowId }) => [...groups.values()]
        .filter(g => windowId === undefined || g.windowId === windowId).map(g => ({ ...g })),
      async update(id, props) { Object.assign(groups.get(id), props); } },
    tabs: { onCreated: capture("created"), onUpdated: capture("updated"), onAttached: capture("attached"),
      get: async id => ({ ...tabs.get(id) }),
      query: async ({ groupId }) => [...tabs.values()]
        .filter(t => groupId === undefined || t.groupId === groupId).map(t => ({ ...t })),
      async group({ groupId, tabIds, createProperties }) {
        if (groupId === undefined) {
          groupId = 100 + groups.size;
          groups.set(groupId, { id: groupId, title: "", ...createProperties });
        }
        for (const id of tabIds) {
          tabs.get(id).groupId = groupId;
          listeners.updated(id, { groupId });
        }
        return groupId;
      } }
  };
  const context = vm.createContext({ browser, console: { warn() {} }, setTimeout: fn => fn() });
  vm.runInContext(source, context);
  const h = {
    tabs, groups, marks, group: browser.tabs.group,
    owner: id => context.owner(id),
    async settle() {
      let last;
      while (last !== (last = vm.runInContext("queue", context))) await last;
    },
    async start() { listeners.startup(); await h.settle(); },
    open(id, windowId, groupId = -1, cookieStoreId = "work") {
      tabs.set(id, { id, windowId, groupId, cookieStoreId });
      listeners.created({ ...tabs.get(id) });
      if (groupId >= 0) listeners.updated(id, { groupId });
    },
    // Firefox restores the tags together with the tabs.
    restore(group, members) {
      groups.set(group.id, group);
      for (const [id, , mark] of members) if (mark) marks.set(id, mark);
      for (const [id, store] of members) h.open(id, group.windowId, group.id, store);
    }
  };
  return h;
}

test("a group restored long after startup stays managed under any title", async () => {
  const h = restoreHarness();
  await h.start();
  h.restore({ id: 7, windowId: 3, title: "Renamed" }, [[1, "work", "work"], [2, "work", "work"]]);
  await h.settle();
  assert.deepEqual([...h.marks], [[1, "work"], [2, "work"]]);
  assert.equal(await h.owner(7), "work");
  h.open(3, 3);
  await h.settle();
  assert.equal(h.tabs.get(3).groupId, 7);
  assert.equal(h.groups.size, 1);
});

test("a loose tab restored before its late group does not start a second one", async () => {
  const h = restoreHarness();
  await h.start();
  h.open(1, 3);
  h.restore({ id: 7, windowId: 3, title: "Renamed" }, [[2, "work", "work"]]);
  await h.settle();
  assert.equal(h.tabs.get(1).groupId, 7);
  assert.equal(h.groups.size, 1);
});

test("a late mixed group keeps its tags but is left alone", async () => {
  const h = restoreHarness();
  await h.start();
  h.restore({ id: 7, windowId: 3, title: "Renamed" }, [[1, "work", "work"], [2, "personal"]]);
  await h.settle();
  assert.deepEqual([...h.marks], [[1, "work"]]);
  assert.equal(await h.owner(7), undefined);
});

test("moving a late restored tab to a manual group still drops its tag", async () => {
  const h = restoreHarness();
  await h.start();
  h.restore({ id: 7, windowId: 3, title: "Renamed" }, [[1, "work", "work"], [2, "work", "work"]]);
  await h.settle();
  const own = await h.group({ tabIds: [1], createProperties: { windowId: 3 } });
  await h.settle();
  assert.deepEqual([...h.marks], [[2, "work"]]);
  assert.equal(await h.owner(own), undefined);
  assert.equal(await h.owner(7), "work");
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
      contextualIdentities: { onUpdated: event, async get() {} },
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
      contextualIdentities: { onUpdated: event },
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

// Real listeners, containers and groups, so changes arrive as Firefox sends them.
function containerHarness({ groups = [], owners = {}, containers }) {
  const event = { addListener() {} };
  const listeners = {}, updates = [], failing = new Set();
  const capture = name => ({ addListener(fn) { listeners[name] = fn; } });
  const cache = Object.fromEntries(Object.entries(owners).map(([id, s]) => ["group-" + id, s]));
  const identities = new Map(containers.map(c => [c.cookieStoreId, c]));
  const tabs = new Map();
  const browser = {
    runtime: { onInstalled: event, onStartup: event },
    storage: { session: {
      get: async k => k in cache ? { [k]: cache[k] } : {},
      set: async obj => { Object.assign(cache, obj); }
    } },
    sessions: { async setTabValue() {}, async getTabValue() {} },
    windows: { get: async () => ({ type: "normal" }) },
    contextualIdentities: { onUpdated: capture("container"),
      get: async store => ({ ...identities.get(store) }),
      query: async () => [...identities.values()].map(c => ({ ...c })) },
    tabGroups: { onRemoved: event,
      query: async ({ windowId }) => groups
        .filter(g => windowId === undefined || g.windowId === windowId).map(g => ({ ...g })),
      async update(id, props) {
        if (failing.has(id)) throw Error("closed");
        updates.push([id, { ...props }]);
        Object.assign(groups.find(g => g.id === id), props);
      } },
    tabs: { onCreated: capture("tab"), onUpdated: event, onAttached: event,
      get: async id => ({ ...tabs.get(id) }),
      query: async ({ groupId }) => [...tabs.values()].filter(t => t.groupId === groupId),
      async group({ groupId, tabIds, createProperties }) {
        if (groupId === undefined) {
          groupId = 100 + groups.length;
          groups.push({ id: groupId, windowId: createProperties.windowId, title: "", color: "blue" });
        }
        for (const id of tabIds) tabs.get(id).groupId = groupId;
        return groupId;
      } }
  };
  const context = vm.createContext({ browser, console: { warn() {} } });
  vm.runInContext(source, context);
  const settle = () => vm.runInContext("queue", context);
  return {
    groups, updates, failing, settle,
    scan: async () => { await context.scan(); await settle(); },
    // Firefox reports the whole container without its previous values.
    change(store, props) {
      Object.assign(identities.get(store), props);
      listeners.container({ contextualIdentity: { ...identities.get(store) } });
    },
    open(id, cookieStoreId, windowId) {
      tabs.set(id, { id, cookieStoreId, windowId, groupId: -1 });
      listeners.tab({ ...tabs.get(id) });
    }
  };
}
const work = () => ({ cookieStoreId: "work", name: "Work", color: "blue", icon: "briefcase" });
const personal = () => ({ cookieStoreId: "personal", name: "Personal", color: "red", icon: "fingerprint" });
const group = (id, windowId, title = "Work", color = "blue") => ({ id, windowId, title, color });

test("a rename or recolour reaches managed groups in every window and no others", async () => {
  const h = containerHarness({
    groups: [group(1, 3), group(2, 4), group(3, 4), group(4, 3, "Personal", "red")],
    owners: { 1: "work", 2: "work", 4: "personal" }, containers: [work(), personal()]
  });
  await h.scan();
  h.change("work", { name: "Job" });
  await h.settle();
  assert.deepEqual(h.updates, [[1, { title: "Job" }], [2, { title: "Job" }]]);
  h.change("work", { color: "turquoise" });
  h.change("work", { color: "toolbar" });
  h.change("work", { name: "Office", color: "green" });
  await h.settle();
  assert.deepEqual(h.groups, [group(1, 3, "Office", "green"), group(2, 4, "Office", "green"),
    group(3, 4), group(4, 3, "Personal", "red")]);
});

test("container changes keep customised titles and colours", async () => {
  const h = containerHarness({
    groups: [group(1, 3, "Projects"), group(2, 4, "Work", "pink")],
    owners: { 1: "work", 2: "work" }, containers: [work()]
  });
  await h.scan();
  h.change("work", { name: "Job", color: "green" });
  await h.settle();
  assert.deepEqual(h.groups, [group(1, 3, "Projects", "green"), group(2, 4, "Job", "pink")]);
});

test("an icon change updates no groups", async () => {
  const h = containerHarness({ groups: [group(1, 3)], owners: { 1: "work" }, containers: [work()] });
  await h.scan();
  h.change("work", { icon: "gift" });
  await h.settle();
  assert.deepEqual(h.updates, []);
});

test("one failing group does not stop the others", async () => {
  const h = containerHarness({
    groups: [group(1, 3), group(2, 4)], owners: { 1: "work", 2: "work" }, containers: [work()]
  });
  await h.scan();
  h.failing.add(1);
  h.change("work", { name: "Job" });
  await h.settle();
  assert.deepEqual(h.updates, [[2, { title: "Job" }]]);
});

test("a group created after startup follows its container", async () => {
  const h = containerHarness({ containers: [work()] });
  h.open(1, "work", 3);
  await h.settle();
  h.change("work", { name: "Job", color: "turquoise" });
  // This tab is handled after the rename but may already see the new name.
  h.open(2, "work", 4);
  await h.settle();
  assert.deepEqual(h.groups.map(g => [g.windowId, g.title, g.color]),
    [[3, "Job", "cyan"], [4, "Job", "cyan"]]);
});

test("a tab organised just before the change event does not hide the change", async () => {
  const h = containerHarness({ groups: [group(1, 3)], owners: { 1: "work" }, containers: [work()] });
  await h.scan();
  h.open(1, "work", 4);
  h.change("work", { name: "Job" });
  await h.settle();
  assert.deepEqual(h.groups.map(g => g.title), ["Job", "Job"]);
});
