---
name: dopln-poznamky
description: >-
  Vygeneruje podrobné historické, geografické, reáliové a filologické poznámky
  k preloženej Caesarovej knihe (na základe páru `<originál>.txt` a `sk-<originál>.txt`)
  cez Gemini Batch API po tematických blokoch a uloží ich do `pozn-<originál>.txt`.
  Použi pri príkaze `/dopln-poznamky` alebo keď používateľ žiada doplniť poznámky k textu.
---

# Tvorba podrobných poznámok cez Gemini Batch API (`dopln-poznamky`)

Tento skill vytvára podrobný poznámkový aparát ku kapitolám Caesarových *Zápiskov* v súbore `pozn-<originál>.txt` (v rovnakom priečinku ako originál a slovenský preklad). Spracúva **súčasne latinský originál aj slovenský preklad** v blokoch kapitol (predvolene 10 kapitol na požiadavku), aby sa predišlo opakovaniu základných pojmov.

Používa skript [notes-batch.mjs](./scripts/notes-batch.mjs) a systémové inštrukcie [caesar-notes.md](./resources/caesar-notes.md).

## Predpoklady
- V rovnakom priečinku existuje normalizovaný latinský originál (`<originál>.txt`) aj hotový slovenský preklad (`sk-<originál>.txt`).
- V koreni projektu je súbor `.env` s `GEMINI_API_KEY` (a voliteľne `MODEL`).

---

## Postup pre agenta

### Fáza 1: Overenie vstupov a odoslanie dávky
1. *(Voliteľne)* skontroluj pripravenosť a počet blokov cez `--dry-run` (argument môže byť `<originál>.txt` aj `sk-<originál>.txt`):
   ```powershell
   node .agents/skills/dopln-poznamky/scripts/notes-batch.mjs submit "<cesta-k-suboru>" --dry-run
   ```
   Over, že `missingInSlovak` je prázdne.
2. Odošli dávku do Gemini Batch API:
   ```powershell
   node .agents/skills/dopln-poznamky/scripts/notes-batch.mjs submit "<cesta-k-suboru>"
   ```

### Fáza 2: Čakanie a overenie stavu raz za minútu
> [!IMPORTANT]
> Agent na čakanie **nikdy nepoužíva** shellový `sleep`. Použi nástroj `schedule`.

1. Hneď po odoslaní naplánuj 60-sekundový časovač cez `schedule`:
   - `DurationSeconds: 60`
   - `Prompt: "Skontroluj stav Gemini Batch poznámok pre <cesta-k-suboru>"`
   - Ukonči ťah.
2. Po prebudení spusti kontrolu stavu:
   ```powershell
   node .agents/skills/dopln-poznamky/scripts/notes-batch.mjs status "<cesta-k-suboru>"
   ```
   - Ak `isRunning === true`: znova naplánuj `schedule` na 60 sekúnd a čakaj.
   - Ak `isFailed === true`: nahlás chybu používateľovi a skonči.
   - Ak `isSuccess === true`: prejdi do Fázy 3.

*(Pre ručné spustenie mimo agenta možno v termináli použiť `node .agents/skills/dopln-poznamky/scripts/notes-batch.mjs run "<cesta-k-suboru>" --interval 60`.)*

### Fáza 3: Prevzatie, deduplikácia a kontrola `pozn-<originál>.txt`
1. Stiahni odpovede a zapíš `pozn-<originál>.txt`:
   ```powershell
   node .agents/skills/dopln-poznamky/scripts/notes-batch.mjs collect "<cesta-k-suboru>"
   ```
2. Skontroluj JSON výstup (`outputPath`, `chapterNotesCount`, `missingMarkers`, `duplicateHeadwords`, `failedCount`).
3. Otvor výsledný súbor `pozn-<originál>.txt` cez `read_file`:
   - Ak `duplicateHeadwords` hlási opakované základné definície naprieč viacerými blokmi (pri dlhých knihách), uprav duplicitné odrážky cez `edit_file` tak, aby plné vysvetlenie ostalo len pri prvom výskyte.
   - Skontroluj, či nie sú v texte zjavne neoverené údaje alebo chýbajúce kapitoly (`missingMarkers`).
4. Vypíš stručný report do chatu s klikateľným odkazom na `pozn-<originál>.txt`.
