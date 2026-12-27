importScripts('fill.js');
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

const INTERVAL_MIN = 20; // pauza dintre două postări
const SKIP_MIN = 1;      // pauza după un grup în care nu s-a postat nimic
const WATCHDOG_MIN = 6;  // dacă o postare nu se termină în acest timp, ne oprim
const ALARM = 'auto';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const getAuto = async () => (await chrome.storage.local.get('auto')).auto;
const setAuto = auto => chrome.storage.local.set({ auto });
const isCurrent = async id => { const a = await getAuto(); return !!a?.active && a.id === id; };

async function finish(auto, msg) {
  await chrome.alarms.clear(ALARM);
  chrome.power.releaseKeepAwake();
  await setAuto({ ...auto, active: false, working: false, nextAt: null, msg });
}

async function openGroup(auto, gid) {
  const url = `https://www.facebook.com/groups/${gid}`;
  let tab = auto.tabId && await chrome.tabs.get(auto.tabId).catch(() => null);
  if (tab) {
    await chrome.tabs.update(tab.id, { url, active: true });
    // Facebook nu desenează fereastra de postare într-o fereastră ascunsă.
    await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    tab = await chrome.tabs.create({ url, active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  }
  await sleep(800);
  for (let i = 0; i < 120 && (await chrome.tabs.get(tab.id)).status !== 'complete'; i++) await sleep(250);
  return chrome.tabs.get(tab.id);
}

async function step() {
  let auto = await getAuto();
  if (!auto?.active) return;
  if (auto.working) return finish(auto, 'Oprit: ultima postare a fost întreruptă. Verifică grupul înainte să reiei.');
  const { id } = auto, gid = auto.queue[auto.pos];
  auto = { ...auto, working: true, nextAt: null };
  await setAuto(auto);
  await chrome.alarms.create(ALARM, { delayInMinutes: WATCHDOG_MIN });
  chrome.power.requestKeepAwake('display');
  const alive = setInterval(() => chrome.runtime.getPlatformInfo(), 10000); // ține workerul pornit

  let res;
  try {
    const tab = await openGroup(auto, gid);
    auto.tabId = tab.id;
    if (!/^https:\/\/(www|web)\.facebook\.com\/groups\//.test(tab.url || ''))
      res = { ok: false, stop: true, msg: 'Facebook nu a deschis grupul. Verifică dacă ești conectat și dacă îți cere o confirmare.' };
    else
      res = (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: fillComposer, args: [auto.ad, id] }))[0].result;
    res ||= { ok: false, stop: true, msg: 'Pagina s-a închis sau s-a reîncărcat în timpul postării. Verifică grupul.' };
  } catch (e) {
    res = { ok: false, stop: true, msg: 'Eroare: ' + e.message };
  } finally {
    clearInterval(alive);
  }

  if (res.posted) {
    const { log = [] } = await chrome.storage.local.get('log');
    await chrome.storage.local.set({ log: [...log, { ad: auto.ad, group: gid, at: Date.now() }] });
  }
  const results = [...auto.results, { group: gid, ok: !!res.posted, msg: res.msg, at: Date.now() }];
  if (!await isCurrent(id)) { // oprit de utilizator între timp
    const now = await getAuto();
    if (now?.id === id) await setAuto({ ...now, results });
    return;
  }
  auto = { ...auto, working: false, results, pos: auto.pos + 1 };
  if (res.stop) return finish(auto, 'Oprit: ' + res.msg);
  if (auto.pos >= auto.queue.length) return finish(auto, 'Gata, am trecut prin toate grupurile.');
  auto.nextAt = Date.now() + (res.posted ? INTERVAL_MIN : SKIP_MIN) * 60000;
  await setAuto(auto);
  await chrome.alarms.create(ALARM, { when: auto.nextAt });
}

chrome.alarms.onAlarm.addListener(a => { if (a.name === ALARM) return step(); });

chrome.runtime.onMessage.addListener((m, _s, reply) => {
  (async () => {
    const auto = await getAuto();
    if (m.type === 'autoStart' && !auto?.active) {
      await setAuto({ id: crypto.randomUUID(), active: true, working: false, ad: m.ad, queue: m.queue, pos: 0, results: [], tabId: null, msg: '' });
      reply(true);
      await step();
    } else {
      if (m.type === 'autoStop' && auto?.active) await finish(auto, 'Oprit de tine.');
      reply(true);
    }
  })();
  return true;
});

// După repornirea Chrome nu continuăm pe ascuns: utilizatorul pornește din nou.
chrome.runtime.onStartup.addListener(async () => {
  const auto = await getAuto();
  if (auto?.active) await finish(auto, 'Oprit: Chrome a fost închis. Pornește din nou pentru grupurile rămase.');
});
