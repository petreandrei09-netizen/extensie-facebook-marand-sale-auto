// Rulează în pagina grupului și completează anunțul.
// Apasă „Postează” doar în modul automat, când primește autoId.
async function fillComposer(adId, autoId = null) {
  const { ads = [] } = await chrome.storage.local.get('ads');
  const ad = ads.find(a => a.id === adId);
  if (!ad) return { ok: false, msg: 'Anunțul nu mai există.' };

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const waitFor = async (fn, ms) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(250);
    }
  };
  const visible = e => e.getClientRects().length > 0;
  const OPENER = /^(scrie ceva|write something|creează o postare|create a public post|create a post)/i;
  const COMMENT = /coment|comment|răspun|reply/i;

  const findBox = () => [...document.querySelectorAll('[role="dialog"] [role="textbox"][contenteditable="true"]')]
    .find(e => visible(e) && !COMMENT.test((e.getAttribute('aria-label') || '') + (e.getAttribute('aria-placeholder') || '')));
  const findOpener = () => [...document.querySelectorAll('[role="button"]')]
    .find(e => visible(e) && !e.closest('[role="dialog"]') && OPENER.test(e.textContent.trim()));

  let box = findBox();
  if (!box) {
    const opener = await waitFor(findOpener, 15000);
    if (!opener) return { ok: false, msg: 'Nu am găsit caseta „Scrie ceva...”. Deschide tu fereastra de postare, apoi apasă „Completează din nou”. Verifică și că ești membru în grup.' };
    opener.click();
    box = await waitFor(findBox, 10000);
    if (!box) return { ok: false, msg: 'Fereastra de postare nu s-a deschis. Deschide-o tu, apoi apasă „Completează din nou”.' };
    await sleep(700);
    box = findBox() || box;
  }
  if (box.textContent.trim()) return { ok: false, msg: 'Caseta are deja text. Golește-o dacă vrei să o completez din nou.' };

  const paste = dt => box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  const squash = s => s.replace(/\s+/g, '');
  const wanted = squash(ad.text);

  box.focus();
  await sleep(200);
  if (wanted) {
    const dt = new DataTransfer();
    dt.setData('text/plain', ad.text);
    paste(dt);
    if (!await waitFor(() => box.textContent.trim(), 2000)) document.execCommand('insertText', false, ad.text);
    if (!await waitFor(() => squash(box.textContent) === wanted, 3000))
      return { ok: false, msg: 'Textul nu s-a completat corect. Folosește „Copiază textul” și lipește-l cu Ctrl+V.' };
  }

  if (ad.images.length) {
    const dialog = box.closest('[role="dialog"]');
    const previews = () => dialog.querySelectorAll('img[src^="blob:"], img[src^="data:image/jpeg"]').length;
    const before = previews();
    const dt = new DataTransfer();
    for (const [i, url] of ad.images.entries()) {
      const bytes = Uint8Array.from(atob(url.split(',')[1]), c => c.charCodeAt(0));
      dt.items.add(new File([bytes], `poza-${i + 1}.jpg`, { type: 'image/jpeg' }));
    }
    paste(dt);
    if (!await waitFor(() => previews() > before, 10000))
      return autoId ? { ok: false, msg: 'Nu am postat: pozele nu s-au încărcat.' } : { ok: true, msg: 'Text completat. Nu pot confirma pozele: verifică dacă apar, altfel adaugă-le manual.' };
  }
  if (autoId) {
    const POST = /^(postează|publică|post)$/i;
    const BLOCK = /blocat temporar|temporarily blocked|restricționat|restricted|nu poți folosi această funcți|can.t use this feature|limităm|we limit how often/i;
    const dialog = box.closest('[role="dialog"]');
    const button = () => [...dialog.querySelectorAll('[role="button"], button')].find(e => visible(e)
      && e.getAttribute('aria-disabled') !== 'true' && !e.disabled
      && POST.test((e.getAttribute('aria-label') || e.textContent).trim()));
    // butonul rămâne inactiv cât timp se încarcă pozele
    if (!await waitFor(button, 45000)) return { ok: false, msg: 'Nu am postat: butonul „Postează” nu a fost găsit sau este inactiv.' };
    await sleep(1500);
    const { auto } = await chrome.storage.local.get('auto');
    if (!auto?.active || auto.id !== autoId) return { ok: false, msg: 'Nu am postat: ai oprit postarea automată.' };
    const target = button();
    if (!target) return { ok: false, msg: 'Nu am postat: butonul „Postează” a devenit inactiv.' };
    target.click();
    const closed = await waitFor(() => !box.isConnected || !visible(box), 60000);
    await sleep(2000);
    if ([...document.querySelectorAll('[role="dialog"], [role="alert"], [role="alertdialog"]')].some(e => visible(e) && !e.contains(box) && BLOCK.test(e.textContent)))
      return { ok: false, stop: true, msg: 'Facebook afișează un avertisment de restricționare. Citește-l înainte să continui.' };
    if (!closed) return { ok: false, stop: true, msg: 'Am apăsat „Postează”, dar Facebook nu a confirmat. Verifică grupul.' };
    return { ok: true, posted: true, msg: 'Trimis.' };
  }
  return { ok: true, msg: 'Anunț completat. Verifică-l și apasă „Postează” pe Facebook.' };
}
