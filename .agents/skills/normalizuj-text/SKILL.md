---
name: normalizuj-text
description: >-
  Znormalizuje surové latinské textové súbory kníh do jednotného Markdown/kapitolového
  formátu podľa vzoru pilot.txt (H1 nadpis `# ...`, číslo kapitoly `[N]` na samostatnom
  riadku a text kapitoly bezprostredne pod ním). Použi pri príprave alebo kontrole
  vstupných súborov v `books/`.
---

# Normalizácia textových vstupov (`normalizuj-text`)

Tento skill prevádza surové latinské texty kníh (napr. `books/bello-gallico/1.txt`) do čistého štruktúrovaného formátu podľa vzoru [pilot.txt](../../../books/pilot/pilot.txt) pomocou bez-závislostného Node.js skriptu [normalize-text.mjs](./scripts/normalize-text.mjs).

## Cieľový formát

```markdown
# C. IVLI CAESARIS COMMENTARIORVM DE BELLO GALLICO LIBER PRIMVS

[1]
Gallia est omnis divisa in partes tres...

[2]
Apud Helvetios longe nobilissimus fuit...
```

Pravidlá formátu:
- Prvý riadok je hlavný nadpis knihy vo formáte `# <názov>`.
- Za nadpisom nasleduje prázdny riadok.
- Každá kapitola začína značkou `[N]` (príp. `[pr.]` / `[praef.]`) na **samostatnom riadku** a **hneď na ďalšom riadku** nasleduje text kapitoly (bez prázdneho riadku medzi `[N]` a textom).
- Medzi jednotlivými kapitolami je jeden prázdny riadok.
- Zachováva sa pôvodné zakončenie riadkov (`CRLF` alebo `LF`), kódovanie UTF-8 bez BOM a jeden prázdny koniec riadku na konci súboru.
- **Filologické hranaté zátvorky** vnútri viet (napr. `[et P.]`, `[eorum]`, `[Lucio]`, `[nocte intermissa]`) sa zámerne **neupravujú**.
- Skript je **idempotentný** – opätovné spustenie na už normalizovaný súbor nevykoná žiadnu zmenu (`"changed": false`).

---

## Postup

1. **Náhľad bez zápisu (`--dry-run`):**
   ```powershell
   node .agents/skills/normalizuj-text/scripts/normalize-text.mjs "<cesta-k-suboru>" --dry-run
   ```
   Skontroluj JSON výstup (`chapterCount`, `firstChapter`, `lastChapter`, `missingChapters`, `duplicateChapters`, `anomalies`).

2. **Normalizácia súboru na mieste (in-place):**
   ```powershell
   node .agents/skills/normalizuj-text/scripts/normalize-text.mjs "<cesta-k-suboru>"
   ```
   Alebo zápis do nového cieľového súboru bez zmeny vstupu:
   ```powershell
   node .agents/skills/normalizuj-text/scripts/normalize-text.mjs "<vstup>" --output "<vystup>"
   ```

3. **Overenie idempotencie a stavu (`--check`):**
   ```powershell
   node .agents/skills/normalizuj-text/scripts/normalize-text.mjs "<cesta-k-suboru>" --check
   ```
   - Vráti exit kód `0` a `"changed": false`, ak je súbor presne v cieľovom formáte.
   - Vráti exit kód `1` a `"changed": true`, ak súbor ešte potrebuje normalizáciu.

---

## Interpretácia JSON výstupu

- `changed`: či sa normalizovaný výstup líši od vstupného súboru.
- `written`: či skript skutočne zapísal zmenu na disk.
- `chapterCount`, `firstChapter`, `lastChapter`: počet kapitol a číselný rozsah.
- `missingChapters`: prípadné chýbajúce čísla kapitol v postupnosti (malo by byť `[]`).
- `duplicateChapters`: duplicitné značky kapitol (malo by byť `[]`).
- `anomalies`: zoznam nezrovnalostí (`no_chapters_found`, `empty_chapter`, `duplicate_chapter_first_at_line_...`). Ak nie je prázdny, je potrebné vstup skontrolovať ručne.
