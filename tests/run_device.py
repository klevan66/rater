"""Testy „urządzenia”: kamera (prawdziwe dekodowanie kodów), brak zgody na aparat,
tryb offline i aktualizacja (service worker), manifest PWA i ikony, kompletność plików.
Wymaga: playwright (chromium), ffmpeg, pip install python-barcode pillow.
Użycie: python3 tests/run_device.py [katalog_aplikacji]"""
import json, os, re, shutil, subprocess, sys, tempfile, time
from playwright.sync_api import sync_playwright
from PIL import Image

ROOT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), '..'))
WORK = tempfile.mkdtemp(prefix='rater-dev-')
results = []

def record(group, name, fn):
    t0 = time.time()
    try:
        info = fn() or ''
        results.append((group, name, 'OK', info))
    except Exception as e:
        results.append((group, name, 'BŁĄD', str(e)[:300]))
    print(f'  [{results[-1][2]}] {group}: {name} {results[-1][3]}  ({time.time() - t0:.1f}s)', flush=True)

def serve(directory, port):
    p = subprocess.Popen([sys.executable, '-m', 'http.server', str(port), '-d', directory],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(0.8)
    return p

def barcode_video(kind, digits):
    import barcode
    from barcode.writer import ImageWriter
    b = barcode.get(kind, digits, writer=ImageWriter())
    png = os.path.join(WORK, f'{kind}')
    b.save(png, options={'module_width': 0.5, 'module_height': 18, 'quiet_zone': 6, 'font_size': 10})
    im = Image.open(png + '.png').convert('RGB')
    im = im.resize((int(im.width * 1.3), int(im.height * 1.3)))
    bg = Image.new('RGB', (1280, 720), (90, 80, 70))
    bg.paste(im, ((1280 - im.width) // 2, (720 - im.height) // 2))
    frame = os.path.join(WORK, f'{kind}.png')
    bg.save(frame)
    y4m = os.path.join(WORK, f'{kind}.y4m')
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-loop', '1', '-i', frame, '-t', '2', '-r', '10',
                    '-pix_fmt', 'yuv420p', y4m], check=True)
    return y4m, b.get_fullcode()

with sync_playwright() as p:
    srv = serve(ROOT, 8790)
    URL = 'http://localhost:8790/'

    # ---------- Kamera: prawdziwe dekodowanie przez ZXing ----------
    def scan_case(kind, digits):
        def run():
            video, full = barcode_video(kind, digits)
            browser = p.chromium.launch(args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
                                              f'--use-file-for-fake-video-capture={video}'])
            try:
                ctx = browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
                ctx.grant_permissions(['camera'], origin=URL)
                ctx.route('https://**/*', lambda r: r.fulfill(status=200, content_type='application/json', body='{"status":0}'))
                page = ctx.new_page()
                page.goto(URL)
                page.wait_for_function('typeof DB !== "undefined" && DB.db')
                t0 = time.time()
                page.click('#btn-scan')
                page.wait_for_selector('#view-edit.active', timeout=20000)
                took = time.time() - t0
                got = page.input_value('#f-barcode')
                ok = got == full or got == '0' + full  # UPC-A bywa zwracany jako EAN-13 z zerem
                assert ok, f'odczytano {got}, oczekiwano {full}'
                assert not page.evaluate('Scanner.stream'), 'aparat nie został wyłączony po odczycie'
                return f'odczytano {got} w {took:.1f} s'
            finally:
                browser.close()
        return run
    record('Kamera', 'EAN-13 (np. 5901234123457)', scan_case('ean13', '590123412345'))
    record('Kamera', 'EAN-8 (małe opakowania)', scan_case('ean8', '9638507'))
    record('Kamera', 'UPC-A (produkty z USA)', scan_case('upca', '03600029145'))

    def camera_denied():
        browser = p.chromium.launch(args=['--use-fake-device-for-media-stream', '--deny-permission-prompts'])
        try:
            ctx = browser.new_context(viewport={'width': 390, 'height': 844})
            page = ctx.new_page()
            page.goto(URL)
            page.wait_for_function('typeof DB !== "undefined" && DB.db')
            page.click('#btn-scan')
            page.wait_for_function("/zgody|aparatu|kod poniżej/.test(document.querySelector('#scan-hint').textContent) && !/Nakieruj/.test(document.querySelector('#scan-hint').textContent)", timeout=10000)
            hint = page.text_content('#scan-hint')
            assert page.is_visible('#manual-code'), 'brak pola do ręcznego wpisania'
            page.fill('#manual-code', '5901234123457')
            page.click('#manual-form button')
            page.wait_for_selector('#view-edit.active', timeout=30000)
            return f'komunikat: „{hint}”; ręczny kod działa'
        finally:
            browser.close()
    record('Kamera', 'brak zgody na aparat → komunikat + ręczne wpisanie kodu', camera_denied)

    def camera_back_stops():
        video, _ = barcode_video('ean13', '590123412345')
        browser = p.chromium.launch(args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
                                          '--use-fake-device-for-media-stream'])
        try:
            ctx = browser.new_context(viewport={'width': 390, 'height': 844})
            ctx.grant_permissions(['camera'], origin=URL)
            page = ctx.new_page()
            page.goto(URL)
            page.wait_for_function('typeof DB !== "undefined" && DB.db')
            page.click('#btn-scan')
            page.wait_for_function('Scanner.stream !== null', timeout=10000)
            page.click('#view-scan [data-back]')
            page.wait_for_selector('#view-list.active')
            page.wait_for_timeout(300)
            live = page.evaluate("(document.querySelector('#video').srcObject || {getTracks:()=>[]}).getTracks().filter(t=>t.readyState==='live').length")
            assert live == 0 and not page.evaluate('Scanner.stream'), 'aparat nadal włączony po wyjściu'
            return 'aparat wyłącza się po powrocie (oszczędza baterię)'
        finally:
            browser.close()
    record('Kamera', 'wyjście ze skanera wyłącza aparat', camera_back_stops)

    # ---------- PWA: manifest, ikony, pliki ----------
    def manifest_ok():
        m = json.load(open(os.path.join(ROOT, 'manifest.webmanifest'), encoding='utf-8'))
        for k in ['name', 'short_name', 'start_url', 'display', 'icons']:
            assert k in m, f'brak pola {k}'
        assert m['display'] == 'standalone' and m['start_url'] == './' and m['scope'] == './', 'tryb/adres startowy'
        for ic in m['icons']:
            w, h = map(int, ic['sizes'].split('x'))
            img = Image.open(os.path.join(ROOT, ic['src']))
            assert img.size == (w, h), f'{ic["src"]}: {img.size} ≠ {ic["sizes"]}'
        assert Image.open(os.path.join(ROOT, 'icon-180.png')).size == (180, 180), 'apple-touch-icon 180×180'
        return f'{len(m["icons"])} ikony, tryb pełnoekranowy'
    record('PWA', 'manifest i ikony (rozmiary zgodne)', manifest_ok)

    def files_ok():
        html = open(os.path.join(ROOT, 'index.html'), encoding='utf-8').read()
        refs = set(re.findall(r'(?:href|src)="([^"#:]+)"', html))
        sw = open(os.path.join(ROOT, 'sw.js'), encoding='utf-8').read()
        shell = set(x.lstrip('./') for x in re.findall(r"'(\./[^']*)'", sw)) - {''}
        missing = [f for f in refs | shell if not os.path.exists(os.path.join(ROOT, f))]
        assert not missing, f'brakujące pliki: {missing}'
        not_cached = [f for f in refs if f not in shell]
        assert not not_cached, f'pliki niezapisywane do pracy offline: {not_cached}'
        abs_paths = re.findall(r'(?:href|src)="/', html)
        assert not abs_paths, 'ścieżki bezwzględne zepsują GitHub Pages'
        return f'{len(refs)} odwołań, wszystkie pliki są i działają offline'
    record('PWA', 'wszystkie pliki istnieją i są w pamięci offline', files_ok)

    # ---------- Offline + aktualizacja ----------
    def offline_and_update():
        copy = os.path.join(WORK, 'site')
        shutil.copytree(ROOT, copy, ignore=shutil.ignore_patterns('tests', '.git'))
        s2 = serve(copy, 8791)
        U = 'http://localhost:8791/'
        browser = p.chromium.launch()
        try:
            ctx = browser.new_context(viewport={'width': 390, 'height': 844})
            ctx.route('https://**/*', lambda r: r.abort())
            page = ctx.new_page()
            page.goto(U)
            page.wait_for_function('navigator.serviceWorker && navigator.serviceWorker.controller === null || true')
            page.evaluate('navigator.serviceWorker.ready')
            page.reload(); page.wait_for_function('navigator.serviceWorker.controller !== null', timeout=10000)
            # zapisz produkt, potem offline
            page.evaluate("""async () => { await DB.put({id:'t1',name:'Offline test',score:8,buyAgain:'yes',comment:'',source:'manual',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}); }""")
            ctx.set_offline(True)
            page.reload(); page.wait_for_function('typeof items !== "undefined" && items.length === 1', timeout=10000)
            assert page.text_content('#list .item-name') == 'Offline test', 'lista offline'
            # ręczny kod offline → komunikat
            page.click('#btn-scan'); page.fill('#manual-code', '5901234123457'); page.click('#manual-form button')
            page.wait_for_selector('#view-edit.active', timeout=40000)
            notice = page.text_content('#edit-notice')
            assert 'Brak internetu' in notice, f'komunikat offline: {notice}'
            ctx.set_offline(False)
            # aktualizacja: nowa wersja na serwerze
            old = page.evaluate('APP_VERSION')
            for f, a, b in [('sw.js', "rater-v", "rater-vTEST-"), ('app.js', f"APP_VERSION = '{old}'", "APP_VERSION = '9.9.9'")]:
                path = os.path.join(copy, f); t = open(path, encoding='utf-8').read(); open(path, 'w', encoding='utf-8').write(t.replace(a, b, 1))
            versions = []
            for _ in range(4):
                page.goto(U); page.wait_for_function('typeof APP_VERSION !== "undefined"')
                page.wait_for_timeout(1200)
                versions.append(page.evaluate('APP_VERSION'))
                if versions[-1] == '9.9.9':
                    break
            assert versions[-1] == '9.9.9', f'nowa wersja nie dotarła: {versions}'
            assert page.evaluate('items.length') == 1, 'dane zachowane po aktualizacji'
            return f'offline działa; aktualizacja {old} → 9.9.9 po {len(versions)} otwarciu/otwarciach, dane zachowane'
        finally:
            browser.close(); s2.terminate()
    record('Offline', 'działa bez internetu; nowa wersja dociera, dane zostają', offline_and_update)

    # ---------- Wygląd: zrzuty ekranu jasny/ciemny ----------
    def screenshots():
        browser = p.chromium.launch()
        try:
            out = []
            for scheme in ['light', 'dark']:
                ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, color_scheme=scheme)
                page = ctx.new_page(); page.goto(URL)
                page.wait_for_function('typeof DB !== "undefined" && DB.db')
                page.evaluate("""async () => { const n=Date.now(); const L=[['Łosoś wędzony','Suempol',9,'yes'],['Jogurt naturalny','Piątnica',6,'maybe'],['Chipsy paprykowe',"Lay's",3,'no']];
                  for (const [i,[name,brand,score,b]] of L.entries()) await DB.put({id:'s'+i,name,brand,score,buyAgain:b,comment:'',source:'manual',createdAt:new Date(n-i*1000).toISOString(),updatedAt:new Date(n-i*1000).toISOString()});
                  await loadItems(); renderList(); }""")
                f = os.path.join(WORK, f'screen_{scheme}.png'); page.screenshot(path=f); out.append(f)
                errs = page.evaluate('[...document.querySelectorAll("*")].filter(e => { const s = getComputedStyle(e); return s.color === s.backgroundColor && e.textContent.trim() && e.children.length === 0 && s.backgroundColor !== "rgba(0, 0, 0, 0)"; }).length')
                assert errs == 0, f'{scheme}: niewidoczny tekst ({errs})'
                ctx.close()
            return ', '.join(out)
        finally:
            browser.close()
    record('Wygląd', 'tryb jasny i ciemny — tekst czytelny', screenshots)
    srv.terminate()

json.dump(results, open(os.environ.get('RESULTS', '/tmp/rater_device.json'), 'w'), ensure_ascii=False, indent=1)
bad = [r for r in results if r[2] != 'OK']
print(f'== Urządzenie (Chrome): {len(results) - len(bad)}/{len(results)} OK')
