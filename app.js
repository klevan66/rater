'use strict';

const APP_VERSION = '1.2.1';
const $ = (sel) => document.querySelector(sel);
const BUY_LABEL = { yes: 'Kupię znowu', maybe: 'Może', no: 'Nie kupię' };
const SOURCE_NAME = {
  openfoodfacts: 'Open Food Facts',
  openbeautyfacts: 'Open Beauty Facts',
  openproductsfacts: 'Open Products Facts',
};

/* =====================================================================
   Narzędzia
   ===================================================================== */

function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Małe litery bez polskich znaków: "Żubrówka" → "zubrowka". */
function norm(s) {
  return (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l');
}

function scoreClass(s) {
  return s >= 7 ? 's-good' : s >= 4 ? 's-mid' : 's-bad';
}

function isBarcode(code) {
  return /^\d{6,14}$/.test(code);
}

/** Sprawdza cyfrę kontrolną EAN-8 / UPC-A / EAN-13 / GTIN-14 (chroni przed błędnym odczytem). */
function checksumOk(code) {
  if (![8, 12, 13, 14].includes(code.length)) return true;
  const digits = code.split('').map(Number);
  const check = digits.pop();
  let sum = 0;
  digits.reverse().forEach((d, i) => { sum += d * (i % 2 === 0 ? 3 : 1); });
  return (10 - (sum % 10)) % 10 === check;
}

function formatDate(iso) {
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleDateString('pl-PL');
}

let toastTimer;
function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3000);
}

function loading(on, text = 'Szukam produktu…') {
  $('#loading-text').textContent = text;
  $('#loading').classList.toggle('hidden', !on);
}

function fetchWithTimeout(url, ms = 8000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(t));
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

async function dataUrlToBlob(url) {
  return (await fetch(url)).blob();
}

function blobToArrayBuffer(blob) {
  if (blob.arrayBuffer) return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(blob);
  });
}

/* Zdjęcia trzymamy w bazie jako surowe bajty (ArrayBuffer), a nie Blob:
   Safari na iPhonie nie zawsze potrafi zapisać Blob w IndexedDB. */
function imageBlob(item) {
  if (!item) return null;
  if (item.imageBuf instanceof ArrayBuffer && item.imageBuf.byteLength) {
    return new Blob([item.imageBuf], { type: item.imageType || 'image/jpeg' });
  }
  if (typeof Blob !== 'undefined' && item.image instanceof Blob) return item.image; // starsze wersje
  return null;
}

async function withImage(item, blob) {
  const out = { ...item };
  delete out.image;
  if (blob) {
    out.imageBuf = await blobToArrayBuffer(blob);
    out.imageType = blob.type || 'image/jpeg';
  } else {
    out.imageBuf = null;
    out.imageType = null;
  }
  return out;
}

function errText(err) {
  return (err && (err.message || err.name)) || 'nieznany błąd';
}

/** Zmniejsza zdjęcie do max 1000 px i zapisuje jako JPEG (oszczędza miejsce). */
function resizeImage(file, max = 1000) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * scale);
      const h = Math.round(img.naturalHeight * scale);
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('Nie udało się przetworzyć zdjęcia'))), 'image/jpeg', 0.8);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Nie udało się wczytać zdjęcia')); };
    img.src = url;
  });
}

/* =====================================================================
   Baza danych w telefonie (IndexedDB)
   Jeden rekord = produkt + moja ocena.
   ===================================================================== */

const DB = {
  db: null,
  open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('rater', 1);
      req.onupgradeneeded = () => {
        const store = req.result.createObjectStore('items', { keyPath: 'id' });
        store.createIndex('barcode', 'barcode', { unique: false });
      };
      req.onsuccess = () => { DB.db = req.result; resolve(); };
      req.onerror = () => reject(req.error);
    });
  },
  _req(mode, fn) {
    return new Promise((resolve, reject) => {
      const tx = DB.db.transaction('items', mode);
      const r = fn(tx.objectStore('items'));
      tx.oncomplete = () => resolve(r && r.result);
      tx.onerror = () => reject(tx.error || new Error('Błąd bazy danych'));
      tx.onabort = () => reject(tx.error || new Error('Zapis przerwany (może brak miejsca?)'));
    });
  },
  all() { return DB._req('readonly', (s) => s.getAll()); },
  get(id) { return DB._req('readonly', (s) => s.get(id)); },
  async byBarcode(code) {
    const list = await DB._req('readonly', (s) => s.index('barcode').getAll(code));
    return list && list.length ? list[0] : null;
  },
  put(item) { return DB._req('readwrite', (s) => s.put(item)); },
  delete(id) { return DB._req('readwrite', (s) => s.delete(id)); },
};

