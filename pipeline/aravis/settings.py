"""Paths and shared settings for the pipeline."""
from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # the repository root
CONFIG_FILE = ROOT / "config" / "area.json"
DATA_RAW = ROOT / "data" / "raw"  # downloads, never edited by hand
DATA_WORK = ROOT / "data" / "work"  # intermediate files
WEB_DATA = ROOT / "web" / "public" / "data"  # small files the viewer loads


def load_env(path: Path = ROOT / ".env") -> None:
    """Reads KEY=value lines from .env into the environment (existing variables win)."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip())


@dataclass(frozen=True)
class BBox:
    west: float
    south: float
    east: float
    north: float


def area() -> dict:
    return json.loads(CONFIG_FILE.read_text(encoding="utf-8"))


def bbox() -> BBox:
    b = area()["bbox_wgs84"]
    return BBox(b["west"], b["south"], b["east"], b["north"])


def user_agent() -> str:
    load_env()
    return os.environ.get("CAMPTOCAMP_USER_AGENT", "aravis3d/0.1 (personal project)")


def ensure_dirs() -> None:
    for d in (DATA_RAW, DATA_WORK, WEB_DATA):
        d.mkdir(parents=True, exist_ok=True)
