# Gaius Iulius Caesar – Zápisky o vojne v Galii (*Commentarii de bello Gallico*)

Bilingválne latinsko-slovenské vydanie Caesarových *Zápiskov o vojne v Galii* s podrobnými historickými, geografickými, reáliovými a filologickými poznámkami a statickým HTML výstupom pre **GitHub Pages**.

---

## Štruktúra projektu

```text
iulius-caesar/
├── books/
│   ├── bello-gallico/
│   │   ├── 1.txt .. 8.txt      # Normalizovaný latinský originál po kapitolách [1]..[N]
│   │   ├── sk-1.txt           # Slovenský preklad (rovnaké kapitolové značky)
│   │   └── pozn-1.txt         # Podrobné poznámky ku kapitolám
│   └── pilot/                 # Skúšobný pilotný súbor (1.–5. kapitola 1. knihy)
│       ├── pilot.txt
│       ├── sk-pilot.txt
│       └── pozn-pilot.txt
├── src/
│   └── build-site.mjs         # Generátor statickej HTML stránky do docs/ (bez závislostí)
├── docs/                      # Hotový statický web pre GitHub Pages
│   ├── index.html
│   ├── assets/style.css
│   └── bello-gallico/1.html .. 8.html
├── .agents/skills/            # Lokálne pracovné postupy (normalizácia, preklad, poznámky)
├── .env.example               # Vzor konfigurácie pre Gemini Batch API
└── package.json
```

---

## Generovanie statického webu

Generátor nevyžaduje žiadne externé npm balíky (stačí Node.js 20+):

```bash
npm run build
```

Príkaz vygeneruje kompletný web do priečinka `docs/`:
- na každej knihe (`docs/bello-gallico/1.html` až `8.html`) umožňuje prepínať viditeľnosť **Latinčiny**, **Slovenčiny** a **Poznámok** priamo pomocou CSS tried na `<body>` (`hide-la`, `hide-sk`, `hide-notes`) so zapamätaním voľby v `localStorage`.

Voliteľné parametre generátora:
- `node src/build-site.mjs --only-translated` – vygeneruje iba knihy, ktoré už majú slovenský preklad.
- `node src/build-site.mjs --include-pilot` – zahrnie aj ukážkovú knihu z priečinka `books/pilot/`.

---

## Publikovanie na GitHub Pages

1. Nahrajte repozitár na GitHub (súbor `.gitignore` automaticky chráni váš lokálny `.env` kľúč aj dočasné `.state/` súbory).
2. V nastaveniach repozitára otvorte **Settings → Pages**.
3. V časti **Build and deployment** nastavte:
   - **Source:** `Deploy from a branch`
   - **Branch:** `main` (alebo `master`), priečinok **`/docs`**
4. Kliknite na **Save**. Po chvíli bude stránka dostupná na vašej adrese `https://<pouzivatel>.github.io/<nazov-repozitara>/`.

---

## Lokálne spúšťanie Gemini Batch API (preklad a poznámky)

Ak chcete preložiť ďalšie knihy (`2.txt` – `8.txt`), skopírujte `.env.example` na `.env` a doplňte svoj `GEMINI_API_KEY`:

```env
GEMINI_API_KEY=vas_api_kluc
MODEL=gemini-4-hydrogen
```
