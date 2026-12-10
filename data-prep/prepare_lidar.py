#!/usr/bin/env python3
"""
Prépare une dalle LiDAR HD de l'IGN (.laz / .copc.laz) pour Three.js :
1. Découpe une zone carrée de taille donnée (par défaut 300 m x 300 m) autour du centre (ou d'un point donné).
2. Sous-échantillonne à max_points (par défaut 500 000 points) pour garder 60 FPS en WebGL.
3. Recentre les coordonnées en Float64 sur (0, 0, 0) avant conversion Float32
   (évite le jittering WebGL sur les coordonnées Lambert-93) et convertit Z-up -> Y-up.
4. Exporte un fichier binaire .bin léger lisible directement par BufferGeometry.

Format .bin (little-endian) :
  Header (48 octets) :
    - magic (uint32)       : 0x5244494C ("LIDR")
    - version (uint32)     : 1
    - pointCount (uint32)  : N
    - minY (float32)       : altitude locale min
    - maxY (float32)       : altitude locale max
    - reserved (uint32)    : 0
    - originX (float64)    : X Lambert-93 du centre
    - originY (float64)    : Y Lambert-93 du centre
    - originZ (float64)    : Z Lambert-93 min (sol de référence)
  Payload :
    - positions (N * 3 * float32) : [x, y, z, ...] en repère Three.js (Y-up, Nord = -Z)
    - classifications (N * uint8) : classes ASPRS/IGN (2=Sol, 3/4/5=Végétation, 6=Bâtiment, 9=Eau)
"""

import argparse
import struct
from pathlib import Path

import laspy
import numpy as np

MAGIC = 0x5244494C  # "LIDR" en little-endian
VERSION = 1


def prepare_lidar(
    input_path: Path,
    output_path: Path,
    size_m: float = 300.0,
    max_points: int = 500_000,
    center_x: float | None = None,
    center_y: float | None = None,
    seed: int = 42,
) -> None:
    print(f"Lecture de {input_path} ...")
    las = laspy.read(str(input_path))

    # Coordonnées en Float64 pour préserver la précision métrique Lambert-93
    x = np.asarray(las.x, dtype=np.float64)
    y = np.asarray(las.y, dtype=np.float64)
    z = np.asarray(las.z, dtype=np.float64)
    classification = np.asarray(las.classification, dtype=np.uint8)

    if center_x is None:
        center_x = 0.5 * (x.min() + x.max())
    if center_y is None:
        center_y = 0.5 * (y.min() + y.max())

    half = size_m * 0.5
    mask = (
        (x >= center_x - half)
        & (x <= center_x + half)
        & (y >= center_y - half)
        & (y <= center_y + half)
    )

    x = x[mask]
    y = y[mask]
    z = z[mask]
    classification = classification[mask]

    total_cropped = len(x)
    if total_cropped == 0:
        raise ValueError(
            f"Aucun point trouvé dans la zone {size_m}m x {size_m}m "
            f"centrée sur ({center_x:.1f}, {center_y:.1f})."
        )

    print(f"Points dans la zone {size_m}m x {size_m}m : {total_cropped:,}")

    if total_cropped > max_points:
        rng = np.random.default_rng(seed)
        indices = rng.choice(total_cropped, size=max_points, replace=False)
        indices.sort()
        x = x[indices]
        y = y[indices]
        z = z[indices]
        classification = classification[indices]
        print(f"Sous-échantillonnage à {max_points:,} points.")

    # Recentrage en Float64 avant conversion Float32
    # Convention Three.js (right-handed, Y-up) :
    #   X_three =  (X_ign - center_x)   [Est]
    #   Y_three =  (Z_ign - min_z)      [Altitude]
    #   Z_three = -(Y_ign - center_y)   [Nord = -Z]
    min_z = float(z.min())
    local_x = (x - center_x).astype(np.float32)
    local_y = (z - min_z).astype(np.float32)
    local_z = (-(y - center_y)).astype(np.float32)

    positions = np.column_stack((local_x, local_y, local_z)).astype(np.float32)
    min_y_local = float(local_y.min())
    max_y_local = float(local_y.max())
    point_count = len(local_x)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    header = struct.pack(
        "<IIIffIddd",
        MAGIC,
        VERSION,
        point_count,
        min_y_local,
        max_y_local,
        0,
        float(center_x),
        float(center_y),
        min_z,
    )

    with open(output_path, "wb") as f:
        f.write(header)
        f.write(positions.tobytes())
        f.write(classification.tobytes())

    size_mb = output_path.stat().st_size / (1024 * 1024)
    print(f"Exporté : {output_path} ({point_count:,} points, {size_mb:.2f} Mo)")
    print(f"Altitude locale : {min_y_local:.2f} m -> {max_y_local:.2f} m")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Découpe et convertit un fichier LiDAR IGN (.laz/.copc.laz) en .bin pour Three.js."
    )
    parser.add_argument("input", type=Path, help="Chemin vers le fichier .laz ou .copc.laz")
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        default=Path("../public/sample.bin"),
        help="Chemin du fichier .bin de sortie (défaut: ../public/sample.bin)",
    )
    parser.add_argument(
        "--size",
        type=float,
        default=300.0,
        help="Taille du carré extrait en mètres (défaut: 300)",
    )
    parser.add_argument(
        "--max-points",
        type=int,
        default=500_000,
        help="Nombre maximum de points conservés (défaut: 500000)",
    )
    parser.add_argument("--center-x", type=float, default=None, help="Centre X Lambert-93 (optionnel)")
    parser.add_argument("--center-y", type=float, default=None, help="Centre Y Lambert-93 (optionnel)")

    args = parser.parse_args()
    prepare_lidar(
        input_path=args.input,
        output_path=args.output,
        size_m=args.size,
        max_points=args.max_points,
        center_x=args.center_x,
        center_y=args.center_y,
    )


if __name__ == "__main__":
    main()
