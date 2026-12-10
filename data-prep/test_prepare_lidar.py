import struct
from pathlib import Path

import laspy
import numpy as np
from prepare_lidar import MAGIC, VERSION, prepare_lidar


def _write_synthetic_las(path: Path, xs: np.ndarray, ys: np.ndarray, zs: np.ndarray, classes: np.ndarray) -> None:
    header = laspy.LasHeader(point_format=6, version="1.4")
    header.offsets = np.array([663000.0, 6861000.0, 0.0])
    header.scales = np.array([0.001, 0.001, 0.001])

    las = laspy.LasData(header)
    las.x = xs
    las.y = ys
    las.z = zs
    las.classification = classes
    las.write(str(path))


def test_prepare_lidar_recenters_and_converts_z_up_to_y_up(tmp_path: Path) -> None:
    las_path = tmp_path / "input.las"
    bin_path = tmp_path / "output.bin"

    # 3 points dans la zone 100m x 100m centrée sur (663000, 6861000), 1 point hors zone
    xs = np.array([663000.0, 663010.0, 662995.0, 663500.0])
    ys = np.array([6861000.0, 6861020.0, 6860990.0, 6861000.0])
    zs = np.array([40.0, 55.0, 42.0, 50.0])
    classes = np.array([2, 6, 5, 6], dtype=np.uint8)

    _write_synthetic_las(las_path, xs, ys, zs, classes)

    prepare_lidar(
        input_path=las_path,
        output_path=bin_path,
        size_m=100.0,
        max_points=100,
        center_x=663000.0,
        center_y=6861000.0,
    )

    data = bin_path.read_bytes()
    magic, version, count, min_y, max_y, reserved, ox, oy, oz = struct.unpack("<IIIffIddd", data[:48])

    assert magic == MAGIC
    assert version == VERSION
    assert count == 3
    assert reserved == 0
    assert ox == 663000.0
    assert oy == 6861000.0
    assert oz == 40.0
    assert np.isclose(min_y, 0.0)
    assert np.isclose(max_y, 15.0)

    positions = np.frombuffer(data[48 : 48 + count * 12], dtype=np.float32).reshape(count, 3)
    out_classes = np.frombuffer(data[48 + count * 12 :], dtype=np.uint8)

    # Point 1 : X_ign=663010 (+10), Y_ign=6861020 (Nord -> Z_three=-20), Z_ign=55 (Y_three=15)
    assert np.allclose(positions[1], [10.0, 15.0, -20.0], atol=1e-2)
    assert list(out_classes) == [2, 6, 5]


def test_prepare_lidar_subsamples_to_max_points(tmp_path: Path) -> None:
    las_path = tmp_path / "dense.las"
    bin_path = tmp_path / "subsampled.bin"

    rng = np.random.default_rng(0)
    n = 200
    xs = 663000.0 + rng.uniform(-50.0, 50.0, size=n)
    ys = 6861000.0 + rng.uniform(-50.0, 50.0, size=n)
    zs = 30.0 + rng.uniform(0.0, 20.0, size=n)
    classes = np.full(n, 6, dtype=np.uint8)

    _write_synthetic_las(las_path, xs, ys, zs, classes)

    prepare_lidar(
        input_path=las_path,
        output_path=bin_path,
        size_m=200.0,
        max_points=50,
        center_x=663000.0,
        center_y=6861000.0,
    )

    data = bin_path.read_bytes()
    _, _, count = struct.unpack("<III", data[:12])
    assert count == 50
    assert len(data) == 48 + 50 * 12 + 50
