const $ = id => document.getElementById(id);
const DAY = 864e5;
const REPEAT_DAYS = 7;   // un anunț postat recent într-un grup vine debifat
const DAILY_ADVICE = 10; // peste atât, panoul afișează un avertisment
const MAX_IMAGES = 10;

let s = { ads: [], groups: [], log: [], session: null, auto: null };
let draft = { id: null, images: [] };
let unchecked = new Set();
let run = 0; // invalidează completările rămase în urmă după Sari/Oprește

const save = (...keys) => chrome.storage.local.set(Object.fromEntries(keys.map(k => [k, s[k]])));

function parseGroup(url) {
  const m = String(url || '').trim().match(/^(?:https?:\/\/)?(?:www\.|web\.|m\.)?facebook\.com\/groups\/([\w.-]+)/i);
  return m && !['feed', 'discover', 'joins', 'create', 'notifications'].includes(m[1].toLowerCase()) ? m[1] : null;
}
const lastPost = (adId, gid) => Math.max(0, ...s.log.filter(l => l.ad === adId && l.group === gid).map(l => l.at));

/* ---------- Anunț ---------- */
function loadAd(id) {
  const ad = s.ads.find(a => a.id === id);
  draft = ad ? { id: ad.id, images: [...ad.images] } : { id: null, images: [] };
  $('adTitle').value = ad?.title || '';
  $('adText').value = ad?.text || '';
  unchecked = new Set(s.groups.filter(g => ad && Date.now() - lastPost(ad.id, g.id) < REPEAT_DAYS * DAY).map(g => g.id));
  render();
}

async function shrink(file) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1920 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.88);
}

async function saveAd() {
  const title = $('adTitle').value.trim(), text = $('adText').value.trim();
  if (!text) { $('adMsg').textContent = 'Scrie textul anunțului.'; return false; }
  const ad = { id: draft.id || crypto.randomUUID(), title: title || text.split('\n')[0].slice(0, 40), text, images: [...draft.images] };
  const i = s.ads.findIndex(a => a.id === ad.id);
  if (i < 0) s.ads.push(ad); else s.ads[i] = ad;
  await save('ads');
  draft.id = ad.id;
  $('adTitle').value = ad.title;
  $('adMsg').textContent = 'Salvat.';
  render();
  return true;
}

/* ---------- Grupuri ---------- */
async function addGroups(items) {
  let n = 0;
  for (const { id, name } of items) {
    if (!id || s.groups.some(g => g.id === id)) continue;
    s.groups.push({ id, name: name || id });
    n++;
  }
  await save('groups');
  $('gMsg').textContent = n ? `Grupuri adăugate: ${n}.` : 'Niciun grup nou (link greșit sau deja în listă).';
  render();
}

/* ---------- Sesiune ---------- */
async function openCurrent(navigate = true) {
  const mine = ++run;
  const ses = s.session;
  const url = `https://www.facebook.com/groups/${ses.queue[ses.pos]}`;
  setStatus('Deschid grupul și completez anunțul...');
  try {
    let tab = ses.tabId && await chrome.tabs.get(ses.tabId).catch(() => null);
    if (!tab) {
      tab = await chrome.tabs.create({ url });
      ses.tabId = tab.id;
      await save('session');
    } else if (navigate) {
      await chrome.tabs.update(tab.id, { url, active: true });
    }
    await new Promise(r => setTimeout(r, 800));
    for (let i = 0; i < 80; i++) {
      if ((await chrome.tabs.get(tab.id)).status === 'complete') break;
      await new Promise(r => setTimeout(r, 250));
    }
    if (mine !== run) return;
    const now = (await chrome.tabs.get(tab.id)).url;
    if (parseGroup(now) === null) return setStatus('Tabul nu este pe pagina grupului. Verifică dacă ești conectat la Facebook, apoi apasă „Completează din nou”.');
    const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: fillComposer, args: [ses.ad] });
    if (mine === run) setStatus(r.result?.msg || 'Nu am putut completa. Apasă „Completează din nou”.');
  } catch (e) {
    if (mine === run) setStatus('Eroare: ' + e.message);
  }
}
const setStatus = t => { $('sStatus').textContent = t; };

