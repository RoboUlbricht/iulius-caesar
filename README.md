# Gaius Iulius Caesar – Bilingválne vydania s poznámkami

Projekt na prípravu, preklad, komentovanie a publikovanie latinských diel Gaia Iulia Caesara (napr. *Commentarii de bello Gallico*, *Commentarii de bello civili* a ďalších) do slovenčiny s podrobným historickým, geografickým a filologickým aparátom a statickým HTML výstupom pre **GitHub Pages**.

> [!NOTE]
> **Ako projekt vznikol:** Celý proces spolupráce človeka a AI – použité prompty, architektonické rozhodnutia, odchytávanie chýb na pilote a praktické skúsenosti – je krok za krokom zdokumentovaný v súbore **[ui-prompt.md](./ui-prompt.md)**.

---

## Štruktúra projektu

```text
iulius-caesar/
├── books/
│   ├── <dielo>/               # Jednotlivé diela (napr. bello-gallico, bello-civili)
│   │   ├── <N>.txt            # Normalizovaný latinský originál po kapitolách [1]..[N]
│   │   ├── sk-<N>.txt         # Slovenský preklad s rovnakými značkami kapitol
│   │   └── pozn-<N>.txt       # Podrobné poznámky ku kapitolám
│   └── pilot/                 # Skúšobné pilotné texty na ladenie postupov
├── src/
│   ├── assets/                # Šablóny a statické podklady pre generátor
│   │   ├── caesar.png         # Perokresba Caesara pre úvodnú stránku
│   │   ├── reader.js          # Prepínač vrstiev (LA / SK / Poznámky)
│   │   ├── style.css          # Štýly statického webu
│   │   └── templates/         # HTML šablóny (index.html, predhovor.html, book.html)
│   └── build-site.mjs         # Generátor statickej HTML stránky do docs/ (bez závislostí)
├── docs/                      # Vygenerovaný statický web pre GitHub Pages
│   ├── index.html
│   ├── predhovor.html         # Predhovor k vydaniu a motivácia projektu
│   ├── assets/                # Skopírované statické podklady (style.css, reader.js, caesar.png)
│   └── <dielo>/<N>.html
├── .agents/skills/            # Pracovné postupy (normalizácia, preklad, poznámky)
├── .env.example               # Vzor konfigurácie pre Gemini Batch API
├── package.json
└── ui-prompt.md               # Denník a metodika vývoja s AI
```

---

## Generovanie statického webu

Generátor nevyžaduje žiadne externé npm balíky (stačí Node.js 20+):

```bash
npm run build
```

Príkaz spracuje všetky knihy v priečinku `books/` a vygeneruje statický web do `docs/`. Na každej stránke knihy možno jednoduchými prepínačmi nezávisle zapínať alebo skrývať jednotlivé vrstvy (**Latinčina**, **Slovenčina**, **Poznámky**) pomocou CSS tried na `<body>` (`hide-la`, `hide-sk`, `hide-notes`) so zapamätaním voľby v `localStorage`.

Voliteľné parametre generátora:
- `node src/build-site.mjs --only-translated` – vygeneruje iba knihy, ktoré už majú slovenský preklad.
- `node src/build-site.mjs --include-pilot` – zahrnie do výstupu aj skúšobný priečinok `books/pilot/`.

---

## Publikovanie na GitHub Pages

1. Nahrajte repozitár na GitHub (súbor `.gitignore` automaticky chráni váš lokálny `.env` kľúč aj dočasné `.state/` súbory).
2. V nastaveniach repozitára otvorte **Settings → Pages**.
3. V časti **Build and deployment** nastavte:
   - **Source:** `Deploy from a branch`
   - **Branch:** `main` (alebo `master`), priečinok **`/docs`**
4. Kliknite na **Save**.

---

## Spracovanie ďalších kníh (Gemini Batch API)

1. Skopírujte [`.env.example`](./.env.example) na `.env` a doplňte vlastný `GEMINI_API_KEY` (a prípadne `MODEL`).
2. Postup pre každú novú knihu pozostáva zo štyroch na seba nadväzujúcich krokov:
   - **Normalizácia vstupu** (`normalizuj-text`) – zjednotenie formátu kapitol `[1]`–`[N]`.
   - **Dávkový preklad** (`preloz-text`) – preklad po kapitolách s kontextovým prekrytím do `sk-<N>.txt`.
   - **Doplnenie poznámok** (`dopln-poznamky`) – generovanie poznámkového aparátu z páru originál + preklad do `pozn-<N>.txt`.
   - **Zostavenie webu** (`npm run build`) – vygenerovanie aktualizovaných HTML stránok do `docs/`.