/** Prosi system, żeby nie usuwał danych aplikacji przy braku miejsca. */
async function askPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) {
      await navigator.storage.persist();
    }
  } catch (_) { /* nieobsługiwane — trudno */ }
}

/* =====================================================================
   Wyszukiwanie produktu po kodzie (rodzina Open Food Facts)
   ===================================================================== */

const SOURCES = [
  ['openfoodfacts', 'https://world.openfoodfacts.org'],
  ['openbeautyfacts', 'https://world.openbeautyfacts.org'],
  ['openproductsfacts', 'https://world.openproductsfacts.org'],
];

function shortCategory(all) {
  if (!all) return null;
  const parts = all.split(',').map((s) => s.trim()).filter(Boolean);
  const readable = parts.filter((p) => !/^[a-z]{2}:/.test(p));
  const list = readable.length ? readable : parts;
  return list.length ? list[list.length - 1] : null;
}

/** Zwraca {status: 'found'|'notFound'|'offline', product?} */
async function lookupProduct(code) {
  let anyAnswer = false;
  for (const [source, base] of SOURCES) {
    try {
      const res = await fetchWithTimeout(
        `${base}/api/v2/product/${code}.json?fields=product_name,product_name_pl,brands,categories,image_front_url,image_url`);
      anyAnswer = true;
      if (!res.ok) continue;
      const data = await res.json();
      if (data.status !== 1 || !data.product) continue;
      const p = data.product;
      const t = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
      return {
        status: 'found',
        product: {
          name: t(p.product_name_pl) || t(p.product_name) || '',
          brand: t(p.brands),
          category: shortCategory(t(p.categories)),
          imageUrl: t(p.image_front_url) || t(p.image_url),
          source,
        },
      };
    } catch (_) { /* brak sieci / timeout — kolejna baza */ }
  }
  return { status: anyAnswer ? 'notFound' : 'offline' };
}

/** Pobiera zdjęcie z internetu, żeby było widać je też bez zasięgu. */
async function downloadImage(url) {
  try {
    const res = await fetchWithTimeout(url, 10000);
    if (!res.ok) return null;
    const blob = await res.blob();
    return blob.size ? blob : null;
  } catch (_) {
    return null;
  }
}

/* =====================================================================
   Nawigacja między ekranami
   ===================================================================== */

const views = ['list', 'scan', 'edit', 'backup'];
let currentView = 'list';

function show(name, push = true) {
  if (currentView === 'scan' && name !== 'scan') Scanner.stop();
  views.forEach((v) => $(`#view-${v}`).classList.toggle('active', v === name));
  currentView = name;
  window.scrollTo(0, 0);
  if (push && name !== 'list') history.pushState({ view: name }, '');
}

function goBack() {
  if (history.state && history.state.view) history.back();
  else show('list', false);
}

window.addEventListener('popstate', () => {
  const v = history.state && history.state.view;
  show(v && views.includes(v) ? v : 'list', false);
  if (!v) renderList();
});

document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', goBack));

/* =====================================================================
   Lista ocen
   ===================================================================== */

let items = [];
let filter = null; // null | 'yes' | 'maybe' | 'no'
const thumbUrls = new Map(); // id → objectURL zdjęcia

function thumbFor(item) {
  const key = `${item.updatedAt}`;
  const cached = thumbUrls.get(item.id);
  if (cached && cached.key === key) return cached.url;
  if (cached && cached.url) URL.revokeObjectURL(cached.url);
  const blob = imageBlob(item);
  if (blob) {
    const url = URL.createObjectURL(blob);
    thumbUrls.set(item.id, { key, url });
    return url;
  }
  thumbUrls.delete(item.id);
  return item.imageUrl || null;
}

