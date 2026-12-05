# Rater

Osobista aplikacja do oceniania produktów: skanujesz kod kreskowy, oceniasz produkt od 1 do 10 i zapisujesz, czy kupiłbyś go ponownie.
Działa w przeglądarce i po dodaniu do ekranu początkowego iPhone'a (PWA), także bez internetu.

**Aplikacja:** https://klevan66.github.io/rater/

- Oceny są zapisane tylko w telefonie (IndexedDB). Nie ma ich w tym repozytorium.
- Dane produktów pochodzą z Open Food Facts, Open Beauty Facts i Open Products Facts (licencja ODbL).
- Skaner korzysta z biblioteki ZXing (Apache 2.0, zob. `ZXING-LICENSE.txt`).

Po zmianie plików zwiększ numer `CACHE` w `sw.js`, żeby telefony pobrały nową wersję.
