---
name: preloz-text
description: >-
  Preloží normalizovaný latinský text knihy po jednotlivých kapitolách do slovenčiny
  pomocou Gemini Batch API a uloží výsledok do `sk-<originál>.txt`. Odošle dávku,
  každú minútu overuje stav a po dokončení zapíše preklad. Použi pri príkaze
  `/preloz-text` alebo keď používateľ žiada preložiť súbor cez Batch API.
---

# Dávkový preklad knihy cez Gemini Batch API (`preloz-text`)

Tento skill zabezpečuje asynchrónny preklad normalizovaných latinských kníh (napr. `books/pilot/pilot.txt`, `books/bello-gallico/1.txt`) po jednotlivých kapitolách do slovenčiny pomocou **Gemini Batch API**. Výsledok ukladá do súboru `sk-<originál>.txt` v rovnakom priečinku pri zachovaní štruktúry kapitol `[1]`–`[N]`.

Používa skript [translate-batch.mjs](./scripts/translate-batch.mjs) a systémové inštrukcie [la-sk-translator.md](./resources/la-sk-translator.md).

## Predpoklady
- V koreni projektu existuje súbor `.env` s `GEMINI_API_KEY` (a voliteľne `MODEL`, napr. `gemini-4-hydrogen`).
- Vstupný súbor má čistú kapitolovú štruktúru (`# Nadpis`, `[1]`, text kapitoly pod značkou) – v prípade potreby ho najprv uprav cez skill `normalizuj-text`.

---

## Postup pre agenta

### Fáza 1: Náhľad a odoslanie dávky
1. *(Voliteľne pre kontrolu pred ostrým odoslaním)* spusti náhľad bez volania API:
   ```powershell
   node .agents/skills/preloz-text/scripts/translate-batch.mjs submit "<cesta-k-suboru>" --dry-run
   ```
2. Odošli prekladovú dávku (každá kapitola je samostatná požiadavka s okolitým kontextom):
   ```powershell
   node .agents/skills/preloz-text/scripts/translate-batch.mjs submit "<cesta-k-suboru>"
   ```
   Skript vytvorí stavový súbor v `.agents/skills/preloz-text/.state/` a vráti `batchId`, `stateFile` a `outputPath`.

### Fáza 2: Čakanie a overenie stavu raz za minútu
> [!IMPORTANT]
> Agent na čakanie **nikdy nepoužíva** shellový `sleep` ani blokujúci cyklus v termináli. Použi nástroj `schedule`.

1. Hneď po odoslaní dávky naplánuj 60-sekundový časovač cez `schedule`:
   - `DurationSeconds: 60`
   - `Prompt: "Skontroluj stav Gemini Batch prekladu pre <cesta-k-suboru>"`
   - Ukonči ťah (nevolaj ďalšie nástroje), aby systém po minúte prebudil konverzáciu.
2. Po prebudení spusti kontrolu stavu:
   ```powershell
   node .agents/skills/preloz-text/scripts/translate-batch.mjs status "<cesta-k-suboru>"
   ```
3. Vyhodnoť JSON odpoveď:
   - Ak `isRunning === true`: stručne informuj o stave (napr. `BATCH_STATE_RUNNING` / `BATCH_STATE_PENDING`), znova zavolaj `schedule` s `DurationSeconds: 60` a ukonči ťah.
   - Ak `isFailed === true`: nahlás chybu používateľovi (vrátane `batchId` a `state`) a skonči.
   - Ak `isSuccess === true`: pokračuj do Fázy 3.

*(Poznámka: Ak chce používateľ spustiť celý proces ručne jedným príkazom priamo vo vlastnom termináli mimo agenta, môže použiť `node .agents/skills/preloz-text/scripts/translate-batch.mjs run "<cesta-k-suboru>" --interval 60`.)*

### Fáza 3: Prevzatie výsledku, uloženie a kontrola
1. Stiahni odpovede a poskladaj cieľový súbor `sk-<originál>.txt`:
   ```powershell
   node .agents/skills/preloz-text/scripts/translate-batch.mjs collect "<cesta-k-suboru>"
   ```
2. Skontroluj JSON výstup (`outputPath`, `translatedCount`, `chapterCount`, `failedCount`, `failedKeys`).
3. Ak `failedCount === 0`, námatkovo otvor začiatok a koniec výsledného súboru `sk-<originál>.txt` cez `read_file` na overenie formátu (`# ...`, `[1]`...`[N]`).
4. Do chatu vypíš stručný report s klikateľným odkazom na výsledný súbor `sk-<originál>.txt` (a prípadne zoznam nepreložených kapitol, ak `failedCount > 0`).