async function loadItems() {
  items = await DB.all();
}

function visibleItems() {
  const words = norm($('#search').value).split(/\s+/).filter(Boolean);
  const list = items.filter((i) => {
    if (filter && i.buyAgain !== filter) return false;
    if (!words.length) return true;
    const text = norm([i.name, i.brand, i.barcode, i.category, i.comment].join(' '));
    return words.every((w) => text.includes(w));
  });
  const sort = $('#sort').value;
  const by = {
    newest: (a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''),
    best: (a, b) => b.score - a.score || (b.updatedAt || '').localeCompare(a.updatedAt || ''),
    worst: (a, b) => a.score - b.score || (b.updatedAt || '').localeCompare(a.updatedAt || ''),
    name: (a, b) => norm(a.name).localeCompare(norm(b.name), 'pl'),
  }[sort];
  return list.sort(by);
}

function renderChips() {
  const count = (v) => items.filter((i) => i.buyAgain === v).length;
  const chips = [[null, 'Wszystkie', items.length],
    ['yes', 'Kupię', count('yes')],
    ['maybe', 'Może', count('maybe')],
    ['no', 'Nie kupię', count('no')]];
  const box = $('#chips');
  box.textContent = '';
  for (const [v, label, n] of chips) {
    const b = document.createElement('button');
    b.className = 'chip' + (filter === v ? ' on' : '');
    b.textContent = label;
    b.setAttribute('aria-label', `${label} (${n})`);
    b.onclick = () => { filter = filter === v ? null : v; renderList(); };
    box.appendChild(b);
  }
}

function renderList() {
  renderChips();
  const list = visibleItems();
  const ul = $('#list');
  ul.textContent = '';
  $('#empty').classList.toggle('hidden', items.length > 0);
  $('#no-results').classList.toggle('hidden', items.length === 0 || list.length > 0);
  ul.classList.toggle('hidden', list.length === 0);
  $('#list-count').textContent = list.length ? `${list.length} ${plural(list.length)}` : '';
  for (const item of list) {
    const li = document.createElement('li');
    li.className = 'item';

    const src = thumbFor(item);
    let thumb;
    if (src) {
      thumb = document.createElement('img');
      thumb.className = 'thumb';
      thumb.alt = '';
      thumb.loading = 'lazy';
      thumb.src = src;
      thumb.onerror = () => thumb.replaceWith(placeholderThumb());
    } else {
      thumb = placeholderThumb();
    }

    const text = document.createElement('div');
    text.className = 'item-text';
    const name = document.createElement('div');
    name.className = 'item-name';
    name.textContent = item.name;
    const sub = document.createElement('div');
    sub.className = 'item-sub';
    const buy = document.createElement('span');
    buy.className = `buy-${item.buyAgain}`;
    buy.textContent = BUY_LABEL[item.buyAgain] || '';
    sub.append(...(item.brand ? [item.brand + ' · '] : []), buy);
    text.append(name, sub);

    const badge = document.createElement('span');
    badge.className = `badge ${scoreClass(item.score)}`;
    badge.textContent = item.score;
    const chevron = document.createElement('span');
    chevron.className = 'chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.textContent = '›';

    const body = document.createElement('div');
    body.className = 'item-body';
    body.append(text, badge, chevron);
    li.append(thumb, body);
    li.onclick = () => openEdit(item, { notice: null });
    ul.appendChild(li);
  }
  updateBackupReminder();
}

function plural(n) {
  if (n === 1) return 'produkt';
  const d = n % 10, dd = n % 100;
  return d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? 'produkty' : 'produktów';
}

function placeholderThumb() {
  const d = document.createElement('div');
  d.className = 'thumb';
  d.textContent = '📦';
  return d;
}

$('#search').addEventListener('input', renderList);
$('#sort').addEventListener('change', () => {
  try { localStorage.setItem('rater.sort', $('#sort').value); } catch (_) {}
  renderList();
});

/* =====================================================================
   Skaner kodów kreskowych
   Używa wbudowanego BarcodeDetector, jeśli jest; inaczej biblioteki ZXing
   (iPhone/Safari nie ma BarcodeDetector).
   ===================================================================== */

