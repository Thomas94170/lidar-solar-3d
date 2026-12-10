#!/usr/bin/env python3
"""
Découpe une ou plusieurs dalles LiDAR HD IGN (.laz / .copc.laz) en une grille de tuiles .bin
(ex. 250 m x 250 m) accompagnée d'un fichier manifest.json pour le streaming spatial
et le Floating Origin dans Three.js.
"""

import argparse
import json
import struct
from pathlib import Path

import laspy
import numpy as np

MAGIC = 0x5244494C  # "LIDR"
VERSION = 1


def prepare_tiles(
    input_paths: list[Path],
    output_dir: Path,
    tile_size: float = 250.0,
    max_points_per_tile: int = 180_000,
    seed: int = 42,
) -> None:
    xs, ys, zs, clss = [], [], [], []
    for path in input_paths:
        print(f"Lecture de {path} ...")
        las = laspy.read(str(path))
        xs.append(np.asarray(las.x, dtype=np.float64))
        ys.append(np.asarray(las.y, dtype=np.float64))
        zs.append(np.asarray(las.z, dtype=np.float64))
        clss.append(np.asarray(las.classification, dtype=np.uint8))

    x = np.concatenate(xs)
    y = np.concatenate(ys)
    z = np.concatenate(zs)
    classification = np.concatenate(clss)

    total_points = len(x)
    print(f"Total points chargés : {total_points:,}")

    global_origin_x = float(0.5 * (x.min() + x.max()))
    global_origin_y = float(0.5 * (y.min() + y.max()))
    global_origin_z = float(z.min())

    # Coordonnées Three.js globales (en Float64 avant découpage par tuile)
    world_x = x - global_origin_x
    world_y = z - global_origin_z
    world_z = -(y - global_origin_y)

    global_min_y = float(world_y.min())
    global_max_y = float(world_y.max())

    ix_all = np.floor(world_x / tile_size).astype(np.int32)
    iz_all = np.floor(world_z / tile_size).astype(np.int32)

    # Regroupement rapide par clé entière (ix, iz)
    unique_keys, inverse = np.unique(
        np.column_stack((ix_all, iz_all)), axis=0, return_inverse=True
    )

    output_dir.mkdir(parents=True, exist_ok=True)
    # Nettoyage d'anciennes tuiles éventuelles
    for old_file in output_dir.glob("tile_*.bin"):
        old_file.unlink()

    rng = np.random.default_rng(seed)
    manifest_tiles = []
    total_exported_bytes = 0

    for k_idx, (ix, iz) in enumerate(unique_keys):
        mask = inverse == k_idx
        tx = world_x[mask]
        ty = world_y[mask]
        tz = world_z[mask]
        tcls = classification[mask]

        n_pts = len(tx)
        if n_pts < 50:
            continue

        if n_pts > max_points_per_tile:
            sel = rng.choice(n_pts, size=max_points_per_tile, replace=False)
            sel.sort()
            tx = tx[sel]
            ty = ty[sel]
            tz = tz[sel]
            tcls = tcls[sel]
            n_pts = max_points_per_tile

        center_x = float((int(ix) + 0.5) * tile_size)
        center_z = float((int(iz) + 0.5) * tile_size)

        # Coordonnées locales centrées sur la tuile -> précision Float32 optimale
        local_x = (tx - center_x).astype(np.float32)
        local_y = ty.astype(np.float32)
        local_z = (tz - center_z).astype(np.float32)

        positions = np.column_stack((local_x, local_y, local_z)).astype(np.float32)

        tile_origin_x = global_origin_x + center_x
        tile_origin_y = global_origin_y - center_z

        header = struct.pack(
            "<IIIffIddd",
            MAGIC,
            VERSION,
            n_pts,
            float(local_y.min()),
            float(local_y.max()),
            0,
            tile_origin_x,
            tile_origin_y,
            global_origin_z,
        )

        tile_id = f"tile_{int(ix)}_{int(iz)}"
        filename = f"{tile_id}.bin"
        tile_path = output_dir / filename
        with open(tile_path, "wb") as f:
            f.write(header)
            f.write(positions.tobytes())
            f.write(tcls.tobytes())

        total_exported_bytes += tile_path.stat().st_size
        manifest_tiles.append(
            {
                "id": tile_id,
                "ix": int(ix),
                "iz": int(iz),
                "centerX": center_x,
                "centerZ": center_z,
                "file": filename,
                "pointCount": int(n_pts),
            }
        )

    manifest = {
        "tileSize": tile_size,
        "globalOriginX": global_origin_x,
        "globalOriginY": global_origin_y,
        "globalOriginZ": global_origin_z,
        "minY": global_min_y,
        "maxY": global_max_y,
        "tiles": manifest_tiles,
    }

    manifest_path = output_dir / "manifest.json"
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)

    print(
        f"Généré {len(manifest_tiles)} tuiles ({tile_size:.0f}m x {tile_size:.0f}m) "
        f"dans {output_dir} ({total_exported_bytes / (1024 * 1024):.2f} Mo au total)"
    )


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Découpe des dalles LiDAR IGN (.laz/.copc.laz) en grille de tuiles .bin + manifest.json."
    )
    parser.add_argument("inputs", nargs="+", type=Path, help="Fichiers .laz / .copc.laz en entrée")
    parser.add_argument(
        "-o",
        "--output-dir",
        type=Path,
        default=Path("../public/tiles"),
        help="Dossier de sortie (défaut: ../public/tiles)",
    )
    parser.add_argument("--tile-size", type=float, default=250.0, help="Taille d'une tuile en mètres (défaut: 250)")
    parser.add_argument(
        "--max-points",
        type=int,
        default=180_000,
        help="Nombre max de points par tuile (défaut: 180000)",
    )

    args = parser.parse_args()
    prepare_tiles(
        input_paths=args.inputs,
        output_dir=args.output_dir,
        tile_size=args.tile_size,
        max_points_per_tile=args.max_points,
    )


if __name__ == "__main__":
    main()
