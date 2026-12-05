/* Zestaw testów Rater uruchamiany w przeglądarce, na stronie aplikacji.
   Działa w każdym silniku (Chrome, Safari/WebKit). Sieć (Open Food Facts)
   jest podmieniana atrapą, więc wyniki nie zależą od internetu.
   Użycie: wstrzyknij ten plik na stronę aplikacji i wywołaj `await RaterTests.run()`. */
(function () {
  'use strict';
  const results = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const q = (s) => document.querySelector(s);
  const qa = (s) => [...document.querySelectorAll(s)];

  async function waitFor(cond, ms = 4000, what = 'warunek') {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      try { if (await cond()) return true; } catch (_) {}
      await sleep(25);
    }
    throw new Error(`Przekroczono czas oczekiwania: ${what}`);
  }
  function assert(cond, msg) { if (!cond) throw new Error(msg); }
  function eq(a, b, msg) { if (a !== b) throw new Error(`${msg}: oczekiwano ${JSON.stringify(b)}, jest ${JSON.stringify(a)}`); }

  /* ---------- atrapa sieci ---------- */
  const realFetch = window.fetch.bind(window);
  let offDb = {}; // kod → {source, product}
  let netMode = 'ok'; // ok | offline
  let fetchLog = [];
  let pngBlob = null;
  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : input.url;
    if (!/^https?:\/\/(world\.open|images\.open)/.test(url)) return realFetch(input, init);
    fetchLog.push(url);
    if (netMode === 'offline') throw new TypeError('Load failed');
    if (/images\.open/.test(url)) return new Response(pngBlob, { status: 200, headers: { 'Content-Type': 'image/png' } });
    const m = url.match(/world\.(open\w+)\.org\/api\/v2\/product\/(\d+)\.json/);
    const entry = m && offDb[m[2]];
    if (entry && entry.source === m[1]) {
      return new Response(JSON.stringify({ status: 1, product: entry.product }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ status: 0 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  /* Safari pozwala na max 100 zmian historii (pushState/replaceState) na 10 s.
     Liczymy je i w razie potrzeby czekamy między testami. */
  const histCalls = [];
  for (const fn of ['pushState', 'replaceState']) {
    const orig = history[fn].bind(history);
    history[fn] = function (...args) { histCalls.push(Date.now()); return orig(...args); };
  }
  async function historyBudget(needed = 40) {
    for (;;) {
      const now = Date.now();
      while (histCalls.length && now - histCalls[0] > 10500) histCalls.shift();
      if (histCalls.length + needed < 95) return;
      await sleep(250);
    }
  }

  /* ---------- pomocnicze ---------- */
  async function makePng(color = '#c33', w = 64, h = 64) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const x = c.getContext('2d');
    x.fillStyle = color; x.fillRect(0, 0, w, h);
    return new Promise((r) => c.toBlob(r, 'image/png'));
  }
  async function reset() {
    await new Promise((res, rej) => {
      const t = DB.db.transaction('items', 'readwrite');
      t.objectStore('items').clear();
      t.oncomplete = res; t.onerror = () => rej(t.error);
    });
    try { localStorage.clear(); } catch (_) {}
    offDb = {}; netMode = 'ok'; fetchLog = [];
    window.confirm = () => true;
    q('#search').value = '';
    q('#sort').value = 'newest';
    filter = null;
    await loadItems();
    await historyBudget();
    if (currentView !== 'list') show('list', false);
    if (history.state !== null) history.replaceState(null, '');
    renderList();
    q('#toast').classList.add('hidden');
  }
  function setVal(sel, v) {
    const el = q(sel);
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function click(sel) {
    const el = typeof sel === 'string' ? q(sel) : sel;
    assert(el, `Brak elementu ${sel}`);
    el.click();
  }
  function toastText() { return q('#toast').classList.contains('hidden') ? '' : q('#toast').textContent; }
  async function setPhoto(blob) {
    const input = q('#photo-input');
    const file = new File([blob], 'zdjecie.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => newPhoto, 4000, 'przetworzenie zdjęcia');
  }
  async function save() {
    click('#btn-save');
    await waitFor(() => currentView === 'list', 6000, 'powrót do listy po zapisie');
    await sleep(50);
  }
  async function addProduct({ name, brand = '', barcode = '', score = 5, buy = 'maybe', comment = '', photo = null }) {
    click('#btn-add');
    await waitFor(() => currentView === 'edit', 2000, 'ekran oceny');
    setVal('#f-name', name); setVal('#f-brand', brand); setVal('#f-barcode', barcode);
    setVal('#f-score', String(score));
    click(`#f-buy button[data-v=${buy}]`);
    setVal('#f-comment', comment);
    if (photo) await setPhoto(photo);
    await save();
  }
  const listNames = () => qa('#list .item .item-name').map((e) => e.textContent);
  const visible = (sel) => { const e = q(sel); return e && !e.classList.contains('hidden') && e.offsetParent !== null; };

  /* ---------- rejestr testów ---------- */
  const tests = [];
  const T = (group, name, fn) => tests.push({ group, name, fn });

  /* === 1. Funkcje pomocnicze === */
  T('Funkcje', 'norm() usuwa polskie znaki i wielkie litery', () => {
    eq(norm('Żubrówka ŁAGODNA źdźbło Ćma'), 'zubrowka lagodna zdzblo cma', 'norm');
  });
  T('Funkcje', 'cyfra kontrolna EAN-13 / EAN-8 / UPC-A', () => {
    assert(checksumOk('3017620422003'), 'EAN-13 poprawny');
    assert(checksumOk('5901234123457'), 'EAN-13 poprawny 2');
    assert(checksumOk('96385074'), 'EAN-8 poprawny');
    assert(checksumOk('036000291452'), 'UPC-A poprawny');
    assert(!checksumOk('3017620422004'), 'EAN-13 błędny odrzucony');
    assert(!checksumOk('96385075'), 'EAN-8 błędny odrzucony');
  });
  T('Funkcje', 'isBarcode() akceptuje 6–14 cyfr', () => {
    assert(isBarcode('123456') && isBarcode('12345678901234'), 'poprawne długości');
    assert(!isBarcode('12345') && !isBarcode('123456789012345') && !isBarcode('12a456') && !isBarcode(''), 'błędne odrzucone');
  });
  T('Funkcje', 'shortCategory() wybiera czytelną, najdokładniejszą kategorię', () => {
    eq(shortCategory('en:snacks, Przekąski, Chipsy ziemniaczane'), 'Chipsy ziemniaczane', 'kategoria');
    eq(shortCategory('en:snacks, en:chips'), 'en:chips', 'same kody');
    eq(shortCategory(null), null, 'brak');
  });
  T('Funkcje', 'plural() — polska odmiana „produkt”', () => {
    const r = [1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 102, 112].map((n) => plural(n)).join(',');
    eq(r, 'produkt,produkty,produkty,produktów,produktów,produktów,produktów,produktów,produkty,produktów,produkty,produktów', 'odmiana');
  });
  T('Funkcje', 'newId() tworzy unikalne UUID', () => {
    const ids = new Set(Array.from({ length: 500 }, newId));
    eq(ids.size, 500, 'unikalność');
    assert([...ids].every((i) => /^[0-9a-f-]{36}$/.test(i)), 'format UUID');
  });
  T('Funkcje', 'fetchWithTimeout() przerywa zbyt długie zapytanie', async () => {
    const saved = window.fetch;
    window.fetch = (u, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new DOMException('abort', 'AbortError'))));
    try {
      const t0 = Date.now();
      let err = null;
      try { await fetchWithTimeout('https://world.openfoodfacts.org/x', 200); } catch (e) { err = e; }
      assert(err && err.name === 'AbortError', 'powinien być AbortError');
      assert(Date.now() - t0 < 1500, 'przerwane w czasie');
    } finally { window.fetch = saved; }
  });

  /* === 2. Wyszukiwanie produktu w bazach === */
  T('Bazy produktów', 'znaleziony w Open Food Facts (nazwa PL ma pierwszeństwo)', async () => {
    offDb['3017620422003'] = { source: 'openfoodfacts', product: { product_name: 'Nutella', product_name_pl: 'Nutella krem', brands: 'Ferrero', categories: 'en:spreads, Kremy', image_front_url: 'https://images.openfoodfacts.org/a.png' } };
    const r = await lookupProduct('3017620422003');
    eq(r.status, 'found', 'status');
    eq(r.product.name, 'Nutella krem', 'nazwa');
    eq(r.product.brand, 'Ferrero', 'marka');
    eq(r.product.category, 'Kremy', 'kategoria');
    eq(r.product.source, 'openfoodfacts', 'źródło');
  });
  T('Bazy produktów', 'kosmetyk: brak w OFF → znaleziony w Open Beauty Facts', async () => {
    offDb['4005808123456'] = { source: 'openbeautyfacts', product: { product_name: 'Krem Nivea', brands: 'Nivea' } };
    const r = await lookupProduct('4005808123456');
    eq(r.status, 'found', 'status');
    eq(r.product.source, 'openbeautyfacts', 'źródło');
    eq(fetchLog.filter((u) => /api/.test(u)).length, 2, 'zapytano 2 bazy');
  });
  T('Bazy produktów', 'inny produkt → Open Products Facts', async () => {
    offDb['5900000000001'] = { source: 'openproductsfacts', product: { product_name: 'Żarówka LED' } };
    const r = await lookupProduct('5900000000001');
    eq(r.product.source, 'openproductsfacts', 'źródło');
  });
  T('Bazy produktów', 'brak we wszystkich bazach → notFound', async () => {
    const r = await lookupProduct('5901234123457');
    eq(r.status, 'notFound', 'status');
  });
  T('Bazy produktów', 'brak internetu → offline', async () => {
    netMode = 'offline';
    const r = await lookupProduct('5901234123457');
    eq(r.status, 'offline', 'status');
  });
  T('Bazy produktów', 'błąd serwera (HTTP 500) nie wywraca aplikacji', async () => {
    const saved = window.fetch;
    window.fetch = async () => new Response('err', { status: 500 });
    try { eq((await lookupProduct('5901234123457')).status, 'notFound', 'status'); } finally { window.fetch = saved; }
  });
  T('Bazy produktów', 'uszkodzona odpowiedź JSON nie wywraca aplikacji', async () => {
    const saved = window.fetch;
    window.fetch = async () => new Response('<html>nie json', { status: 200 });
    try { eq((await lookupProduct('5901234123457')).status, 'notFound', 'status'); } finally { window.fetch = saved; }
  });

  /* === 3. Dodawanie produktów === */
  T('Dodawanie', 'skan nowego kodu → dane z bazy → zapis ze zdjęciem z internetu', async () => {
    offDb['3017620422003'] = { source: 'openfoodfacts', product: { product_name: 'Nutella', brands: 'Ferrero', image_front_url: 'https://images.openfoodfacts.org/a.png' } };
    await handleCode('3017620422003');
    await waitFor(() => currentView === 'edit', 4000, 'ekran oceny');
    eq(q('#f-name').value, 'Nutella', 'nazwa');
    eq(q('#f-barcode').value, '3017620422003', 'kod');
    assert(q('#edit-notice').classList.contains('hidden'), 'brak komunikatu');
    assert(visible('#f-source'), 'widać źródło danych (ODbL)');
    setVal('#f-score', '9'); click('#f-buy button[data-v=yes]');
    await save();
    eq(items.length, 1, 'liczba produktów');
    assert(items[0].imageBuf instanceof ArrayBuffer && items[0].imageBuf.byteLength > 0, 'zdjęcie zapisane w telefonie');
    eq(items[0].score, 9, 'ocena');
    eq(items[0].buyAgain, 'yes', 'kupię znowu');
    assert(/Zapisano/.test(toastText()), 'komunikat zapisu');
  });
  T('Dodawanie', 'ponowny skan → „Już oceniałeś” i zapamiętana ocena', async () => {
    await addProduct({ name: 'Mleko', barcode: '5901234123457', score: 8, buy: 'yes', comment: 'dobre' });
    await handleCode('5901234123457');
    await waitFor(() => currentView === 'edit');
    assert(/Już oceniałeś/.test(q('#edit-notice').textContent), 'komunikat');
    eq(q('#f-score').value, '8', 'ocena');
    eq(q('#f-comment').value, 'dobre', 'notatka');
    assert(visible('#btn-delete'), 'przycisk Usuń widoczny');
    eq(fetchLog.length, 0, 'bez zapytań do internetu');
  });
  T('Dodawanie', 'kod spoza baz → komunikat i ręczne uzupełnienie', async () => {
    await handleCode('5901234123457');
    await waitFor(() => currentView === 'edit');
    assert(/Nie znaleziono/.test(q('#edit-notice').textContent), 'komunikat');
    eq(q('#f-barcode').value, '5901234123457', 'kod uzupełniony');
    setVal('#f-name', 'Chleb lokalny');
    await save();
    eq(items[0].source, 'manual', 'źródło: ręczne');
  });
  T('Dodawanie', 'brak internetu przy skanie → komunikat i zapis ręczny działa', async () => {
    netMode = 'offline';
    await handleCode('5901234123457');
    await waitFor(() => currentView === 'edit');
    assert(/Brak internetu/.test(q('#edit-notice').textContent), 'komunikat');
    setVal('#f-name', 'Offline produkt');
    await save();
    eq(items.length, 1, 'zapisano');
  });
  T('Dodawanie', 'produkt znaleziony, ale bez nazwy → prośba o uzupełnienie', async () => {
    offDb['3017620422003'] = { source: 'openfoodfacts', product: { brands: 'X' } };
    await handleCode('3017620422003');
    await waitFor(() => currentView === 'edit');
    assert(/bez nazwy/.test(q('#edit-notice').textContent), 'komunikat');
  });
  T('Dodawanie', 'niepoprawny kod („abc”) → komunikat, brak przejścia', async () => {
    await handleCode('abc');
    eq(currentView, 'list', 'zostaje na liście');
    assert(/nie wygląda na kod/.test(toastText()), 'komunikat');
  });
  T('Dodawanie', 'ręcznie, bez kodu kreskowego', async () => {
    await addProduct({ name: 'Ciasto od babci', score: 10, buy: 'yes' });
    eq(items.length, 1, 'zapisano');
    eq(items[0].barcode, null, 'brak kodu');
  });
  T('Dodawanie', 'ze zdjęciem z aparatu/galerii', async () => {
    await addProduct({ name: 'Ze zdjęciem', photo: await makePng('#36c', 1600, 1200) });
    const it = items[0];
    assert(it.imageBuf instanceof ArrayBuffer && it.imageBuf.byteLength > 0, 'zdjęcie zapisane');
    eq(it.imageType, 'image/jpeg', 'zdjęcie skompresowane do JPEG');
    const img = q('#list .item img.thumb');
    assert(img && img.src.startsWith('blob:'), 'miniatura na liście');
    await waitFor(() => img.complete && img.naturalWidth > 0, 3000, 'miniatura się wczytała');
    assert(img.naturalWidth <= 1000 && img.naturalHeight <= 1000, `zdjęcie zmniejszone (${img.naturalWidth}x${img.naturalHeight})`);
  });
  T('Dodawanie', 'zapis awaryjny bez zdjęcia, gdy baza odrzuci zdjęcie', async () => {
    const realPut = DB.put;
    let calls = 0;
    DB.put = (item) => { calls++; if (item.imageBuf) return Promise.reject(null); return realPut(item); };
    try {
      await addProduct({ name: 'Awaryjny', photo: await makePng() });
    } finally { DB.put = realPut; }
    eq(items.length, 1, 'ocena zapisana');
    assert(!items[0].imageBuf, 'bez zdjęcia');
    assert(/bez zdjęcia/.test(toastText()), 'komunikat o braku zdjęcia');
    eq(calls, 2, 'dwie próby');
  });
  T('Dodawanie', 'błąd bazy bez zdjęcia → czytelny komunikat, przycisk znów aktywny', async () => {
    const realPut = DB.put;
    DB.put = () => Promise.reject(null);
    try {
      click('#btn-add'); await waitFor(() => currentView === 'edit');
      setVal('#f-name', 'X');
      click('#btn-save');
      await waitFor(() => /Nie udało się zapisać/.test(toastText()), 3000, 'komunikat błędu');
      eq(currentView, 'edit', 'zostaje na ekranie oceny');
      eq(q('#btn-save').disabled, false, 'przycisk aktywny');
    } finally { DB.put = realPut; }
  });

  /* === 4. Walidacja === */
  T('Walidacja', 'pusta nazwa → komunikat, nic nie zapisano', async () => {
    click('#btn-add'); await waitFor(() => currentView === 'edit');
    setVal('#f-name', '   ');
    click('#btn-save'); await sleep(200);
    eq(currentView, 'edit', 'zostaje');
    assert(/Podaj nazwę/.test(toastText()), 'komunikat');
    eq((await DB.all()).length, 0, 'brak zapisu');
  });
  T('Walidacja', 'zły kod kreskowy („12ab”) → komunikat', async () => {
    click('#btn-add'); await waitFor(() => currentView === 'edit');
    setVal('#f-name', 'A'); setVal('#f-barcode', '12ab');
    click('#btn-save'); await sleep(200);
    assert(/od 6 do 14 cyfr/.test(toastText()), 'komunikat');
    eq((await DB.all()).length, 0, 'brak zapisu');
  });
  T('Walidacja', 'kod już użyty przez inny produkt → komunikat', async () => {
    await addProduct({ name: 'Pierwszy', barcode: '5901234123457' });
    click('#btn-add'); await waitFor(() => currentView === 'edit');
    setVal('#f-name', 'Drugi'); setVal('#f-barcode', '5901234123457');
    click('#btn-save'); await sleep(300);
    assert(/już na liście/.test(toastText()), 'komunikat');
    eq((await DB.all()).length, 1, 'tylko jeden');
  });
  T('Walidacja', 'spacje w kodzie są usuwane', async () => {
    await addProduct({ name: 'Spacje', barcode: '590 1234 123457' });
    eq(items[0].barcode, '5901234123457', 'kod bez spacji');
  });
  T('Walidacja', 'ocena zawsze w zakresie 1–10', async () => {
    click('#btn-add'); await waitFor(() => currentView === 'edit');
    setScore(99); eq(q('#score-badge').textContent, '10', 'max');
    setScore(-3); eq(q('#score-badge').textContent, '1', 'min');
    setScore('abc'); eq(q('#score-badge').textContent, '5', 'domyślna');
  });

  /* === 5. Edycja i usuwanie === */
  T('Edycja', 'zmiana oceny, notatki i „kupię znowu”', async () => {
    await addProduct({ name: 'Jogurt', score: 4, buy: 'maybe' });
    const before = { ...items[0] };
    await sleep(20);
    click('#list .item'); await waitFor(() => currentView === 'edit');
    eq(q('#edit-title').textContent, 'Twoja ocena', 'tytuł edycji');
    setVal('#f-score', '7'); click('#f-buy button[data-v=no]'); setVal('#f-comment', 'za słodki');
    await save();
    const it = items[0];
    eq(it.score, 7, 'ocena'); eq(it.buyAgain, 'no', 'kupię'); eq(it.comment, 'za słodki', 'notatka');
    eq(it.createdAt, before.createdAt, 'data pierwszej oceny bez zmian');
    assert(it.updatedAt > before.updatedAt, 'data zmiany zaktualizowana');
    eq(it.id, before.id, 'ten sam produkt');
    assert(/Zaktualizowano/.test(toastText()), 'komunikat');
  });
  T('Edycja', 'wymiana zdjęcia', async () => {
    await addProduct({ name: 'Foto', photo: await makePng('#f00') });
    const oldLen = items[0].imageBuf.byteLength;
    click('#list .item'); await waitFor(() => currentView === 'edit');
    await setPhoto(await makePng('#0a0', 300, 500));
    await save();
    assert(items[0].imageBuf && items[0].imageBuf.byteLength !== oldLen, 'nowe zdjęcie');
  });
  T('Edycja', 'wyjście bez zapisu nic nie zmienia', async () => {
    await addProduct({ name: 'Bez zmian', score: 6 });
    click('#list .item'); await waitFor(() => currentView === 'edit');
    setVal('#f-score', '1'); setVal('#f-name', 'ZMIENIONE');
    click('#view-edit [data-back]');
    await waitFor(() => currentView === 'list');
    eq((await DB.all())[0].score, 6, 'ocena bez zmian');
    eq((await DB.all())[0].name, 'Bez zmian', 'nazwa bez zmian');
  });
  T('Edycja', 'usuwanie z potwierdzeniem', async () => {
    await addProduct({ name: 'Do usunięcia' });
    click('#list .item'); await waitFor(() => currentView === 'edit');
    window.confirm = () => true;
    click('#btn-delete');
    await waitFor(() => currentView === 'list');
    await waitFor(async () => (await DB.all()).length === 0, 2000, 'usunięcie z bazy');
    assert(visible('#empty'), 'pusty stan');
  });
  T('Edycja', 'anulowanie usuwania zostawia produkt', async () => {
    await addProduct({ name: 'Zostaje' });
    click('#list .item'); await waitFor(() => currentView === 'edit');
    window.confirm = () => false;
    click('#btn-delete'); await sleep(200);
    eq(currentView, 'edit', 'zostaje na ekranie');
    eq((await DB.all()).length, 1, 'produkt istnieje');
  });

  /* === 6. Lista: wyszukiwanie, filtry, sortowanie === */
  async function seed() {
    const base = Date.now();
    const mk = (i, o) => ({ id: newId(), barcode: null, brand: null, category: null, imageUrl: null, imageBuf: null, imageType: null, source: 'manual', comment: '',
      createdAt: new Date(base - i * 60000).toISOString(), updatedAt: new Date(base - i * 60000).toISOString(), ...o });
    for (const it of [
      mk(1, { name: 'Żubrówka Biała', brand: 'Polmos', score: 3, buyAgain: 'no', barcode: '5900343000001' }),
      mk(2, { name: 'Łosoś wędzony', brand: 'Suempol', score: 9, buyAgain: 'yes', comment: 'świetny na śniadanie' }),
      mk(3, { name: 'Ananas w puszce', brand: 'Helcom', score: 6, buyAgain: 'maybe' }),
      mk(4, { name: 'Chipsy solone', brand: "Lay's", score: 5, buyAgain: 'maybe' }),
      mk(5, { name: 'Ćwikła z chrzanem', brand: 'Krakus', score: 8, buyAgain: 'yes' }),
    ]) await DB.put(it);
    await loadItems(); renderList();
  }
  T('Lista', 'wyszukiwanie bez polskich znaków', async () => {
    await seed();
    setVal('#search', 'zubrowka'); eq(listNames().join(), 'Żubrówka Biała', 'zubrowka');
    setVal('#search', 'LOSOS'); eq(listNames().join(), 'Łosoś wędzony', 'losos');
    setVal('#search', 'cwikla'); eq(listNames().join(), 'Ćwikła z chrzanem', 'cwikla');
  });
  T('Lista', 'wyszukiwanie po marce, notatce i kodzie; kilka słów naraz', async () => {
    await seed();
    setVal('#search', 'krakus'); eq(listNames().length, 1, 'marka');
    setVal('#search', 'sniadanie'); eq(listNames().join(), 'Łosoś wędzony', 'notatka');
    setVal('#search', '5900343'); eq(listNames().join(), 'Żubrówka Biała', 'kod');
    setVal('#search', 'chipsy solone'); eq(listNames().length, 1, 'dwa słowa (oba muszą pasować)');
    setVal('#search', 'chipsy krakus'); eq(listNames().length, 0, 'dwa słowa — brak');
    assert(visible('#no-results'), 'komunikat „Nic nie pasuje”');
  });
  T('Lista', 'filtry „Kupię / Może / Nie kupię” i liczniki', async () => {
    await seed();
    const chip = (t) => qa('.chip').find((c) => c.textContent === t);
    click(chip('Kupię')); eq(listNames().length, 2, 'kupię');
    click(chip('Może')); eq(listNames().length, 2, 'może');
    click(chip('Nie kupię')); eq(listNames().length, 1, 'nie kupię');
    click(chip('Nie kupię')); eq(listNames().length, 5, 'ponowne kliknięcie zdejmuje filtr');
    click(chip('Wszystkie')); eq(listNames().length, 5, 'wszystkie');
    eq(chip('Kupię').getAttribute('aria-label'), 'Kupię (2)', 'licznik dla czytnika ekranu');
  });
  T('Lista', 'sortowanie: najnowsze, najlepsze, najgorsze, nazwa (polski alfabet)', async () => {
    await seed();
    const sortBy = (v) => { q('#sort').value = v; q('#sort').dispatchEvent(new Event('change')); return listNames(); };
    eq(sortBy('newest')[0], 'Żubrówka Biała', 'najnowsze');
    eq(sortBy('best')[0], 'Łosoś wędzony', 'najlepsze');
    eq(sortBy('worst')[0], 'Żubrówka Biała', 'najgorsze');
    const byName = sortBy('name');
    eq(byName[0], 'Ananas w puszce', 'A pierwsze');
    eq(byName[byName.length - 1], 'Żubrówka Biała', 'Ż ostatnie');
    let saved = null; try { saved = localStorage.getItem('rater.sort'); } catch (_) {}
    eq(saved, 'name', 'sortowanie zapamiętane');
  });
  T('Lista', 'licznik produktów z odmianą', async () => {
    await seed();
    eq(q('#list-count').textContent, '5 produktów', '5');
    setVal('#search', 'krakus'); eq(q('#list-count').textContent, '1 produkt', '1');
  });
  T('Lista', 'kolory ocen: dobra/średnia/zła', async () => {
    await seed();
    const badges = qa('#list .badge');
    const cls = (n) => badges.find((b) => b.textContent === String(n)).className;
    assert(/s-good/.test(cls(9)) && /s-mid/.test(cls(5)) && /s-bad/.test(cls(3)), 'klasy kolorów');
  });
  T('Lista', 'pusty stan przy braku ocen', async () => {
    assert(visible('#empty'), 'widać zaproszenie do skanowania');
    assert(!visible('#list'), 'lista ukryta');
  });

  /* === 7. Bezpieczeństwo === */
  T('Bezpieczeństwo', 'nazwa z kodem HTML nie wykonuje się (XSS)', async () => {
    window.__xss = 0;
    const evil = '<img src=x onerror="window.__xss=1">';
    await addProduct({ name: evil, brand: '<b>B</b>', comment: '<script>window.__xss=2</script>' });
    await sleep(300);
    eq(window.__xss, 0, 'kod się nie wykonał');
    eq(q('#list .item-name').textContent, evil, 'pokazany jako tekst');
  });
  T('Bezpieczeństwo', 'złośliwe dane z bazy produktów też tylko jako tekst', async () => {
    window.__xss = 0;
    offDb['3017620422003'] = { source: 'openfoodfacts', product: { product_name: '<img src=x onerror="window.__xss=3">', brands: '<svg onload="window.__xss=4">' } };
    await handleCode('3017620422003'); await waitFor(() => currentView === 'edit');
    await save(); await sleep(300);
    eq(window.__xss, 0, 'kod się nie wykonał');
  });
  T('Bezpieczeństwo', 'zewnętrzne zapytania tylko do baz Open*Facts', async () => {
    offDb['3017620422003'] = { source: 'openfoodfacts', product: { product_name: 'N', image_front_url: 'https://images.openfoodfacts.org/a.png' } };
    await handleCode('3017620422003'); await waitFor(() => currentView === 'edit'); await save();
    assert(fetchLog.every((u) => /^https:\/\/(world\.open(food|beauty|products)facts\.org|images\.openfoodfacts\.org)\//.test(u)), 'tylko zaufane adresy');
  });

  /* === 8. Kopia zapasowa === */
  async function captureExport() {
    const savedCanShare = navigator.canShare;
    const savedClick = HTMLAnchorElement.prototype.click;
    let captured = null;
    try {
      Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true });
      HTMLAnchorElement.prototype.click = function () { captured = { href: this.href, name: this.download }; };
      await exportBackup();
    } finally {
      HTMLAnchorElement.prototype.click = savedClick;
      Object.defineProperty(navigator, 'canShare', { value: savedCanShare, configurable: true });
    }
    assert(captured, 'plik kopii utworzony');
    const text = await (await realFetch(captured.href)).text();
    return { name: captured.name, text, data: JSON.parse(text) };
  }
  T('Kopia', 'eksport: poprawny plik JSON ze zdjęciami', async () => {
    await addProduct({ name: 'A', photo: await makePng() });
    await addProduct({ name: 'B', barcode: '5901234123457', score: 9, buy: 'yes', comment: 'ok' });
    const { name, data } = await captureExport();
    assert(/^rater-kopia-\d{4}-\d{2}-\d{2}\.json$/.test(name), `nazwa pliku ${name}`);
    eq(data.format, 'rater-web-backup', 'format'); eq(data.items.length, 2, 'liczba');
    const a = data.items.find((i) => i.name === 'A');
    assert(a.imageData && a.imageData.startsWith('data:image/'), 'zdjęcie w kopii');
    assert(!('imageBuf' in a), 'bez surowych bajtów w JSON');
    let last = null; try { last = localStorage.getItem('rater.lastBackup'); } catch (_) {}
    assert(last, 'data ostatniej kopii zapisana');
  });
  T('Kopia', 'import do pustej aplikacji przywraca wszystko (ze zdjęciami)', async () => {
    await addProduct({ name: 'A', photo: await makePng() });
    await addProduct({ name: 'B', score: 2, buy: 'no' });
    const { text } = await captureExport();
    await reset();
    await importBackup(new File([text], 'k.json', { type: 'application/json' }));
    eq(items.length, 2, 'przywrócono');
    assert(items.find((i) => i.name === 'A').imageBuf.byteLength > 0, 'zdjęcie przywrócone');
    eq(items.find((i) => i.name === 'B').score, 2, 'ocena przywrócona');
    assert(/Wczytano produkty: 2/.test(toastText()), 'komunikat');
  });
  T('Kopia', 'scalanie: nowsza ocena wygrywa, starsza jest pomijana', async () => {
    await addProduct({ name: 'Ser', barcode: '5901234123457', score: 5 });
    const { data } = await captureExport();
    // w kopii: starsza wersja → ma zostać obecna
    const older = JSON.parse(JSON.stringify(data));
    older.items[0].score = 1; older.items[0].updatedAt = '2000-01-01T00:00:00.000Z';
    await importBackup(new File([JSON.stringify(older)], 'k.json'));
    eq(items[0].score, 5, 'starsza pominięta');
    // nowsza wersja → ma zastąpić
    const newer = JSON.parse(JSON.stringify(data));
    newer.items[0].score = 10; newer.items[0].updatedAt = '2999-01-01T00:00:00.000Z';
    await importBackup(new File([JSON.stringify(newer)], 'k.json'));
    eq(items[0].score, 10, 'nowsza wygrała'); eq(items.length, 1, 'bez duplikatów');
  });
  T('Kopia', 'ten sam kod dodany na dwóch telefonach → łączy w jeden produkt', async () => {
    await addProduct({ name: 'Kefir', barcode: '5901234123457', score: 4 });
    const foreign = { format: 'rater-web-backup', version: 1, items: [{ id: newId(), name: 'Kefir (inny tel.)', barcode: '5901234123457', score: 9, buyAgain: 'yes', comment: '', createdAt: '2999-01-01T00:00:00.000Z', updatedAt: '2999-01-01T00:00:00.000Z' }] };
    const keepId = items[0].id;
    await importBackup(new File([JSON.stringify(foreign)], 'k.json'));
    eq(items.length, 1, 'jeden produkt'); eq(items[0].id, keepId, 'zachowane id'); eq(items[0].score, 9, 'nowsza ocena');
  });
  T('Kopia', 'zły plik → komunikat, dane nietknięte', async () => {
    await addProduct({ name: 'Bezpieczny' });
    await importBackup(new File(['to nie json'], 'x.json'));
    assert(/nie jest plik kopii/.test(toastText()), 'komunikat 1');
    await importBackup(new File([JSON.stringify({ format: 'inny', items: [] })], 'x.json'));
    assert(/nie jest plik kopii/.test(toastText()), 'komunikat 2');
    eq(items.length, 1, 'dane nietknięte');
  });
  T('Kopia', 'import pomija uszkodzone wpisy i poprawia złe wartości', async () => {
    const bad = { format: 'rater-web-backup', version: 1, items: [null, { id: 5 }, { id: newId(), name: '' },
      { id: newId(), name: 'OK', score: 99, buyAgain: 'może?', updatedAt: '2020-01-01T00:00:00Z' }] };
    await importBackup(new File([JSON.stringify(bad)], 'k.json'));
    eq(items.length, 1, 'tylko poprawny'); eq(items[0].score, 10, 'ocena przycięta'); eq(items[0].buyAgain, 'maybe', 'domyślne „może”');
  });
  T('Kopia', 'przypomnienie o kopii: ≥5 ocen i brak kopii', async () => {
    await seed();
    assert(visible('#backup-reminder'), 'przypomnienie widoczne');
    await captureExport(); renderList();
    assert(!visible('#backup-reminder'), 'po kopii znika');
  });

  /* === 9. Trwałość i odporność === */
  T('Trwałość', 'dane zostają po ponownym otwarciu bazy (jak po restarcie)', async () => {
    await addProduct({ name: 'Trwały', photo: await makePng() });
    DB.db.close();
    await DB.open();
    const all = await DB.all();
    eq(all.length, 1, 'produkt jest'); assert(all[0].imageBuf.byteLength > 0, 'zdjęcie jest');
  });
  T('Trwałość', 'stary format zdjęcia (Blob) nadal się wyświetla i eksportuje', async () => {
    const b = await makePng();
    assert(imageBlob({ image: b }) === b, 'odczyt starego formatu');
    const conv = await withImage({ id: 'x', image: b }, b);
    assert(!('image' in conv) && conv.imageBuf.byteLength === b.size, 'konwersja do nowego formatu');
  });
  T('Wydajność', '300 produktów: zapis i wyświetlenie listy', async () => {
    const t0 = performance.now();
    for (let i = 0; i < 300; i++) {
      await DB.put({ id: newId(), name: `Produkt ${i}`, brand: 'Marka', barcode: null, score: (i % 10) + 1, buyAgain: ['yes', 'maybe', 'no'][i % 3], comment: '', source: 'manual', createdAt: new Date().toISOString(), updatedAt: new Date(Date.now() - i).toISOString() });
    }
    const tPut = performance.now() - t0;
    await loadItems();
    const t1 = performance.now(); renderList(); const tRender = performance.now() - t1;
    const t2 = performance.now(); setVal('#search', 'produkt 29'); const tSearch = performance.now() - t2;
    eq(listNames().length, 13, 'wyniki wyszukiwania (29, 129, 229, 290–299)');
    assert(tRender < 600, `render ${tRender.toFixed(0)} ms`);
    assert(tSearch < 300, `szukanie ${tSearch.toFixed(0)} ms`);
    return `zapis 300: ${tPut.toFixed(0)} ms, render: ${tRender.toFixed(0)} ms, szukanie: ${tSearch.toFixed(0)} ms`;
  });

  /* === 10. Nawigacja, układ, dostępność === */
  T('Nawigacja', 'przycisk „wstecz” systemu (historia) wraca do listy', async () => {
    await addProduct({ name: 'Nawigacja' });
    click('#list .item'); await waitFor(() => currentView === 'edit');
    history.back();
    await waitFor(() => currentView === 'list', 2000, 'lista po cofnięciu');
    click('#btn-backup'); await waitFor(() => currentView === 'backup');
    assert(/Ocenionych produktów: 1/.test(q('#backup-info').textContent), 'info o kopii');
    history.back(); await waitFor(() => currentView === 'list');
  });
  T('Układ', 'brak przewijania w poziomie na żadnym ekranie', async () => {
    await seed();
    const check = (v) => assert(document.documentElement.scrollWidth <= window.innerWidth + 1, `${v}: szerokość ${document.documentElement.scrollWidth} > ${window.innerWidth}`);
    check('lista');
    click('#list .item'); await waitFor(() => currentView === 'edit'); check('ocena');
    click('#view-edit [data-back]'); await waitFor(() => currentView === 'list');
    click('#btn-backup'); await waitFor(() => currentView === 'backup'); check('kopia');
    click('#view-backup [data-back]'); await waitFor(() => currentView === 'list');
  });
  T('Układ', 'przyciski są wystarczająco duże do dotyku (≥ 30 px)', async () => {
    await seed();
    const small = qa('#view-list button').filter((b) => b.offsetParent && b.getBoundingClientRect().height < 30)
      .map((b) => b.textContent.trim() || b.getAttribute('aria-label'));
    eq(small.join(','), '', 'za małe przyciski');
  });
  T('Dostępność', 'każdy przycisk i pole ma nazwę', () => {
    const noName = qa('button, input, select, textarea').filter((el) => {
      if (el.type === 'file' || el.hidden) return false;
      const name = (el.getAttribute('aria-label') || el.textContent || el.placeholder || '').trim();
      const label = el.closest('label') || (el.id && q(`label[for="${el.id}"]`));
      return !name && !label;
    }).map((el) => el.id || el.outerHTML.slice(0, 40));
    eq(noName.join(' | '), '', 'elementy bez nazwy');
  });
  T('Dostępność', 'język strony: polski; czcionka pól ≥ 16 px (iPhone nie powiększa ekranu)', () => {
    eq(document.documentElement.lang, 'pl', 'lang');
    const small = qa('input:not([type=file]):not([type=range]), select, textarea')
      .filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16 && el.id !== 'sort').map((e) => e.id);
    eq(small.join(','), '', 'pola z małą czcionką');
  });

  /* ---------- uruchomienie ---------- */
  async function run({ only = null } = {}) {
    pngBlob = await makePng('#888', 120, 120);
    results.length = 0;
    for (const t of tests) {
      if (only && !only.includes(t.group)) continue;
      const t0 = performance.now();
      let status = 'OK', info = '';
      try {
        await reset();
        const r = await t.fn();
        if (typeof r === 'string') info = r;
      } catch (e) {
        status = 'BŁĄD';
        info = (e && (e.message || e.name)) || String(e);
      }
      results.push({ group: t.group, name: t.name, status, info, ms: Math.round(performance.now() - t0) });
    }
    await reset();
    return results;
  }
  window.RaterTests = { run, results };
})();