const Scanner = {
  stream: null,
  running: false,
  detector: null,
  zxing: null,
  canvas: document.createElement('canvas'),
  lastTry: 0,

  async start() {
    const video = $('#video');
    $('#scan-hint').textContent = 'Nakieruj aparat na kod kreskowy';
    $('.frame').classList.remove('hit');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      $('#scan-hint').textContent = 'Ta przeglądarka nie daje dostępu do aparatu. Wpisz kod poniżej.';
      return;
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
    } catch (e) {
      $('#scan-hint').textContent = e && e.name === 'NotAllowedError'
        ? 'Brak zgody na aparat. Zezwól w Ustawieniach → Safari → Aparat, albo wpisz kod poniżej.'
        : 'Nie udało się włączyć aparatu. Wpisz kod poniżej.';
      return;
    }
    if (currentView !== 'scan') { this.stop(); return; } // użytkownik zdążył wyjść
    video.srcObject = this.stream;
    try { await video.play(); } catch (_) {}
    this.setupTorch();
    await this.setupDecoder();
    this.running = true;
    requestAnimationFrame(() => this.loop());
  },

  async setupDecoder() {
    if (this.detector || this.zxing) return;
    if ('BarcodeDetector' in window) {
      try {
        const supported = await window.BarcodeDetector.getSupportedFormats();
        const wanted = ['ean_13', 'ean_8', 'upc_a', 'upc_e'].filter((f) => supported.includes(f));
        if (wanted.length) { this.detector = new window.BarcodeDetector({ formats: wanted }); return; }
      } catch (_) {}
    }
    if (window.ZXing) {
      const Z = window.ZXing;
      const hints = new Map();
      hints.set(Z.DecodeHintType.POSSIBLE_FORMATS,
        [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E]);
      hints.set(Z.DecodeHintType.TRY_HARDER, true);
      this.zxing = new Z.MultiFormatReader();
      this.zxing.setHints(hints);
    }
  },

  setupTorch() {
    const btn = $('#btn-torch');
    btn.classList.add('hidden');
    const track = this.stream && this.stream.getVideoTracks()[0];
    const caps = track && track.getCapabilities ? track.getCapabilities() : {};
    if (!caps.torch) return;
    let on = false;
    btn.classList.remove('hidden');
    btn.onclick = async () => {
      on = !on;
      try { await track.applyConstraints({ advanced: [{ torch: on }] }); } catch (_) {}
    };
  },

  async loop() {
    if (!this.running) return;
    const now = performance.now();
    const video = $('#video');
    if (now - this.lastTry > 150 && video.readyState >= 2 && video.videoWidth) {
      this.lastTry = now;
      const code = await this.decode(video);
      if (code && this.running) {
        this.running = false;
        $('.frame').classList.add('hit');
        if (navigator.vibrate) navigator.vibrate(60);
        setTimeout(() => handleCode(code), 150);
        return;
      }
    }
    requestAnimationFrame(() => this.loop());
  },

  async decode(video) {
    try {
      if (this.detector) {
        const found = await this.detector.detect(video);
        const ok = found.map((f) => f.rawValue).find((v) => isBarcode(v) && checksumOk(v));
        return ok || null;
      }
      if (!this.zxing) return null;
      const Z = window.ZXing;
      // Wycinek ze środka obrazu (tam, gdzie ramka) — szybciej i dokładniej.
      const vw = video.videoWidth, vh = video.videoHeight;
      const cw = Math.round(vw * 0.85), ch = Math.round(vh * 0.45);
      const scale = Math.min(1, 900 / cw);
      this.canvas.width = Math.round(cw * scale);
      this.canvas.height = Math.round(ch * scale);
      const ctx = this.canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(video, (vw - cw) / 2, (vh - ch) / 2, cw, ch, 0, 0, this.canvas.width, this.canvas.height);
      const source = new Z.HTMLCanvasElementLuminanceSource(this.canvas);
      const bitmap = new Z.BinaryBitmap(new Z.HybridBinarizer(source));
      const result = this.zxing.decodeWithState(bitmap);
      const text = result && result.getText();
      return text && isBarcode(text) && checksumOk(text) ? text : null;
    } catch (_) {
      return null; // nic nie znaleziono w tej klatce
    }
  },

  stop() {
    this.running = false;
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    const video = $('#video');
    if (video) video.srcObject = null;
  },
};

