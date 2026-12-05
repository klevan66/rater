"""Uruchamia tests.js w Chromium (Playwright) na kilku szerokościach ekranu.
Użycie: python3 tests/run_chrome.py [katalog_aplikacji]"""
import json, os, subprocess, sys, time
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), '..'))
TESTS = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'tests.js'), encoding='utf-8').read()
PORT = 8781
server = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '-d', ROOT],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
summary = {}
try:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for width, height, label in [(390, 844, 'iPhone 15'), (320, 568, 'iPhone SE (mały)'), (768, 1024, 'iPad')]:
            ctx = browser.new_context(viewport={'width': width, 'height': height}, device_scale_factor=2,
                                      is_mobile=width < 700, has_touch=True)
            ctx.route('https://**/*', lambda r: r.abort())  # prawdziwa sieć wyłączona; tests.js ma atrapę
            page = ctx.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(f'http://localhost:{PORT}/')
            page.wait_for_function('typeof DB !== "undefined" && DB.db')
            page.add_script_tag(content=TESTS)
            res = page.evaluate('RaterTests.run()')
            summary[label] = {'results': res, 'pageErrors': errors}
            ctx.close()
        browser.close()
finally:
    server.terminate()

out = os.environ.get('RESULTS', '/tmp/rater_chrome.json')
json.dump(summary, open(out, 'w'), ensure_ascii=False, indent=1)
for label, s in summary.items():
    r = s['results']
    bad = [x for x in r if x['status'] != 'OK']
    print(f'== Chrome / {label}: {len(r) - len(bad)}/{len(r)} OK' + (f', błędy strony: {s["pageErrors"]}' if s['pageErrors'] else ''))
    for x in bad:
        print(f'   BŁĄD [{x["group"]}] {x["name"]}: {x["info"]}')
