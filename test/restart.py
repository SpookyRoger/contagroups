"""Smoke test using two headless Firefox processes and temporary add-on loading."""
import os, json, socket, subprocess, tempfile, time, zipfile
from pathlib import Path

def start(profile):
    with socket.socket() as probe:
        probe.bind(('127.0.0.1',0))
        port = probe.getsockname()[1]
    (profile/'user.js').write_text(f'user_pref("marionette.port", {port});\nuser_pref("browser.startup.page", 3);\nuser_pref("browser.shell.checkDefaultBrowser", false);\n')
    proc = subprocess.Popen(['firefox-esr','--headless','--no-remote','--profile',str(profile),'--marionette'], env=dict(os.environ, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS="1", GSETTINGS_BACKEND="memory", XDG_RUNTIME_DIR=str(profile), XDG_CACHE_HOME=str(profile/"cache"), XDG_CONFIG_HOME=str(profile/"config"), HOME=str(profile)), stdout=subprocess.DEVNULL)
    for _ in range(150):
        try:
            sock = socket.create_connection(('127.0.0.1',port),timeout=15)
            break
        except OSError:
            time.sleep(.1)
    else:
        proc.terminate()
        raise RuntimeError("Firefox did not start")
    f = sock.makefile('rb')
    def read():
        n = b''
        while (c:=f.read(1)) != b':':
            if not c: raise EOFError()
            n += c
        return json.loads(f.read(int(n)))
    read()
    def call(name, **params):
        msg = json.dumps([0,1,name,params]).encode()
        sock.sendall(str(len(msg)).encode()+b':'+msg)
        result = read()
        if result[2]: raise RuntimeError(result[2])
        return result[3]
    call('WebDriver:NewSession',capabilities={'alwaysMatch':{}})
    return proc, call

