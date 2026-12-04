"""Trip routes on real roads: the car's GPS track snapped to the road network with OSRM.

The car samples its position sparsely, so its track joined point to point cuts across corners and buildings.
OSRM's map matching (/match) finds the roads the points were driven on. When matching fails, OSRM's router
(/route) drives through a sample of the points instead. When both fail, the browser draws the GPS points.

The public demo server (router.project-osrm.org) asks for at most 1 request per second and light use, so
results are kept in memory and calls are spaced out. Set MOTTOKAR_ROUTER_URL to your own OSRM, or "off".
"""

from __future__ import annotations

import logging
import math
import os
import threading
import time
from collections import OrderedDict
from typing import Any, Dict, List, Optional, Tuple

import requests

log = logging.getLogger("roads")

URL = os.environ.get("MOTTOKAR_ROUTER_URL", "https://router.project-osrm.org").rstrip("/")
USER_AGENT = os.environ.get("MOTTOKAR_GEOCODER_UA", "Mottokar/1.0 (self-hosted car companion app)")
MIN_INTERVAL_S = 1.1
TIMEOUT_S = 8
MAX_MATCH = 100        # OSRM's default limit of points per /match
MAX_ROUTE = 25         # waypoints for the /route fallback
RADIUS_M = 25          # how far a GPS point may be from its road
MIN_STEP_M = 25        # closer points add nothing but noise
CACHE_SIZE = 300
# A road path much longer or shorter than the distance the car reported took a wrong turn somewhere.
KM_TOLERANCE = (0.6, 1.5)

Point = Dict[str, float]


def _metres(a: Point, b: Point) -> float:
    r = math.pi / 180
    dlat, dlon = (b["latitude"] - a["latitude"]) * r, (b["longitude"] - a["longitude"]) * r
    h = math.sin(dlat / 2) ** 2 + math.cos(a["latitude"] * r) * math.cos(b["latitude"] * r) * math.sin(dlon / 2) ** 2
    return 2 * 6_371_000 * math.asin(math.sqrt(h))


def _thin(points: List[Point], limit: int) -> List[Point]:
    """Drops points closer than MIN_STEP_M, then keeps at most `limit`, evenly spread, first and last kept."""
    out: List[Point] = []
    for p in points:
        if not out or _metres(out[-1], p) >= MIN_STEP_M:
            out.append(p)
    if points and out[-1] is not points[-1]:
        out[-1] = points[-1]
    if len(out) <= limit:
        return out
    step = (len(out) - 1) / (limit - 1)
    return [out[round(i * step)] for i in range(limit)]


def _length_km(line: List[Point]) -> float:
    return sum(_metres(a, b) for a, b in zip(line, line[1:])) / 1000


class Roads:
    def __init__(self):
        self.lock = threading.Lock()
        self.net = threading.Lock()
        self.next_at = 0.0
        self.cache: "OrderedDict[Tuple, Dict[str, Any]]" = OrderedDict()

    @property
    def enabled(self) -> bool:
        return URL.lower() != "off"

    def _get(self, service: str, pts: List[Point], extra: Dict[str, str]) -> Optional[Dict[str, Any]]:
        coords = ";".join(f"{p['longitude']:.6f},{p['latitude']:.6f}" for p in pts)
        with self.net:
            wait = self.next_at - time.time()
            if wait > 0:
                time.sleep(wait)
            try:
                r = requests.get(f"{URL}/{service}/v1/driving/{coords}",
                                 params={"overview": "full", "geometries": "geojson", **extra},
                                 headers={"User-Agent": USER_AGENT}, timeout=TIMEOUT_S)
                data = r.json()
            except (requests.RequestException, ValueError) as e:
                log.warning("Road %s failed: %s", service, e)
                return None
            finally:
                self.next_at = time.time() + MIN_INTERVAL_S
        return data if isinstance(data, dict) and data.get("code") == "Ok" else None

    def _match(self, pts: List[Point]) -> Optional[List[Point]]:
        data = self._get("match", pts, {"radiuses": ";".join([str(RADIUS_M)] * len(pts)), "gaps": "ignore", "tidy": "true"})
        if not data or not data.get("matchings"):
            return None
        line: List[Point] = []
        for m in data["matchings"]:
            line += [{"latitude": c[1], "longitude": c[0]} for c in m["geometry"]["coordinates"]]
        return line

    def _route(self, pts: List[Point]) -> Optional[List[Point]]:
        data = self._get("route", _thin(pts, MAX_ROUTE), {"continue_straight": "false"})
        if not data or not data.get("routes"):
            return None
        return [{"latitude": c[1], "longitude": c[0]} for c in data["routes"][0]["geometry"]["coordinates"]]

    def snap(self, key: Tuple, track: List[Point], km: Optional[float]) -> Dict[str, Any]:
        """{"points": [...], "source": "matched" | "routed" | "gps"}. "gps" is the car's own points."""
        gps = {"points": track, "source": "gps"}
        if not self.enabled or len(track) < 2:
            return gps
        with self.lock:
            if key in self.cache:
                self.cache.move_to_end(key)
                return self.cache[key]

        def plausible(line: Optional[List[Point]]) -> bool:
            if not line or len(line) < 2:
                return False
            if not km:
                return True
            ratio = _length_km(line) / km
            return KM_TOLERANCE[0] <= ratio <= KM_TOLERANCE[1]

        pts = _thin(track, MAX_MATCH)
        out = gps
        line = self._match(pts) if len(pts) >= 2 else None
        if plausible(line):
            out = {"points": line, "source": "matched"}
        else:
            line = self._route(pts)
            if plausible(line):
                out = {"points": line, "source": "routed"}
        if out is gps:
            return gps  # not kept: the router may just be busy, so try again next time
        with self.lock:
            self.cache[key] = out
            while len(self.cache) > CACHE_SIZE:
                self.cache.popitem(last=False)
        return out
