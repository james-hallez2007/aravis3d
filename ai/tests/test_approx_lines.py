"""Tests for the approximate-line helpers, with a fake Claude client (no network, no key)."""
import importlib.util
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np

spec = importlib.util.spec_from_file_location("approx_lines", Path(__file__).resolve().parents[1] / "approx_lines.py")
al = importlib.util.module_from_spec(spec)
sys.modules["approx_lines"] = al  # dataclasses look the module up here
spec.loader.exec_module(al)


class FakeClient:
    def __init__(self, payload):
        self.payload, self.calls = payload, []
        self.messages = SimpleNamespace(create=self._create)

    def _create(self, **kwargs):
        self.calls.append(kwargs)
        return SimpleNamespace(content=[SimpleNamespace(type="tool_use", input=self.payload)])


def test_extract_landmarks_uses_forced_tool_call():
    payload = {"landmarks": [{"name": "La Clusaz", "kind": "start", "leg": "ascent"}]}
    client = FakeClient(payload)
    out = al.extract_landmarks(client, {"summit": "X", "title": "Y", "description": "Depuis La Clusaz..."})
    assert out == payload
    call = client.calls[0]
    assert call["model"] == al.MODEL and call["tool_choice"] == {"type": "tool", "name": "record_landmarks"}
    assert "Depuis La Clusaz" in call["messages"][0]["content"]


def test_matching_ignores_accents_and_articles():
    places = [al.Place("Tête Pelouse", 6.5, 45.95, "peak"), al.Place("Col des Annes", 6.48, 45.97, "saddle")]
    lms = [{"name": "la tete pelouse", "kind": "summit", "leg": "ascent"},
           {"name": "Col des Annes", "kind": "col", "leg": "ascent"},
           {"name": "Combe inconnue", "kind": "combe", "leg": "descent"}]
    m = al.match_landmarks(lms, places)
    assert [p.name if p else None for _, p in m] == ["Tête Pelouse", "Col des Annes", None]
    assert al.confidence(m) == "medium"


def test_least_cost_path_goes_round_a_cliff():
    slope = np.full((30, 30), 25.0)
    slope[10:20, 5:25] = 70.0  # a cliff band in the middle
    path = al.least_cost_path(al.slope_cost(slope), (2, 15), (27, 15))
    assert path[0] == (2, 15) and path[-1] == (27, 15)
    assert not any(10 <= r < 20 and 5 <= c < 25 for r, c in path)
