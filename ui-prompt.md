# Ako vznikol tento projekt (spolupráca človek + AI)

Tento projekt – bilingválna latinsko-slovenská edícia Caesarových *Zápiskov o vojne v Galii* (*Commentarii de bello Gallico*) s podrobnými poznámkami a statickým webom pre GitHub Pages – vznikol iteratívne v **Antigravity IDE** v režime **Orchestrator: Gemini 4 Neon High** v kombinácii s **Gemini Batch API** (model `gemini-4-hydrogen`) na samotné dávkové spracovanie textov.

Nižšie je stručný záznam toho, ako sme systém krok za krokom navrhli, otestovali na malom pilote a dotiahli do produkčnej podoby.

---

## Priebeh vývoja: Moje prompty → Čo urobil agent

### 1. Analýza vstupu a využitie skúseností z iných projektov
- **Môj prompt:** Ukázal som 1. knihu (`books/bello-gallico/1.txt`) a požiadal o návrh postupu pre kvalitný preklad s poznámkami s využitím skúseností z našich predošlých prekladových projektov (`jahresbericht-der-koniglich` a `foldtani-kozlony`).
- **Čo urobil agent:**
  - Prešiel štruktúru `1.txt` (54 kapitol, rukopisné vsuvky v `[...]`, drobné prepisové preklepy, špecifiká štýlu *commentarii* a nepriamej reči).
  - Načítal osvedčené vzory z našich predošlých projektov (oddelené systémové inštrukcie v `.md`, kontextové prekrytie okien pri dávkovaní, zachovanie dobových mier v texte a prevod až do poznámok, Gemini Batch API).
  - Navrhol 4-fázový postup a **odporučil začať na malom pilote** (prvých 5 kapitol), nie hneď na celej knihe.

### 2. Normalizácia vstupov podľa vlastného vzoru (`normalizuj-text`)
- **Moje prompty:** Upravil som prvých 5 kapitol do vzorového súboru `pilot.txt` (nadpis `# ...`, `[N]` na samostatnom riadku, text hneď pod ním) a zadal: *„Vytvor skill, ktorý pomocou Node.js skriptu znormalizuje textové vstupy podľa môjho vzoru.“* Následne som postupne spustil `/normalizuj-text` na knihy `2.txt` až `8.txt`.
- **Čo urobil agent:**
  - Vytvoril bez-závislostný skill `.agents/skills/normalizuj-text/` so skriptom `scripts/normalize-text.mjs` (podpora `--dry-run`, `--check`, `--output`, kontrola chýbajúcich a duplicitných kapitol, idempotencia, zachovanie filologických zátvoriek vnútri viet).
  - Znormalizoval `1.txt` a overil bajtovú zhodu s `pilot.txt` aj 100 % zachovanie obsahu oproti zálohe.
  - Pri behu na `2.txt` kontrola `--dry-run` automaticky zachytila chýbajúcu kapitolu `missingChapters: [32]`, pretože v surovom texte chýbala medzera (`[32]Ad haec Caesar respondit:`). Agent upravil regulárny výraz v `normalize-text.mjs` a úspešne znormalizoval všetkých 8 kníh (`1.txt` – `8.txt`, vrátane Hirtiovho predhovoru v 8. knihe).

### 3. Dávkový preklad po kapitolách (`preloz-text`)
- **Moje prompty:** *„Doplň skill na preklad. Cez Batch API preložiť súbor po jednotlivých kapitolách do `sk-originál.txt`. Odoslať podklady, čakať a overiť raz za minútu, či už to nie je hotové.“* Potom `/preloz-text` na `pilot.txt`.
- **Čo urobil agent:**
  - Vytvoril skill `.agents/skills/preloz-text/` (`SKILL.md`, systémové inštrukcie `resources/la-sk-translator.md` s ustáleným glosárom, `parser.mjs`, `prompt-builder.mjs`, `gemini-batch.mjs`, `translate-batch.mjs`).
  - Nastavil posielanie každej kapitoly ako samostatnej požiadavky s úryvkom predchádzajúcej a nasledujúcej kapitoly ako neprekladaným kontextom, načítanie `GEMINI_API_KEY` z `.env` a sledovanie stavu v `.state/`.
  - Spustil preklad `pilot.txt`, každú minútu overoval stav pomocou plánovaného časovača (`schedule` + `status`) a po dokončení uložil `sk-pilot.txt`.

### 4. Kontrola kvality a spresnenie pravidiel prekladu
- **Moje prompty:** *„Skontroluj kvalitu prekladu.“* → *„1. Upresni pravidlá prekladu. 2. Navrhni skill na poznámky (`pozn-originál.txt`).“* → *„1. Vyberme variant A. 2. Poznámky robme podrobné. 3. Áno, vyskúšaj opravený prekladač.“*
- **Čo urobil agent:**
  - Vetu po vete skontroloval `sk-pilot.txt` oproti latinčine a odhalil dva systémové problémy:
    1. **Seklúzia `[et P.]` v `[2]`** preložená ako *„Publia Marca Pisona“* (hoci konzul bol Marcus Pupius Piso),
    2. **Rozkolísaný slovesný čas** medzi `[3]`–`[4]` (minulý čas) a `[5]` (prítomný čas pri historickom prézente), plus drobnosti ako striedanie *rieky Rýna / Rýn*, *copiae* pri sťahovaní kmeňa a zápis čísel.
  - Doplnil tieto pravidlá do `la-sk-translator.md`, znova spustil preklad `pilot.txt` cez Batch API a overil, že nový `sk-pilot.txt` ich už presne dodržiava.