// iOS zatrzymuje aparat po zminimalizowaniu aplikacji — wznawiamy po powrocie.
document.addEventListener('visibilitychange', () => {
  if (currentView !== 'scan') return;
  if (document.hidden) Scanner.stop();
  else Scanner.start();
});

function openScanner() {
  $('#manual-code').value = '';
  show('scan');
  Scanner.start();
}

$('#manual-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = $('#manual-code').value.replace(/\s/g, '');
  if (!code) return;
  Scanner.stop();
  handleCode(code);
});

async function handleCode(code) {
  if (!isBarcode(code)) {
    toast(`„${code}” nie wygląda na kod kreskowy produktu.`);
    if (currentView === 'scan') { Scanner.start(); }
    return;
  }
  const existing = await DB.byBarcode(code);
  if (existing) {
    openEdit(existing, { notice: 'Już oceniałeś ten produkt — oto Twoja ocena.', replace: true });
    return;
  }
  loading(true);
  const result = await lookupProduct(code);
  loading(false);
  const base = { id: newId(), barcode: code, name: '', brand: null, category: null, imageUrl: null, source: 'manual' };
  const item = result.product ? { ...base, ...result.product } : base;
  const notice = {
    found: item.name ? null : 'Znaleziono produkt, ale bez nazwy — uzupełnij ją.',
    notFound: 'Nie znaleziono produktu w bazach. Wpisz nazwę i zrób zdjęcie.',
    offline: 'Brak internetu. Możesz dodać produkt ręcznie.',
  }[result.status];
  openEdit(item, { isNew: true, notice, replace: true });
}

/* =====================================================================
   Ekran oceny
   ===================================================================== */

let editing = null;   // edytowany rekord
let isNewItem = false;
let newPhoto = null;  // Blob nowego zdjęcia (jeszcze niezapisany)
let buyAgain = 'maybe';
let photoUrl = null;

function openEdit(item, { isNew = false, notice = null, replace = false } = {}) {
  editing = item;
  isNewItem = isNew;
  newPhoto = null;
  buyAgain = item.buyAgain || 'maybe';

  $('#edit-title').textContent = isNew ? 'Nowa ocena' : 'Twoja ocena';
  $('#btn-delete').classList.toggle('hidden', isNew);
  const n = $('#edit-notice');
  n.textContent = notice || '';
  n.classList.toggle('hidden', !notice);

  $('#f-name').value = item.name || '';
  $('#f-brand').value = item.brand || '';
  $('#f-barcode').value = item.barcode || '';
  const cat = $('#f-category');
  cat.textContent = item.category ? `Kategoria: ${item.category}` : '';
  cat.classList.toggle('hidden', !item.category);
  setScore(item.score || 5);
  setBuy(buyAgain);
  $('#f-comment').value = item.comment || '';
  const src = $('#f-source');
  src.textContent = item.source && item.source !== 'manual'
    ? `Dane produktu: ${SOURCE_NAME[item.source] || item.source} (licencja ODbL).` : '';
  src.classList.toggle('hidden', !src.textContent);
  const dates = $('#f-dates');
  dates.textContent = item.createdAt ? `Pierwsza ocena: ${formatDate(item.createdAt)}` : '';
  dates.classList.toggle('hidden', !item.createdAt);
  showPhoto(imageBlob(item), item.imageUrl);
  $('#btn-save').disabled = false;

  if (replace && currentView === 'scan') {
    // zamieniamy ekran skanera na ekran oceny (przycisk Wróć prowadzi do listy)
    Scanner.stop();
    history.replaceState({ view: 'edit' }, '');
    show('edit', false);
  } else {
    show('edit');
  }
}

function showPhoto(blob, url) {
  if (photoUrl) { URL.revokeObjectURL(photoUrl); photoUrl = null; }
  const img = $('#photo');
  let src = null;
  if (blob) { photoUrl = URL.createObjectURL(blob); src = photoUrl; } else if (url) src = url;
  img.classList.toggle('hidden', !src);
  $('#photo-placeholder').classList.toggle('hidden', !!src);
  if (src) {
    img.onerror = () => { img.classList.add('hidden'); $('#photo-placeholder').classList.remove('hidden'); };
    img.src = src;
  } else img.removeAttribute('src');
}