async function advance(posted) {
  const ses = s.session;
  if (posted) s.log.push({ ad: ses.ad, group: ses.queue[ses.pos], at: Date.now() });
  ses.pos++;
  if (ses.pos >= ses.queue.length) return stop();
  await save('log', 'session');
  render();
  openCurrent();
}
async function stop() {
  run++;
  const ad = s.session.ad;
  s.session = null;
  await save('log', 'session');
  loadAd(ad);
}

/* ---------- Afișare ---------- */
function render() {
  const ses = s.session;
  $('session').hidden = !ses;
  $('setup').hidden = !!ses || !!s.auto;
  renderAuto();
  if (ses) {
    const g = s.groups.find(x => x.id === ses.queue[ses.pos]);
    $('sTitle').textContent = `Grupul ${ses.pos + 1} din ${ses.queue.length}: ${g?.name || ses.queue[ses.pos]}`;
  }
  $('adSel').replaceChildren(new Option('+ Anunț nou', ''), ...s.ads.map(a => new Option(a.title, a.id)));
  $('adSel').value = draft.id || '';
  $('adDel').disabled = !draft.id;

  $('thumbs').replaceChildren(...draft.images.map((src, i) => {
    const b = document.createElement('button'), im = new Image();
    im.src = src; im.alt = `Poza ${i + 1}`;
    b.title = 'Apasă ca să scoți poza';
    b.onclick = () => { draft.images.splice(i, 1); render(); };
    b.append(im);
    return b;
  }));

  $('groups').replaceChildren(...s.groups.map(g => {
    const row = document.createElement('div'); row.className = 'g';
    const lab = document.createElement('label'), cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = !unchecked.has(g.id);
    cb.onchange = () => { cb.checked ? unchecked.delete(g.id) : unchecked.add(g.id); renderStart(); };
    const name = document.createElement('span'); name.textContent = g.name;
    const at = draft.id && lastPost(draft.id, g.id);
    if (at) {
      const sm = document.createElement('small');
      sm.textContent = 'Postat ultima dată: ' + new Date(at).toLocaleDateString('ro-RO');
      name.append(sm);
    }
    lab.append(cb, name);
    const del = document.createElement('button');
    del.textContent = '×'; del.setAttribute('aria-label', 'Scoate grupul ' + g.name);
    del.onclick = async () => { s.groups = s.groups.filter(x => x.id !== g.id); await save('groups'); render(); };
    row.append(lab, del);
    return row;
  }));
  renderStart();
}
const groupName = id => s.groups.find(g => g.id === id)?.name || id;
const hhmm = t => new Date(t).toLocaleTimeString('ro-RO', { hour: '2-digit', minute: '2-digit' });
function renderAuto() {
  const a = s.auto;
  $('autoBox').hidden = !a;
  if (!a) return;
  $('aStop').hidden = !a.active;
  $('aClose').hidden = a.active;
  $('aStatus').textContent = !a.active ? a.msg
    : a.nextAt ? `Următorul: ${groupName(a.queue[a.pos])}, la ora ${hhmm(a.nextAt)}.`
    : `Postez acum în ${groupName(a.queue[a.pos])}. Nu folosi tabul de Facebook.`;
  $('aList').replaceChildren(...a.queue.map((gid, i) => {
    const row = document.createElement('div'), name = document.createElement('span'), sm = document.createElement('small');
    row.className = 'g';
    name.textContent = groupName(gid);
    const r = a.results[i];
    sm.textContent = r ? `${hhmm(r.at)}: ${r.msg}` : a.active ? 'În așteptare' : 'Nepostat';
    name.append(sm);
    row.append(name);
    return row;
  }));
}
const selected = () => s.groups.filter(g => !unchecked.has(g.id)).map(g => g.id);
function renderStart() {
  const n = selected().length;
  const today = s.log.filter(l => new Date(l.at).toDateString() === new Date().toDateString()).length;
  $('today').textContent = `Postări azi: ${today}. Grupuri bifate: ${n}.` +
    (today + n > DAILY_ADVICE ? ` Atenție: peste ${DAILY_ADVICE} postări pe zi crește riscul ca Facebook să te restricționeze.` : '');
  $('start').disabled = $('startAuto').disabled = !n;
}