### 5. Skill na podrobné poznámky (`dopln-poznamky`) a test na pilote
- **Môj prompt:** Po schválení návrhu (Variant A – Batch API po tematických blokoch + podrobné poznámky) som zadal: *„Áno, otestuj to.“*
- **Čo urobil agent:**
  - Vytvoril skill `.agents/skills/dopln-poznamky/` (`resources/caesar-notes.md`, `parser.mjs`, `prompt-builder.mjs`, `gemini-batch.mjs`, `notes-batch.mjs`).
  - Skript spáruje latinský originál (`<originál>.txt`) aj slovenský preklad (`sk-<originál>.txt`) do blokov (predvolene 10 kapitol) a do ďalších blokov prenáša zoznam už vyskytujúcich sa pojmov, aby sa základné definície neopakovali.
  - Výsledok ukladá do `pozn-<originál>.txt` v 5 vrstvách (toponymia v trojici, miery/kalendár s prepočtami, reálie, historický kontext a Caesarova propaganda, textológia/seklúzie) so zákazom fabulácie a otvoreným priznaním neistoty (napr. *Noreia*).
  - Otestoval dávku na `pilot.txt` + `sk-pilot.txt` a vygeneroval `pozn-pilot.txt`.

### 6. Ostrý beh 1. knihy (`1.txt` → `sk-1.txt` + `pozn-1.txt`)
- **Môj prompt:** *„Spusti preklad `books/bello-gallico/1.txt` aj s doplnením poznámok.“*
- **Čo urobil agent:**
  - Odoslal a po minútových kontrolách pozbieral preklad celej 1. knihy (55 požiadaviek: nadpis + 54 kapitol) do `books/bello-gallico/sk-1.txt`.
  - Následne vygeneroval podrobné poznámky v 6 blokoch do `books/bello-gallico/pozn-1.txt`.
  - Prešiel celý `pozn-1.txt`, ručne zlúčil/odstránil 7 opakovaných hesiel naprieč blokmi (`duplicateHeadwords`), opravil 4 drobné preklepy a potvrdil 1 : 1 : 1 zhodu všetkých 54 kapitol medzi `1.txt`, `sk-1.txt` a `pozn-1.txt`.

### 7. Statický web pre GitHub Pages a upratanie štruktúry
- **Moje prompty:** Požiadal som o prípravu projektu pre GitHub a vygenerovanie statickej HTML stránky s minimálnym ovládaním (vypínanie latinčiny, slovenčiny a poznámok úpravou štýlu odstavca) pre GitHub Pages, a následne o presunutie pilotných súborov do samostatného priečinka `books/pilot/`.
- **Čo urobil agent:**
  - Vytvoril `.gitignore` (ochrana `.env` a dočasných `.state/` priečinkov), `package.json`, `README.md` a bez-závislostný generátor `src/build-site.mjs`, ktorý do `docs/` vygeneroval `index.html`, `.nojekyll`, `assets/style.css` a knihy `1.html` – `8.html` s prepínaním vrstiev cez CSS triedy na `<body>` (`hide-la`, `hide-sk`, `hide-notes`).
  - Pri overovaní HTML odhalil a opravil okrajový prípad vnoreného Markdownu (`**... *phalanga***`).
  - Presunul pilotné súbory do `books/pilot/`, aktualizoval odkazy v skilloch aj v `README.md` a pridal v `build-site.mjs` prepínač `--include-pilot`.

---

## Čo sa z tohto postupu dá naučiť

1. **Vždy ladiť na malom pilote:** 5 kapitol v `pilot.txt` okamžite odhalilo chýbajúcu disciplínu slovesného času aj problém s textologickými seklúziami `[...]` skôr, než sme minuli kredity na 54 kapitol (alebo celých 8 kníh).
2. **Rozdeliť prácu medzi skript a AI:** Mechanické veci (parsovanie kapitol, kontrola dier v číslovaní, skladanie súborov, zisťovanie duplicít, generovanie HTML) patria do deterministických Node.js skriptov bez závislostí; AI rieši samotný jazyk, kontext a odborný výklad.
3. **Jednotná kotva `[1]`–`[N]` naprieč súbormi:** Zachovanie rovnakých značiek v origináli (`1.txt`), preklade (`sk-1.txt`) aj poznámkach (`pozn-1.txt`) umožňuje bezchybné párovanie 1 : 1 : 1 v Batch API aj pri generovaní finálneho webu.
4. **Automatické stráženie chýb v dátach:** Jednoduchá kontrola postupnosti čísel kapitol (`missingChapters`) zachytila zlomenú značku `[32]Ad haec...` v surovom texte skôr, než by sa dve kapitoly zliali do jednej.
5. **Bezpečnosť a čisté oddelenie výstupu:** Od začiatku mať `.gitignore` pre `.env` a pracovné `.state/` súbory, aby bolo možné repozitár kedykoľvek bezpečne nahrať na GitHub a zapnúť GitHub Pages z priečinka `/docs`.
