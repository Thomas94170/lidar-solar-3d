# LiDAR Solar 3D

Visualiseur 3D interactif de nuages de points **IGN LiDAR HD** dans le navigateur, propulsé par **Three.js**, **TypeScript** et des **shaders GLSL custom**, accompagné d'un pipeline Python de préparation des dalles `.laz` / `.copc.laz`.

## Fonctionnalités

- **Rendu GPU haute performance** : chargement direct d'un format binaire `.bin` léger dans une `THREE.BufferGeometry` et rendu via `ShaderMaterial` GLSL (`point.vert.glsl` / `point.frag.glsl`).
- **Coloration dynamique** :
  - Par **classification ASPRS / IGN** : Bâtiments (`6`), Végétation haute (`5`), moyenne (`4`), basse (`3`), Sol (`2`), Eau (`9`) et Autres.
  - Par **altitude**.
- **Filtres temps réel (`lil-gui`)** :
  - Activation/désactivation individuelle des classes IGN.
  - Filtrage par altitude maximale (coupe verticale).
  - Réglage de la taille des points.
- **Navigation 3D fluide** : contrôles orbitaux amortis (`OrbitControls`), grille métrique de référence et HUD affichant le nombre de points, l'amplitude altimétrique et l'origine Lambert-93.
- **Pipeline de préparation Python (`data-prep/`)** :
  - Découpe d'une zone carrée (par défaut `300 m × 300 m`) depuis une dalle IGN `.copc.laz`.
  - Sous-échantillonnage configurable (par défaut `500 000` points).
  - Recentrage des coordonnées Lambert-93 en `Float64` vers `(0, 0, 0)` avant conversion `Float32` (évite le *jitter* WebGL) et conversion `Z-up` IGN → `Y-up` Three.js.

## Stack technique

- **Frontend** : Vite 6, TypeScript, Three.js, `lil-gui`, shaders GLSL
- **Data prep** : Python 3, `laspy`, `numpy`

## Démarrage rapide

```bash
npm install
npm run dev
```

Un échantillon (`public/sample.bin`) est déjà inclus pour tester immédiatement la scène 3D sans configuration supplémentaire.

### Build de production

```bash
npm run build
npm run preview
```

## Utiliser une vraie dalle LiDAR HD de l'IGN

1. Télécharge une dalle `.copc.laz` depuis [cartes.gouv.fr](https://cartes.gouv.fr/) (couche **LiDAR HD - Nuages de points classifiés**).
2. Installe les dépendances Python :
   ```bash
   python3 -m venv data-prep/.venv
   source data-prep/.venv/bin/activate
   pip install -r data-prep/requirements.txt
   ```
3. Génère le fichier binaire recentré :
   ```bash
   python data-prep/prepare_lidar.py chemin/vers/dalle.copc.laz -o public/sample.bin
   ```

## Format binaire `.bin` (`LIDR` v1)

Le script `prepare_lidar.py` exporte un fichier binaire *little-endian* composé d'un en-tête de 48 octets suivi des buffers GPU :

- **Header (48 octets)** : `magic` (`0x5244494C` / `"LIDR"`), `version` (`1`), `pointCount`, `minY`, `maxY`, `reserved`, `originX` (`float64`), `originY` (`float64`), `originZ` (`float64`).
- **Payload** :
  - `positions` : `N × 3 × float32` en repère Three.js (`Y-up`, Nord = `-Z`).
  - `classifications` : `N × uint8` (codes de classification ASPRS/IGN).

## Structure du projet

```text
├── data-prep/
│   ├── prepare_lidar.py     # Découpe, sous-échantillonnage et export .bin
│   ├── generate_sample.py   # Générateur d'échantillon synthétique
│   └── requirements.txt
├── public/
│   └── sample.bin           # Nuage de points prêt à l'emploi
├── src/
│   ├── shaders/
│   │   ├── point.vert.glsl
│   │   └── point.frag.glsl
│   ├── lidarLoader.ts       # Parseur binaire .bin -> BufferGeometry
│   ├── ui.ts                # Panneau de contrôles lil-gui
│   ├── main.ts              # Scène Three.js, caméra, contrôles et boucle de rendu
│   └── style.css
├── index.html
└── package.json
```
