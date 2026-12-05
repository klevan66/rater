# Testy aplikacji Rater

| Plik | Co sprawdza |
|---|---|
| `tests.js` | 59 testów uruchamianych w przeglądarce, na stronie aplikacji: funkcje pomocnicze, wyszukiwanie w bazach Open*Facts (atrapa sieci), dodawanie, walidacja, edycja, usuwanie, lista (szukanie, filtry, sortowanie), bezpieczeństwo (XSS), kopia zapasowa, trwałość danych, wydajność (300 produktów), nawigacja, układ, dostępność |
| `run_chrome.py` | uruchamia `tests.js` w Chromium na trzech ekranach: iPhone 15, iPhone SE, iPad |
| `run_webkit.py` | uruchamia `tests.js` w WebKit, czyli silniku Safari z iPhone'a |
| `run_device.py` | kamera (prawdziwe odczytywanie kodów EAN-13, EAN-8 i UPC-A ze sztucznej kamery), brak zgody na aparat, wyłączanie aparatu, tryb offline, aktualizacja do nowej wersji, manifest PWA i ikony, kompletność plików, tryb jasny i ciemny |

## Uruchomienie (Linux)

```bash
pip install playwright selenium python-barcode pillow
python3 -m playwright install chromium
sudo apt install webkit2gtk-driver xvfb ffmpeg

python3 tests/run_chrome.py
python3 tests/run_webkit.py
python3 tests/run_device.py
```

Szybki test na telefonie lub komputerze: otwórz aplikację, a w konsoli przeglądarki wklej zawartość `tests.js`
i wpisz `await RaterTests.run()`. **Uwaga:** testy kasują dane aplikacji w tej przeglądarce, więc najpierw zrób kopię zapasową.
