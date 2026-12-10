# LiDAR Solar 3D — Analyseur Urbain & Potentiel Photovoltaïque

Mini jumeau numérique 3D basé sur les nuages de points **LiDAR HD de l'IGN** (Open Data), développé avec **Three.js**, **TypeScript**, **Shaders GLSL custom** et **Python (`laspy` / `numpy`)**.

L'outil permet d'explorer un quartier de 300 m × 300 m (~500 000 points), d'évaluer l'**indice de canopée** (lutte contre les îlots de chaleur urbains) et de simuler l'**ensoleillement des toitures** pour estimer le **potentiel photovoltaïque (kWc)**.

---

## Fonctionnalités

- **Navigation par adresse (France entière)** (`src/geocoding.ts`, `src/copcLoader.ts`) :
  - Recherche d'adresse avec autocomplétion via l'**API Adresse (BAN)** (coordonnées Lambert-93 directes).
  - Résolution de la dalle IGN via le flux **WFS Géoplateforme** (`IGNF_LIDAR-HD_METADONNEE:metadata`).
  - Streaming **COPC** (`copc` + `laz-perf` WASM) via HTTP Range Requests autour de l'adresse recherchée.
- **Rendu GPU haute performance (`BufferGeometry` + GLSL)** :
  - 500 000 points à 60 FPS via un format binaire léger (`.bin` 48 octets d'en-tête + `Float32Array` positions + `Uint8Array` classifications).
  - Taille adaptative à la distance, filtrage par classe IGN et coupe dynamique en altitude côté vertex shader.
  - 3 modes de coloration : **Classification IGN**, **Altitude**, **Potentiel Solaire** (avec légende dynamique).
- **Métriques Canopée & Occupation du sol (`src/metrics.ts`)** :
  - Calcul sur grille spatiale 2D (`2 m × 2 m`) pour éliminer le biais des retours multiples LiDAR dans le feuillage : **Indice Canopée (%)**, **Emprise Bâtie (%)**, **Végétation Totale (%)**, **Hauteur Max Bâti**.
- **Inspecteur 3D (`src/picker.ts`)** :
  - `THREE.Raycaster` filtré selon les classes visibles et la coupe en altitude, sans interférer avec `OrbitControls`.
  - Affiche la classe IGN, l'altitude IGN69 et les coordonnées **Lambert-93** réelles du point cliqué.
- **Simulation Solaire & Potentiel PV (`src/solar.ts`)** :
  - Position du soleil calculée selon l'**heure (6h–21h)** et le **mois (1–12)**, avec indicateur 3D dans la scène.
  - Estimation des **normales locales de toitures** (classe `6`) par différences finies sur grille `1,5 m × 1,5 m` (en filtrant les façades) et calcul temps réel de la surface favorable (`m²`) et de la puissance crête estimée (`kWc`).
- **Caméra & Ergonomie (`src/ui.ts`)** :
  - Presets de caméra fluides (**Vue générale**, **Vue zénithale 2D**, **Vue rasante toitures**).

---

## Architecture

```text
lidar-solar-3d/
├── data-prep/
│   ├── prepare_lidar.py      # Découpe .copc.laz IGN (300m×300m) → public/sample.bin
│   ├── prepare_tiles.py      # Découpe 1+ dalles en grille de tuiles (250m×250m) + manifest.json
│   ├── generate_sample.py    # Générateur d'échantillon synthétique (sans dépendance)
│   └── requirements.txt      # laspy[lazrs], numpy
├── src/
│   ├── main.ts               # Scène Three.js, OrbitControls, boucle de rendu, HUD
│   ├── tileManager.ts        # Streaming spatial (grille 3×3), cache LRU/.dispose(), Floating Origin
│   ├── lidarLoader.ts        # Lecture binaire directe → BufferGeometry
│   ├── metrics.ts            # Grille 2D canopée / emprise bâtie
│   ├── solar.ts              # Modèle solaire, normales toitures, calcul kWc
│   ├── picker.ts             # Raycaster filtré + marqueur 3D + coords Lambert-93
│   ├── ui.ts                 # Panneau lil-gui (rendu, soleil, caméra, classes)
│   └── shaders/
│       ├── point.vert.glsl   # Taille adaptative, filtrage GPU, attributs aClassification/aNormal
│       └── point.frag.glsl   # Coloration IGN / Altitude / Heatmap Solaire
└── public/
    └── sample.bin            # Extrait binaire prêt à l'emploi
```

---

## Choix techniques clés

1. **Recentrage `Float64 → Float32` contre le jitter WebGL** :
   Les coordonnées Lambert-93 (~`663 000 m`, ~`6 861 000 m`) dépassent la précision `Float32` des GPU et provoquent un tremblement de la caméra. `prepare_lidar.py` soustrait le centre de la dalle en `Float64` avant de convertir en `Float32` (avec conversion `Z-up` IGN → `Y-up` Three.js, Nord = `-Z`). L'origine Lambert-93 est conservée dans l'en-tête pour restituer les vraies coordonnées lors du `Raycaster`.
2. **Grille 2D plutôt que comptage brut de points** :
   Un arbre génère beaucoup plus de retours LiDAR qu'une toiture lisse de même surface. L'agrégation sur grille (`2 m` pour la canopée, `1,5 m` pour les normales de toits) garantit des métriques surfaciques (`m²`, `%`) représentatives.

---

## Démarrage rapide

```bash
npm install
npm run dev
```

### Préparer une vraie dalle LiDAR HD de l'IGN

1. Télécharge une dalle `.copc.laz` sur [cartes.gouv.fr](https://cartes.gouv.fr/) (*Nuages de points LiDAR HD*).
2. Prépare l'environnement Python et convertis la dalle :
   ```bash
   python3 -m venv data-prep/.venv
   source data-prep/.venv/bin/activate
   pip install -r data-prep/requirements.txt

   # Mode tuiles 1 km²+ (streaming dynamique + Floating Origin)
   python data-prep/prepare_tiles.py chemin/vers/dalle*.copc.laz -o public/tiles

   # Ou mode extrait unique (300m x 300m)
   python data-prep/prepare_lidar.py chemin/vers/dalle.copc.laz -o public/sample.bin
   ```
