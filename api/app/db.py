"""Database connection. DATABASE_URL comes from the environment (.env or docker compose)."""
from __future__ import annotations

import os
from functools import lru_cache

from sqlalchemy import create_engine
from sqlalchemy.engine import Engine

DEFAULT_URL = "postgresql+psycopg://aravis:aravis@localhost:5432/aravis"


@lru_cache
def engine() -> Engine:
    return create_engine(os.environ.get("DATABASE_URL", DEFAULT_URL), pool_pre_ping=True)
