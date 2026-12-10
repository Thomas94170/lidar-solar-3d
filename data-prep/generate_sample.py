#!/usr/bin/env python3
"""
Génère un nuage de points LiDAR urbain synthétique au format .bin (sans dépendance externe)
pour tester immédiatement le visualiseur Three.js avant de télécharger une dalle IGN.

Classes IGN générées :
  2 : Sol (voirie + terrain légèrement vallonné)
  3 : Végétation basse (haies / pelouse)
  4 : Végétation moyenne (arbustes)
  5 : Végétation haute (arbres de parc et d'alignement)
  6 : Bâtiments (toits plats et toits à deux pans)
  9 : Eau (bassin / canal)
"""

import math
import random
import struct
from pathlib import Path

MAGIC = 0x5244494C  # "LIDR"
VERSION = 1


def generate_sample(output_path: Path, seed: int = 42) -> None:
    rng = random.Random(seed)
    points: list[tuple[float, float, float, int]] = []

    half = 150.0  # 300 m x 300 m

    def ground_height(x: float, z: float) -> float:
        return 1.2 * math.sin(x * 0.015) * math.cos(z * 0.015) + 1.2

    # 1. Sol (classe 2) — ~80 000 points
    for _ in range(80_000):
        x = rng.uniform(-half, half)
        z = rng.uniform(-half, half)
        # Canal d'eau au sud-est (classe 9)
        if 55.0 <= x <= 115.0 and 40.0 <= z <= 140.0:
            y = 0.3 + rng.gauss(0.0, 0.03)
            points.append((x, y, z, 9))
        else:
            y = ground_height(x, z) + rng.gauss(0.0, 0.06)
            points.append((x, y, z, 2))

    # 2. Bâtiments (classe 6) avec toits plats et toits en pente
    buildings = [
        # (cx, cz, width, depth, wall_h, ridge_h, orientation)
        (-75.0, -65.0, 38.0, 22.0, 12.0, 4.5, "x"),
        (-20.0, -70.0, 26.0, 30.0, 16.0, 0.0, "flat"),
        (45.0, -60.0, 44.0, 24.0, 10.5, 5.0, "z"),
        (-85.0, 15.0, 30.0, 42.0, 14.0, 4.0, "z"),
        (-15.0, 20.0, 34.0, 26.0, 18.5, 5.5, "x"),
        (55.0, -5.0, 28.0, 28.0, 22.0, 0.0, "flat"),
        (-65.0, 85.0, 46.0, 22.0, 11.0, 4.2, "x"),
        (5.0, 90.0, 32.0, 24.0, 13.5, 3.8, "x"),
    ]

    for cx, cz, w, d, wall_h, ridge_h, orient in buildings:
        base_y = ground_height(cx, cz)
        # Points de toiture (~8 000 par bâtiment)
        for _ in range(8_000):
            lx = rng.uniform(-w * 0.5, w * 0.5)
            lz = rng.uniform(-d * 0.5, d * 0.5)
            if orient == "x":
                slope = (1.0 - abs(lz) / (d * 0.5)) * ridge_h
            elif orient == "z":
                slope = (1.0 - abs(lx) / (w * 0.5)) * ridge_h
            else:
                slope = 0.0
            y = base_y + wall_h + slope + rng.gauss(0.0, 0.05)
            points.append((cx + lx, y, cz + lz, 6))

        # Quelques points sur les façades (~2 000 par bâtiment)
        for _ in range(2_000):
            side = rng.randint(0, 3)
            if side == 0:
                lx, lz = -w * 0.5, rng.uniform(-d * 0.5, d * 0.5)
            elif side == 1:
                lx, lz = w * 0.5, rng.uniform(-d * 0.5, d * 0.5)
            elif side == 2:
                lx, lz = rng.uniform(-w * 0.5, w * 0.5), -d * 0.5
            else:
                lx, lz = rng.uniform(-w * 0.5, w * 0.5), d * 0.5
            y = base_y + rng.uniform(0.3, wall_h)
            points.append((cx + lx, y, cz + lz, 6))

    # 3. Arbres (végétation haute classe 5, moyenne 4, basse 3)
    tree_centers = [
        (-45.0, -25.0, 7.5, 13.0),
        (-30.0, -15.0, 6.0, 10.5),
        (15.0, -25.0, 8.5, 15.0),
        (25.0, -10.0, 6.5, 11.5),
        (10.0, -95.0, 7.0, 12.5),
        (28.0, -98.0, 6.2, 11.0),
        (-110.0, -35.0, 8.0, 14.0),
        (-115.0, 45.0, 7.5, 13.5),
        (-35.0, 55.0, 6.8, 12.0),
        (28.0, 48.0, 8.2, 14.5),
        (36.0, 68.0, 6.0, 10.0),
        (105.0, -25.0, 7.8, 13.8),
        (115.0, -45.0, 6.5, 11.5),
        (100.0, -75.0, 7.2, 12.5),
    ]

    for tx, tz, radius, height in tree_centers:
        base_y = ground_height(tx, tz)
        crown_center_y = base_y + height * 0.62
        crown_ry = height * 0.38
        for _ in range(3_200):
            # Distribution sphérique dans le houppier
            u = rng.uniform(-1.0, 1.0)
            theta = rng.uniform(0.0, 2.0 * math.pi)
            r_scale = rng.random() ** (1.0 / 3.0)
            s = math.sqrt(max(0.0, 1.0 - u * u))
            px = tx + radius * r_scale * s * math.cos(theta)
            pz = tz + radius * r_scale * s * math.sin(theta)
            py = crown_center_y + crown_ry * r_scale * u + rng.gauss(0.0, 0.15)
            rel_h = py - base_y
            cls = 5 if rel_h > 5.0 else (4 if rel_h > 1.8 else 3)
            points.append((px, py, pz, cls))

    # Végétation basse / haies (classe 3 & 4)
    for _ in range(12_000):
        x = rng.uniform(-45.0, 40.0)
        z = rng.uniform(-40.0, 10.0)
        base_y = ground_height(x, z)
        h = rng.uniform(0.3, 2.2)
        cls = 3 if h < 1.0 else 4
        points.append((x, base_y + h, z, cls))

    point_count = len(points)
    min_y = min(p[1] for p in points)
    max_y = max(p[1] for p in points)

    # Coordonnées Lambert-93 fictives (type Paris) pour illustrer l'origine stockée
    origin_x = 652000.0
    origin_y = 6862000.0
    origin_z = 35.0

    output_path.parent.mkdir(parents=True, exist_ok=True)
    header = struct.pack(
        "<IIIffIddd",
        MAGIC,
        VERSION,
        point_count,
        min_y,
        max_y,
        0,
        origin_x,
        origin_y,
        origin_z,
    )

    pos_buf = bytearray(point_count * 12)
    cls_buf = bytearray(point_count)
    for i, (px, py, pz, cls) in enumerate(points):
        struct.pack_into("<fff", pos_buf, i * 12, px, py, pz)
        cls_buf[i] = cls

    with open(output_path, "wb") as f:
        f.write(header)
        f.write(pos_buf)
        f.write(cls_buf)

    size_mb = output_path.stat().st_size / (1024 * 1024)
    print(f"Échantillon synthétique généré : {output_path} ({point_count:,} points, {size_mb:.2f} Mo)")


if __name__ == "__main__":
    out = Path(__file__).resolve().parent.parent / "public" / "sample.bin"
    generate_sample(out)
