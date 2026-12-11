# LiDAR Solar 3D — Analyseur Urbain, Potentiel Photovoltaïque & Assistant IA

Jumeau numérique 3D basé sur les nuages de points **LiDAR HD de l'IGN** (Open Data), développé avec **Three.js**, **TypeScript**, **Shaders GLSL custom**, **Web Workers**, **Cloudflare Workers (Groq)** et **Python (`laspy` / `numpy`)**.

Démo en ligne : **https://thomas94170.github.io/lidar-solar-3d/**

---

## Fonctionnalités

- **Navigation partout en France (Streaming COPC + Web Worker)** (`src/geocoding.ts`, `src/copcLoader.ts`, `src/copcTileManager.ts`, `src/workers/copcWorker.ts`) :
  - Recherche d'adresse avec autocomplétion via `data.geopf.fr/geocodage/search` (coordonnées Lambert-93 directes).
  - Résolution des dalles IGN via **WFS Géoplateforme** (`IGNF_LIDAR-HD_METADONNEE:metadata`, gestion des frontières 1 km × 1 km).
  - Streaming **COPC** (`copc` + `laz-perf` WASM) par tuiles de `200 m × 200 m` dans un **Web Worker** (transfert `Transferable` zero-copy), annulation **`AbortController`**, **Floating Origin** (> 400 m) et stabilisation `350 ms` avant chargement.
- **Rendu GPU haute performance (`BufferGeometry` + GLSL)** :
  - Taille adaptative à la distance, filtrage par classe IGN et coupe dynamique en altitude min/max (`uMinHeightFilter` / `uMaxHeightFilter`).
  - 3 modes de coloration : **Classification IGN**, **Altitude**, **Potentiel Solaire** (avec légende dynamique).
- **Métriques Canopée & Occupation du sol (`src/metrics.ts`)** :
  - Grille spatiale 2D (`2 m × 2 m`) éliminant le biais multi-retours LiDAR : **Indice Canopée (%)**, **Emprise Bâtie (%)**, **Végétation Totale (%)**, **Hauteur Max Bâti**.
- **Simulation Solaire réaliste (`src/solar.ts`)** :
  - Latitude dynamique (`lambert93ToLatitudeDeg`), normales locales de toitures (`1,5 m × 1,5 m`), **ombres portées** des bâtiments (classe `6`) et grands arbres (classe `5`), estimation **kWc** et productible annuel **MWh/an**.
- **Mini-carte 2D synchronisée (`src/minimap.ts`)** :
  - Fond OpenStreetMap projeté depuis Lambert-93 → WGS84, emprise des tuiles actives, réticule caméra et clic-pour-naviguer.
- **Partage, Favoris & Export** (`src/viewState.ts`, `src/savedViews.ts`) :
  - **Partager le lien** (`?x=...&y=...&hour=...&month=...&mode=...`), **Sauvegarder** en `localStorage` (plafond à **6 entrées** avec éviction des plus anciennes et déduplication `< 25 m`) et **Capture PNG**.
- **Assistant IA Solaire (Groq via Cloudflare Worker)** (`proxy/ign-cache-worker.ts`, `src/aiClient.ts`, `src/reportModal.ts`, `src/aiCommandParser.ts`) :
  - **Rapport IA en 1 clic** : synthèse client structurée (métriques + miniature 3D), copie texte et export **Imprimer / PDF** (`@media print`).
  - **Pilotage en langage naturel** : champ texte + bouton **Reset** pour filtrer la scène (ex. *« Bâtiments > 15 m en mode solaire »*), avec validation stricte (`sanitizeAiCommand`) et rejet des requêtes hors périmètre (`{}`).

---

## Architecture IA & Proxy-Cache (`proxy/ign-cache-worker.ts`)

L'application front (GitHub Pages) étant 100 % statique, l'IA et le cache anti-429 sont hébergés sur un **Cloudflare Worker** :

1. **Où tourne le LLM ?**
   - Les modèles tournent sur les serveurs **Groq** (`api.groq.com`). Le Worker joue le rôle de passerelle sécurisée : la clé `GROQ_API_KEY` est stockée en secret Cloudflare (jamais dans le JS front), avec un rate-limit par IP (`20 req/h`).
   - `resolveGroqTextModel` interroge `GET /openai/v1/models` pour sélectionner un modèle actif sur le compte (ex. `openai/gpt-oss-120b`), avec fallback automatique si le modèle vision est indisponible.
2. **Y a-t-il un RAG ?**
   - **Non** : tout le contexte utile est déjà calculé en temps réel côté navigateur (métriques JSON + capture JPEG) et injecté directement dans le prompt. Aucun serveur Python/BDD vectorielle n'est requis.
3. **Proxy-cache IGN anti-429** :
   - Met en cache sur le réseau Edge Cloudflare le géocodage (`1h`), le WFS (`24h`) et les blocs HTTP `Range` COPC (`7j`, stockés en statut `200` avec `X-Original-Status: 206` pour compatibilité Cache API).

---

## Arborescence

```text
lidar-solar-3d/
├── proxy/
│   ├── ign-cache-worker.ts   # Cloudflare Worker : proxy-cache IGN + relais Groq (/ai-report, /ai-command)
│   └── README.md             # Déploiement Wrangler & secrets
├── data-prep/
│   ├── prepare_lidar.py      # Découpe .copc.laz IGN (300m×300m) → public/sample.bin
│   ├── prepare_tiles.py      # Découpe 1+ dalles en grille de tuiles (250m×250m) + manifest.json
│   └── generate_sample.py    # Générateur d'échantillon synthétique
├── src/
│   ├── main.ts               # Scène Three.js, OrbitControls, boucle de rendu, HUD
│   ├── workers/copcWorker.ts # Web Worker décodage COPC + grilles + transfert zero-copy
│   ├── copcTileManager.ts    # Streaming COPC 200m×200m + Floating Origin
│   ├── tileManager.ts        # Streaming tuiles locales .bin + Floating Origin
│   ├── aiClient.ts           # Client front /ai-report & /ai-command
│   ├── aiCommandParser.ts    # Validation/bornage strict des commandes JSON LLM
│   ├── reportModal.ts        # Modale pré-étude IA (Markdown sécurisé + impression PDF)
│   ├── minimap.ts            # Mini-carte 2D OSM (Lambert-93 → WGS84)
│   ├── viewState.ts          # Deep-links URL partageables
│   ├── savedViews.ts         # Historique / Favoris (max 6 en localStorage)
│   ├── metrics.ts / solar.ts # Calculs grille 2D canopée, ombres portées, kWc & MWh/an
│   └── shaders/              # point.vert.glsl & point.frag.glsl
├── e2e/viewer.spec.ts        # Suite E2E Playwright WebGL
└── public/                   # sample.bin & laz-perf.wasm
```

---

## Démarrage rapide & Commandes

```bash
npm install
npm run dev          # Serveur Vite local
npm run typecheck    # Vérification TypeScript
npm test             # Tests unitaires/intégration Vitest (13 suites, 46 tests)
npm run test:e2e     # Tests E2E WebGL Playwright (6 tests)
npm run build        # Build production (avec GITHUB_PAGES=true ou VITE_IGN_PROXY_URL=...)
```

Voir [docs/DOCUMENTATION.md](docs/DOCUMENTATION.md) pour le détail technique complet (format `.bin`, architecture Worker, pipeline Python et CI/CD).
