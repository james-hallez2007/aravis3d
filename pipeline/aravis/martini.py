"""Right-triangulated irregular network (RTIN) for a (2^k + 1) x (2^k + 1) height grid.

A Python port of the "Martini" algorithm (Vladimir Agafonkin, Mapbox, ISC licence): it keeps splitting
triangles where the surface departs from a straight interpolation by more than max_error metres,
so flat slopes use few triangles and cliffs keep many. Grid row 0 is the north edge.
"""
from __future__ import annotations

from functools import lru_cache

import numpy as np


@lru_cache(maxsize=4)
def _layout(grid_size: int) -> tuple[np.ndarray, int, int]:
    tile = grid_size - 1
    if tile & (tile - 1):
        raise ValueError("grid size must be 2^k + 1")
    num_triangles = tile * tile * 2 - 2
    num_parents = num_triangles - tile * tile
    coords = np.zeros((num_triangles, 4), dtype=np.int32)
    for i in range(num_triangles):
        tid = i + 2
        ax = ay = bx = by = cx = cy = 0
        if tid & 1:
            bx = by = cx = tile  # bottom-left triangle
        else:
            ax = ay = cy = tile  # top-right triangle
        tid >>= 1
        while tid > 1:
            mx, my = (ax + bx) >> 1, (ay + by) >> 1
            if tid & 1:  # left half
                bx, by = ax, ay
                ax, ay = cx, cy
            else:  # right half
                ax, ay = bx, by
                bx, by = cx, cy
            cx, cy = mx, my
            tid >>= 1
        coords[i] = (ax, ay, bx, by)
    return coords, num_triangles, num_parents


@lru_cache(maxsize=4)
def _levels(grid_size: int) -> list[tuple[np.ndarray, ...]]:
    """The triangle hierarchy grouped by depth, deepest first, as index arrays for vectorised passes."""
    coords, num_triangles, num_parents = _layout(grid_size)
    ax, ay, bx, by = (coords[:, k].astype(np.int64) for k in range(4))
    mx, my = (ax + bx) >> 1, (ay + by) >> 1
    cx, cy = mx + my - ay, my + ax - mx
    s = grid_size
    a, b, m = ay * s + ax, by * s + bx, my * s + mx
    left = ((ay + cy) >> 1) * s + ((ax + cx) >> 1)
    right = ((by + cy) >> 1) * s + ((bx + cx) >> 1)
    i = np.arange(num_triangles)
    depth = np.floor(np.log2(i + 2)).astype(int)
    groups = []
    for d in range(depth.max(), depth.min() - 1, -1):
        sel = depth == d
        parent = bool(i[sel][0] < num_parents)  # a whole depth is either all parents or all leaves
        groups.append((a[sel], b[sel], m[sel], left[sel] if parent else None, right[sel] if parent else None))
    return groups


def errors(heights: np.ndarray, init: np.ndarray | None = None) -> np.ndarray:
    """Per-vertex approximation error of the RTIN hierarchy (Martini's 'update' pass), vectorised by depth.

    `init` gives starting errors: np.inf on a vertex forces it (and everything it needs) into the mesh."""
    size = heights.shape[0]
    h = np.asarray(heights, dtype=np.float64).ravel()
    err = np.zeros(size * size) if init is None else np.asarray(init, dtype=np.float64).ravel().copy()
    for a, b, m, left, right in _levels(size):
        e = np.abs((h[a] + h[b]) * 0.5 - h[m])
        if left is not None:
            e = np.maximum(e, np.maximum(err[left], err[right]))
        np.maximum.at(err, m, e)
    return err.reshape(size, size)


def errors_reference(heights: np.ndarray) -> np.ndarray:
    """Straight port of Martini's loop (slow): used by the tests to check the vectorised version."""
    size = heights.shape[0]
    coords, num_triangles, num_parents = _layout(size)
    h = heights.ravel().tolist()
    err = [0.0] * (size * size)
    for i in range(num_triangles - 1, -1, -1):
        ax, ay, bx, by = coords[i].tolist()
        mx, my = (ax + bx) >> 1, (ay + by) >> 1
        cx, cy = mx + my - ay, my + ax - mx
        middle = my * size + mx
        e = abs((h[ay * size + ax] + h[by * size + bx]) / 2 - h[middle])
        if e > err[middle]:
            err[middle] = e
        if i < num_parents:
            left = ((ay + cy) >> 1) * size + ((ax + cx) >> 1)
            right = ((by + cy) >> 1) * size + ((bx + cx) >> 1)
            m = max(err[left], err[right])
            if m > err[middle]:
                err[middle] = m
    return np.array(err, dtype=np.float64).reshape(size, size)


def mesh(heights: np.ndarray, max_error: float, err: np.ndarray | None = None) -> tuple[np.ndarray, np.ndarray]:
    """Vertices (n x 2 grid coordinates: column, row) and triangles (m x 3 vertex indices).

    Vertices are numbered in order of first use, as quantized-mesh index compression requires."""
    size = heights.shape[0]
    tile = size - 1
    e = (err if err is not None else errors(heights)).ravel().tolist()
    index = {}
    verts: list[tuple[int, int]] = []
    tris: list[tuple[int, int, int]] = []

    def vid(x: int, y: int) -> int:
        k = y * size + x
        v = index.get(k)
        if v is None:
            v = index[k] = len(verts)
            verts.append((x, y))
        return v

    stack = [(0, 0, tile, tile, tile, 0), (tile, tile, 0, 0, 0, tile)]
    while stack:
        ax, ay, bx, by, cx, cy = stack.pop()
        mx, my = (ax + bx) >> 1, (ay + by) >> 1
        if abs(ax - cx) + abs(ay - cy) > 1 and e[my * size + mx] > max_error:
            # push in reverse so the left child is processed first (same order as the recursive version)
            stack.append((bx, by, cx, cy, mx, my))
            stack.append((cx, cy, ax, ay, mx, my))
        else:
            tris.append((vid(ax, ay), vid(bx, by), vid(cx, cy)))
    return np.array(verts, dtype=np.int32), np.array(tris, dtype=np.int32)