function setScore(v) {
  const s = Math.max(1, Math.min(10, Math.round(Number(v) || 5)));
  $('#f-score').value = s;
  const b = $('#score-badge');
  b.textContent = s;
  b.className = `badge big ${scoreClass(s)}`;
}

function setBuy(v) {
  buyAgain = v;
  document.querySelectorAll('#f-buy button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
}

$('#f-score').addEventListener('input', (e) => setScore(e.target.value));
document.querySelectorAll('#f-buy button').forEach((b) => b.addEventListener('click', () => setBuy(b.dataset.v)));

$('#photo-input').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    newPhoto = await resizeImage(file);
    showPhoto(newPhoto, null);
  } catch (err) {
    toast(errText(err));
  }
});

$('#edit-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('#f-name').value.trim();
  const barcode = $('#f-barcode').value.replace(/\s/g, '');
  if (!name) { toast('Podaj nazwę produktu.'); $('#f-name').focus(); return; }
  if (barcode && !isBarcode(barcode)) { toast('Kod kreskowy powinien mieć od 6 do 14 cyfr.'); return; }
  if (barcode) {
    const other = await DB.byBarcode(barcode);
    if (other && other.id !== editing.id) { toast('Produkt z tym kodem jest już na liście.'); return; }
  }

  $('#btn-save').disabled = true;
  const now = new Date().toISOString();
  let savedWithoutPhoto = false;
  try {
    let image = imageBlob(editing);
    if (newPhoto) image = newPhoto;
    else if (!image && editing.imageUrl) image = await downloadImage(editing.imageUrl);

    const item = await withImage({
      ...editing,
    name,
    brand: $('#f-brand').value.trim() || null,
      barcode: barcode || null,
      score: Number($('#f-score').value),
      buyAgain,
      comment: $('#f-comment').value.trim(),
      createdAt: editing.createdAt || now,
      updatedAt: now,
    }, image);
    try {
      await DB.put(item);
    } catch (err) {
      // awaryjnie: zapisz chociaż ocenę, bez zdjęcia
      if (!item.imageBuf) throw err;
      await DB.put({ ...item, imageBuf: null, imageType: null });
      savedWithoutPhoto = true;
    }
  } catch (err) {
    $('#btn-save').disabled = false;
    toast(`Nie udało się zapisać: ${errText(err)}`);
    return;
  }
  askPersistentStorage();
  await loadItems();
  toast(savedWithoutPhoto ? 'Zapisano ocenę, ale bez zdjęcia.' : isNewItem ? 'Zapisano ocenę ✓' : 'Zaktualizowano ✓');
  goBack();
  renderList();
});

$('#btn-delete').addEventListener('click', async () => {
  if (!editing || !confirm(`Usunąć „${editing.name}” z listy? Tej operacji nie można cofnąć.`)) return;
  await DB.delete(editing.id);
  await loadItems();
  toast('Usunięto');
  goBack();
  renderList();
});

function openManual() {
  openEdit({ id: newId(), barcode: null, name: '', brand: null, category: null, imageUrl: null, source: 'manual' },
    { isNew: true });
}

/* =====================================================================
   Kopia zapasowa
   ===================================================================== */

const BACKUP_KEY = 'rater.lastBackup';

function lastBackup() {
  try { return localStorage.getItem(BACKUP_KEY); } catch (_) { return null; }
}

function updateBackupReminder() {
  const last = lastBackup();
  const days = last ? (Date.now() - new Date(last).getTime()) / 86400000 : Infinity;
  // przypomnienie: co najmniej 5 ocen i brak kopii od 30 dni
  $('#backup-reminder').classList.toggle('hidden', !(items.length >= 5 && days > 30));
}

function openBackup() {
  const last = lastBackup();
  $('#backup-info').textContent = `Ocenionych produktów: ${items.length}. ` +
    (last ? `Ostatnia kopia: ${formatDate(last)}.` : 'Nie zrobiono jeszcze kopii.');
  $('#app-version').textContent = `Rater ${APP_VERSION}`;
  show('backup');
}

