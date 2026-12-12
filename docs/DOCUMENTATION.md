# Documentation Technique — LiDAR Solar 3D

Ce document récapitule l'ensemble des jalons mis en place sur le projet **LiDAR Solar 3D**, les outils utilisés et les raisons de chaque choix technique.

---

## Jalon 1 — Pipeline de préparation LiDAR (`data-prep/`)

### Rôle
Transformer des dalles **IGN LiDAR HD** (`.laz` / `.copc.laz`, coordonnées Lambert-93) en fichiers binaires `.bin` légers et directement consommables par WebGL / Three.js.

### Outils & fichiers
- **`data-prep/prepare_lidar.py`** (`laspy[lazrs]`, `numpy`) :
  - Découpe une zone carrée (par défaut `300 m × 300 m`) et sous-échantillonne si besoin (`max_points = 500 000`) pour conserver un rendu fluide en WebGL.
  - **Recentrage `Float64 → Float32` :** les coordonnées Lambert-93 (~663 000 m, ~6 861 000 m) dépassent la précision `Float32` des shaders WebGL et provoquent un tremblement (*jitter*) de la caméra. Le recentrage sur `(0, 0, 0)` est effectué en `Float64` avant la conversion en `Float32`.
  - **Conversion d'axes `Z-up IGN → Y-up Three.js` :**
    - `X_three = X_ign - center_x` (Est)
    - `Y_three = Z_ign - min_z` (Altitude)
    - `Z_three = -(Y_ign - center_y)` (Nord = `-Z`, indispensable pour orienter correctement les toitures et l'ensoleillement).
- **`data-prep/prepare_tiles.py` & `data-prep/generate_sample.py`** : préparation multi-tuiles et génération d'échantillon synthétique.

### Format binaire `.bin` (`LIDR` v1, *little-endian*)
- **Header (48 octets)** :
  - `magic` (`uint32`) : `0x5244494C` (`"LIDR"`)
  - `version` (`uint32`) : `1`
  - `pointCount` (`uint32`) : nombre de points `N`
  - `minY`, `maxY` (`float32`) : bornes d'altitude locale
  - `reserved` (`uint32`) : `0` (padding pour aligner `originX` sur 8 octets)
  - `originX`, `originY`, `originZ` (`float64`) : origine Lambert-93 conservée en double précision
- **Payload** :
  - `positions` : `N × 3 × float32`
  - `classifications` : `N × uint8` (codes ASPRS/IGN : `2` Sol, `3/4/5` Végétation, `6` Bâtiments, `9` Eau)

---

## Jalon 2 — Visualiseur 3D WebGL (`src/`)

### Outils & fichiers
- **Vite 6 + TypeScript (`strict: true`) + Three.js** :
  - **`src/lidarLoader.ts`** : parse le buffer `.bin` via `DataView` et construit directement une `THREE.BufferGeometry` (`position` + `aClassification`).
  - **`src/shaders/point.vert.glsl` & `src/shaders/point.frag.glsl`** : shaders GLSL custom pour colorer par classification IGN ou par altitude, filtrer les classes et couper par altitude maximale côté GPU.
  - **`src/ui.ts` (`lil-gui`)** : panneau de contrôles temps réel (`Contrôles LiDAR`).
  - **`src/main.ts` & `vite.config.ts`** : utilise `${import.meta.env.BASE_URL}` et `base: process.env.GITHUB_PAGES === 'true' ? '/lidar-solar-3d/' : '/'` pour fonctionner aussi bien en local (`/`) que sur GitHub Pages (`/lidar-solar-3d/`).

---

## Jalon 3 — Environnement de tests multi-niveaux

### 1. Tests Frontend (`Vitest` + `tsc`)
- **`package.json`** : scripts `typecheck` (`tsc --noEmit`), `test` (`vitest run`), `build` (`tsc && vite build`), `test:e2e` (`playwright test`).
- **`vitest.config.ts`** : isole les tests unitaires/intégration (`src/**/*.test.ts`) des tests E2E (`e2e/`).
- **`src/lidarLoader.test.ts` (6 tests)** : valide le parsing `LIDR` v1 sur `ArrayBuffer` simulé (`vi.stubGlobal('fetch', ...)`) et tous les cas d'erreur (HTTP 404, en-tête < 48 octets, `magic` invalide, version non supportée, fichier tronqué).
- **`src/integration.test.ts` (1 test)** : charge le vrai `public/sample.bin` avec `loadLidarBin` et vérifie le contrat Python → TypeScript (métadonnées finies, absence de `NaN`).
- **`src/shaders.test.ts` (3 tests)** : vérifie que les shaders GLSL déclarent bien tous les uniforms (`uPointSize`, `uPixelRatio`, `uMinY`, `uMaxY`, `uMaxHeightFilter`, `uClassVisibility`, `uColorMode`), l'attribut `aClassification` et `main()`.

### 2. Tests & Qualité Python (`pytest` + `ruff`)
- **`pyproject.toml`** : configure `pythonpath = ["data-prep"]` et `testpaths = ["data-prep"]`.
- **`data-prep/test_prepare_lidar.py` (2 tests)** : génère des fichiers `.las` synthétiques via `laspy` dans `tmp_path`, exécute `prepare_lidar`, et vérifie l'en-tête 48 octets, le recentrage, la conversion `Z-up → Y-up` et le sous-échantillonnage `max_points`.
- **`ruff`** : vérifie le style, le tri des imports (`I001`) et les permissions des scripts avec shebang (`EXE001`).

### 3. Tests E2E WebGL dans un navigateur réel (`Playwright`)
- **`playwright.config.ts` & `e2e/viewer.spec.ts` (1 test)** :
  - Lance `npm run preview -- --port 4173 --strictPort`.
  - Ouvre Chromium headless avec rendu WebGL logiciel (`--use-gl=angle --use-angle=swiftshader --enable-webgl`).
  - Vérifie l'affichage des statistiques (`pts`, `ha`), la visibilité et les dimensions du `<canvas>`, l'interaction avec `Contrôles LiDAR` (`Bâtiments (6)`) et l'absence totale d'erreurs console/JS/WebGL (détecte les erreurs de compilation GLSL que `vite build` ne voit pas).

---

## Jalon 4 — CI/CD GitHub Actions & Hygiène Git

- **`.github/workflows/ci.yml`** (sur `push` vers `main` et `pull_request`) :
  - Job `frontend` : `npm ci` → `npm run typecheck` → `npm test` → `npm run build`
  - Job `data-prep` : `pip install -r data-prep/requirements.txt pytest ruff` → `ruff check data-prep` → `pytest data-prep`
  - Job `e2e` : `npm ci` → `npx playwright install --with-deps chromium` → `npm run build` → `npm run test:e2e`
- **`.github/workflows/deploy.yml`** (sur `push` vers `main`) :
  - Build avec `GITHUB_PAGES: 'true'` et `VITE_IGN_PROXY_URL: ${{ vars.VITE_IGN_PROXY_URL }}` puis déploiement automatique de `dist/` sur **GitHub Pages**.
- **`.gitignore`** : exclut `node_modules/`, `dist/`, `data-prep/.venv/`, `public/tiles/`, `*.laz`, `*.las`, `.dev.vars`, `.env*`, `__pycache__/`, `.pytest_cache/`, `.ruff_cache/`, `test-results/`, `playwright-report/`, `.DS_Store`.

---

## Jalon 5 — Streaming COPC, Web Worker, Mini-carte 2D & Calcul Solaire Avancé

- **Web Worker & `AbortController`** (`src/workers/copcWorker.ts`, `src/copcWorkerClient.ts`, `src/copcTileManager.ts`) :
  - Déporte la décompression `laz-perf.wasm` et les grilles `2 m` / `1,5 m` hors du thread principal avec transfert `Transferable` zero-copy.
  - Annule les requêtes `Range` en vol dès qu'une nouvelle adresse est sélectionnée.
  - Déclenchement paresseux (`import('./copcTileManager')`) et stabilisation caméra `350 ms` avant chargement de nouvelles tuiles.
- **Calcul solaire réaliste** (`src/solar.ts`) :
  - Latitude calculée depuis Lambert-93 (`lambert93ToLatitudeDeg`), ray-marching d'ombres portées (bâtiments classe `6` + canopée classe `5`) sur 4 saisons × 5 heures → **MWh/an**.
- **Mini-carte 2D & Navigation** (`src/minimap.ts`, `src/viewState.ts`, `src/savedViews.ts`) :
  - Projection Lambert-93 → WGS84 sur tuiles OSM, deep-links URL (`?x=...&y=...&hour=...&month=...&mode=...`), favoris plafonnés à **6 entrées** en `localStorage` et export **Capture PNG**.

---

## Jalon 6 — Proxy-Cache Cloudflare Worker & Assistant IA Groq

- **Hébergement & Sécurité** (`proxy/ign-cache-worker.ts`) :
  - Le LLM tourne chez **Groq** (`api.groq.com`), appelé uniquement par le **Cloudflare Worker** (`GROQ_API_KEY` stockée en secret Cloudflare, jamais dans le bundle client).
  - Rate-limit par IP (`20 req/h` sur `/ai-*`) et cache Edge sur `/geocodage` (`1h`), `/wfs` (`24h`) et `/copc` (`7j`, réponses `206 Partial Content` stockées en `200` avec `X-Original-Status: 206`).
  - Sélection automatique du modèle disponible via `resolveGroqTextModel` (`GET /openai/v1/models`).
- **Fonctionnalités IA** (`src/aiClient.ts`, `src/reportModal.ts`, `src/aiCommandParser.ts`) :
  - **`POST /ai-report`** : génère une note de pré-étude client Markdown (affichée en modale avec copie et impression PDF `@media print`).
  - **`POST /ai-command`** : traduit une phrase en JSON strict (filtrage min/max `uMinHeightFilter` / `uMaxHeightFilter`, classes IGN, mode couleur, soleil, adresse), validé par `sanitizeAiCommand` et accompagné d'un bouton **Reset**. Les demandes hors périmètre retournent `{}`.
  - *Note architecture :* aucun RAG ni base vectorielle n'est nécessaire à ce stade car tout le contexte provient des métriques calculées en direct.
- **Consoles & Repères d'exploitation** :
  - **Dashboard Cloudflare** : [dash.cloudflare.com](https://dash.cloudflare.com) &rarr; *Workers & Pages* &rarr; `lidar-solar-ign-proxy` (URL de production : `https://lidar-solar-ign-proxy.lidar-solar-3d.workers.dev`).
  - **Console Groq** : [console.groq.com](https://console.groq.com) &rarr; gestion des clés API (`GROQ_API_KEY`) et suivi de l'usage/quotas.
  - **Variables GitHub Actions** : *Settings &rarr; Secrets and variables &rarr; Actions &rarr; Variables* &rarr; `VITE_IGN_PROXY_URL` pointant vers l'URL du Worker pour le build GitHub Pages.

---

## Commandes de vérification rapide

```bash
# Frontend
npm run typecheck
npm test
npm run build
npm run test:e2e

# Python (data-prep)
data-prep/.venv/bin/ruff check data-prep
data-prep/.venv/bin/pytest data-prep
```