# The test-only driver uses a local extension page title to report results.
driver = """
(async () => {
  const wait = ms => new Promise(r => setTimeout(r,ms));
  await wait(2400);
  const store = (await browser.contextualIdentities.query({}))[0].cookieStoreId;
  const groups = () => browser.tabGroups.query({});
  const before = await groups();
  const previous = await browser.tabs.query({cookieStoreId:store});
  const marked = await Promise.all(previous.map(t => browser.sessions.getTabValue(t.id,MARK)));
  const added = await browser.tabs.create({cookieStoreId:store,url:'about:blank'});
  await wait(1000);
  const tab = await browser.tabs.get(added.id);
  const result = {before:before.length, after:(await groups()).length, marked,
    store, group:tab.groupId, old:previous.map(t => t.groupId), owner:await owner(tab.groupId)};
  if (!previous.length) {
    // Firefox can restore a window long after startup. Its renamed group must
    // stay managed until the user moves a tab to a group of their own.
    const other = await browser.windows.create({url:'about:blank'});
    const open = windowId => browser.tabs.create({windowId,cookieStoreId:store,url:browser.runtime.getURL('result.html')});
    const first = await open(other.id);
    await wait(500);
    await browser.tabGroups.update((await browser.tabs.get(first.id)).groupId, {title:'Renamed'});
    await wait(500);
    await browser.windows.remove(other.id);
    await wait(500);
    const [{window:closed}] = await browser.sessions.getRecentlyClosed({maxResults:1});
    const {window:late} = await browser.sessions.restore(closed.sessionId);
    await wait(1000);
    const [group] = await browser.tabGroups.query({windowId:late.id});
    const [kept] = await browser.tabs.query({groupId:group.id});
    const next = await open(late.id);
    await wait(500);
    result.late = [group.title, await browser.sessions.getTabValue(kept.id,MARK), await owner(group.id),
      (await browser.tabs.get(next.id)).groupId === group.id];
    const own = await browser.tabs.group({tabIds:[kept.id],createProperties:{windowId:late.id}});
    await wait(500);
    result.moved = [await browser.sessions.getTabValue(kept.id,MARK) ?? null, await owner(own) ?? null];
    await browser.windows.remove(late.id);
  }
  if (previous.length) {
    // Simulate a native group already present alongside a managed duplicate.
    // Holding the queue keeps the extension from grouping the native tab first.
    let release;
    run(() => new Promise(r => release = r));
    await wait(0);
    const native = await browser.tabs.create({cookieStoreId:store,url:'about:blank'});
    const id = await browser.tabs.group({tabIds:[native.id]});
    const {name} = await browser.contextualIdentities.get(store);
    await browser.tabGroups.update(id, {title:name});
    await scan();
    release();
    const next = await browser.tabs.create({cookieStoreId:store,url:'about:blank'});
    await wait(500);
    const members = await browser.tabs.query({groupId:id});
    result.merged = (await groups()).length === 1 && members.length === 4 &&
      members.some(t => t.id === next.id) && await owner(id) === store &&
      await browser.sessions.getTabValue(native.id,MARK) === store;
    // A container change reaches managed groups in every window, but not others.
    const other = await browser.windows.create({url:'about:blank'});
    const far = await browser.tabs.create({windowId:other.id,cookieStoreId:store,url:'about:blank'});
    await wait(500);
    const managed = (await browser.tabs.get(far.id)).groupId;
    const plain = await browser.tabs.create({windowId:other.id,url:'about:blank'});
    const unowned = await browser.tabs.group({tabIds:[plain.id],createProperties:{windowId:other.id}});
    await browser.tabGroups.update(unowned, {title:name,color:'red'});
    await browser.contextualIdentities.update(store, {name:'Renamed',color:'turquoise'});
    await wait(500);
    const look = async g => { const {title,color} = await browser.tabGroups.get(g); return [title,color]; };
    result.followed = [(await look(id))[0], await look(managed), await look(unowned)];
    result.name = name;
    await browser.windows.remove(other.id);
  }
  return JSON.stringify(result);
})().catch(e => String(e)).then(text => browser.tabs.create({url:browser.runtime.getURL('result.html')+'#'+encodeURIComponent(text)}));
"""
with tempfile.TemporaryDirectory() as root:
    profile = Path(root)/'profile'
    profile.mkdir()
    xpi = Path(root)/'test.xpi'
    with zipfile.ZipFile(xpi,'w') as out:
        out.write('extension/manifest.json','manifest.json')
        out.writestr('background.js', Path('extension/background.js').read_text()+'\n'+driver)
        out.writestr('result.html','<script src="result.js"></script>')
        out.writestr('result.js','document.title = decodeURIComponent(location.hash.slice(1));')
    for cycle in range(2):
        proc, call = start(profile)
        try:
            time.sleep(1)
            call('Addon:Install',path=str(xpi),temporary=True)
            time.sleep(5)
            # The result tab opens when the driver finishes, in whichever window is current.
            title = ''
            deadline = time.time()+15
            while not title and time.time() < deadline:
                for handle in call('WebDriver:GetWindowHandles'):
                    try:
                        call('WebDriver:SwitchToWindow',handle=handle)
                        if call('WebDriver:GetCurrentURL')['value'].startswith('moz-extension:'):
                            title = call('WebDriver:GetTitle')['value']
                    except RuntimeError:
                        pass  # A test window closed in between.
                if not title: time.sleep(.5)
            print(cycle,title,flush=True)
            r = json.loads(title)
            assert r['after']==1 and r['group']>=0 and r['owner']==r['store']
            if not cycle:
                assert r['late']==['Renamed',r['store'],r['store'],True]
                assert r['moved']==[None,None]
            if cycle:
                assert r['before']==1 and r['old']==[r['group']] and r['marked']==[r['store']]
                assert r['merged']
                assert r['followed']==['Renamed',['Renamed','cyan'],[r['name'],'red']]
        finally:
            try:
                call('Marionette:Quit',flags=['eAttemptQuit'])
                proc.wait(timeout=12)
            finally:
                if proc.poll() is None: proc.terminate(); proc.wait()