async function exportBackup() {
  const btn = $('#btn-export');
  btn.disabled = true;
  try {
    const all = await DB.all();
    const out = [];
    for (const i of all) {
      const copy = { ...i };
      delete copy.image;
      delete copy.imageBuf;
      delete copy.imageType;
      const blob = imageBlob(i);
      if (blob) copy.imageData = await blobToDataUrl(blob);
      out.push(copy);
    }
    const json = JSON.stringify({ format: 'rater-web-backup', version: 1, exportedAt: new Date().toISOString(), items: out });
    const d = new Date();
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const fileName = `rater-kopia-${stamp}.json`;
    const file = new File([json], fileName, { type: 'application/json' });

    let done = false;
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'Kopia ocen Rater' });
        done = true;
      } catch (err) {
        if (err && err.name === 'AbortError') return; // użytkownik zamknął okno udostępniania
      }
    }
    if (!done) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file);
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    }
    try { localStorage.setItem(BACKUP_KEY, new Date().toISOString()); } catch (_) {}
    toast('Kopia gotowa ✓');
    openBackupInfoRefresh();
  } catch (err) {
    toast(`Nie udało się utworzyć kopii: ${errText(err)}`);
  } finally {
    btn.disabled = false;
  }
}

function openBackupInfoRefresh() {
  const last = lastBackup();
  $('#backup-info').textContent = `Ocenionych produktów: ${items.length}. ` +
    (last ? `Ostatnia kopia: ${formatDate(last)}.` : '');
  updateBackupReminder();
}

async function importBackup(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch (_) { data = null; }
  if (!data || data.format !== 'rater-web-backup' || !Array.isArray(data.items)) {
    toast('To nie jest plik kopii zapasowej Rater.');
    return;
  }
  loading(true, 'Wczytuję kopię…');
  let changed = 0;
  try {
    for (const raw of data.items) {
      if (!raw || typeof raw.id !== 'string' || !raw.name) continue;
      const { imageData, ...incoming } = raw;
      let current = await DB.get(incoming.id);
      // ten sam kod mógł zostać dodany osobno na dwóch telefonach
      if (!current && incoming.barcode) current = await DB.byBarcode(incoming.barcode);
      if (current && (current.updatedAt || '') >= (incoming.updatedAt || '')) continue;
      let image = imageBlob(current);
      if (imageData) { try { image = await dataUrlToBlob(imageData); } catch (_) {} }
      await DB.put(await withImage({
        ...incoming,
        id: current ? current.id : incoming.id,
        createdAt: current ? current.createdAt : incoming.createdAt,
        score: Math.max(1, Math.min(10, Number(incoming.score) || 5)),
        buyAgain: ['yes', 'maybe', 'no'].includes(incoming.buyAgain) ? incoming.buyAgain : 'maybe',
      }, image));
      changed++;
    }
  } catch (err) {
    toast(`Nie udało się wczytać kopii: ${errText(err)}`);
  } finally {
    loading(false);
  }
  await loadItems();
  askPersistentStorage();
  toast(changed ? `Wczytano produkty: ${changed}` : 'Brak nowych danych w kopii.');
  openBackupInfoRefresh();
}

$('#btn-export').addEventListener('click', exportBackup);
$('#import-input').addEventListener('change', (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (f) importBackup(f);
});

/* =====================================================================
   Start
   ===================================================================== */

$('#btn-scan').addEventListener('click', openScanner);
$('#btn-empty-scan').addEventListener('click', openScanner);
$('#btn-add').addEventListener('click', openManual);
$('#btn-empty-add').addEventListener('click', openManual);
$('#btn-backup').addEventListener('click', openBackup);
$('#btn-reminder').addEventListener('click', openBackup);

(async function init() {
  try {
    const s = localStorage.getItem('rater.sort');
    if (s) $('#sort').value = s;
  } catch (_) {}
  history.replaceState(null, '');
  try {
    await DB.open();
    await loadItems();
  } catch (err) {
    toast('Nie udało się otworzyć bazy danych w telefonie.');
    console.error(err);
  }
  renderList();
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
