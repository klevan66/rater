"""Uruchamia tests.js w WebKit (silnik Safari) przez WebKitGTK WebDriver.
Wymaga: apt install webkit2gtk-driver xvfb; pip install selenium.
Użycie: python3 tests/run_webkit.py [katalog_aplikacji]"""
import json, os, subprocess, sys, time
from selenium import webdriver

ROOT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), '..'))
TESTS = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'tests.js'), encoding='utf-8').read()
PORT = 8782
xvfb = subprocess.Popen(['Xvfb', ':98', '-screen', '0', '420x900x24'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
os.environ['DISPLAY'] = ':98'
server = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '-d', ROOT],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)
opts = webdriver.WebKitGTKOptions()
opts.binary_location = '/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser'
opts.add_argument('--automation')
d = webdriver.WebKitGTK(options=opts)
try:
    d.set_window_size(390, 844)
    d.set_script_timeout(600)
    d.get(f'http://localhost:{PORT}/')
    for _ in range(50):
        if d.execute_script('return typeof DB !== "undefined" && !!DB.db'):
            break
        time.sleep(0.2)
    d.execute_script(TESTS)
    res = d.execute_async_script('const done = arguments[arguments.length - 1]; RaterTests.run().then(done, e => done([{group:"runner",name:"run",status:"BŁĄD",info:String(e)}]));')
    ua = d.execute_script('return navigator.userAgent')
finally:
    d.quit(); server.terminate(); xvfb.terminate()

out = os.environ.get('RESULTS', '/tmp/rater_webkit.json')
json.dump({'userAgent': ua, 'results': res}, open(out, 'w'), ensure_ascii=False, indent=1)
bad = [x for x in res if x['status'] != 'OK']
print(f'== WebKit (Safari) {ua.split("AppleWebKit/")[1].split(" ")[0]}: {len(res) - len(bad)}/{len(res)} OK')
for x in bad:
    print(f'   BŁĄD [{x["group"]}] {x["name"]}: {x["info"]}')