/* ---------- Butoane ---------- */
$('adSel').onchange = e => { $('adMsg').textContent = ''; loadAd(e.target.value); };
$('adSave').onclick = saveAd;
$('adDel').onclick = async () => {
  if (!confirm('Ștergi anunțul?')) return;
  s.ads = s.ads.filter(a => a.id !== draft.id);
  await save('ads');
  loadAd(null);
};
$('addImg').onclick = () => $('imgs').click();
$('imgs').onchange = async e => {
  const files = [...e.target.files];
  $('adMsg').textContent = '';
  for (const f of files) {
    if (draft.images.length >= MAX_IMAGES) { $('adMsg').textContent = `Maximum ${MAX_IMAGES} poze.`; break; }
    try { draft.images.push(await shrink(f)); }
    catch { $('adMsg').textContent = `Nu pot citi ${f.name}. Folosește JPG sau PNG.`; }
  }
  e.target.value = '';
  render();
};
$('addCur').onclick = async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const id = parseGroup(tab?.url);
  if (!id) { $('gMsg').textContent = 'Deschide mai întâi pagina unui grup de Facebook.'; return; }
  const name = (tab.title || '').replace(/^\(\d+\+?\)\s*/, '').replace(/\s*\|\s*Facebook$/, '');
  addGroups([{ id, name: name === 'Facebook' ? '' : name }]);
};
$('addLinks').onclick = async () => {
  await addGroups($('links').value.split(/\s+/).map(u => ({ id: parseGroup(u) })));
  $('links').value = '';
};
$('start').onclick = async () => {
  const queue = selected();
  if (!await saveAd()) return $('adText').focus();
  s.session = { ad: draft.id, queue, pos: 0, tabId: null };
  await save('session');
  render();
  openCurrent();
};
$('startAuto').onclick = async () => {
  const queue = selected();
  if (!await saveAd()) return $('adText').focus();
  await chrome.runtime.sendMessage({ type: 'autoStart', ad: draft.id, queue });
};
$('aStop').onclick = () => chrome.runtime.sendMessage({ type: 'autoStop' });
$('aClose').onclick = async () => {
  const ad = s.auto.ad;
  s.auto = null;
  await save('auto');
  loadAd(ad);
};
// postarea automată rulează în fundal; panoul doar urmărește starea
chrome.storage.onChanged.addListener(ch => {
  if (ch.log) s.log = ch.log.newValue || [];
  if (ch.auto) { s.auto = ch.auto.newValue || null; render(); }
});
$('sDone').onclick = () => advance(true);
$('sSkip').onclick = () => advance(false);
$('sRetry').onclick = () => openCurrent(false);
$('sStop').onclick = stop;
$('sCopy').onclick = async () => {
  await navigator.clipboard.writeText(s.ads.find(a => a.id === s.session.ad)?.text || '');
  setStatus('Text copiat. Lipește-l cu Ctrl+V.');
};

(async () => {
  Object.assign(s, await chrome.storage.local.get(['ads', 'groups', 'log', 'session', 'auto']));
  loadAd(s.session?.ad || s.auto?.ad || s.ads[0]?.id || null);
  if (s.session) setStatus('Sesiune reluată. Apasă „Completează din nou” dacă anunțul nu este completat.');
})();
