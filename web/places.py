"""Place names for trip start and end points: reverse geocoding through OpenStreetMap's Nominatim.

Coordinates are rounded to 3 decimals (about 110 m) before they leave the server, which is plenty for a
"Seksyen 7, Shah Alam" label and keeps nearby parking spots on one cache entry. Results are cached in
instance/places.json for good, so each spot is looked up once.

Nominatim's usage policy allows 1 request per second with an identifying User-Agent, and asks for caching.
One /api/places call looks up for a few seconds at most and returns what it has; the browser asks again
for the rest. Set MOTTOKAR_GEOCODER_URL to use your own Nominatim instead, or "off" to turn lookups off.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

import requests

log = logging.getLogger("places")

URL = os.environ.get("MOTTOKAR_GEOCODER_URL", "https://nominatim.openstreetmap.org/reverse")
# Malay first: "Seksyen 7", "Taman ...", as people say them; English where OSM has no Malay name.
LANG = os.environ.get("MOTTOKAR_PLACE_LANG", "ms,en")
USER_AGENT = os.environ.get("MOTTOKAR_GEOCODER_UA", "Mottokar/1.0 (self-hosted car companion app)")
MIN_INTERVAL_S = 1.1   # Nominatim: at most 1 request per second
BUDGET_S = 5.0         # per /api/places call; stays inside serverless time limits
TIMEOUT_S = 6
BACKOFF_S = 60         # after an error or 429, wait this long before asking again
MAX_KEYS = 200

_KEY = re.compile(r"^-?\d{1,2}\.\d{3},-?\d{1,3}\.\d{3}$")

# Part 1 (the local area) and Part 2 (the town or district), in priority order.
AREA_FIELDS = ("suburb", "neighbourhood", "quarter", "village", "residential", "hamlet")
TOWN_FIELDS = ("town", "city", "municipality")
CITY_FIELDS = ("city", "town", "municipality")
DISTRICT_FIELDS = ("county", "district", "state_district")
# Council and district names come with their body's title: "Majlis Bandaraya Subang Jaya", "Daerah Langkawi".
_TITLE = re.compile(r"^(majlis (bandaraya|perbandaran|daerah)|dewan bandaraya|bandaraya|daerah|jajahan|mukim|"
                    r"(city|municipal|district) council of|wilayah persekutuan)\s+", re.I)


def key_of(lat: float, lon: float) -> str:
    return f"{round(lat, 3):.3f},{round(lon, 3):.3f}"


def _clean(v: Any) -> Optional[str]:
    if not isinstance(v, str):
        return None
    v = _TITLE.sub("", v.strip()).strip()
    return v or None


def _first(a: Dict[str, Any], fields: Iterable[str], other_than: Optional[str] = None) -> Optional[str]:
    for f in fields:
        v = _clean(a.get(f))
        if v and (other_than is None or v.lower() != other_than.lower()):
            return v
    return None


def label(address: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """A two-part name, "Seksyen 7, Shah Alam": the local area, then the town or district it's in.

    Part 1 is the first of suburb, neighbourhood, quarter, village, residential (hamlet), else the town or
    city. Part 2 is the city or town if it differs from Part 1, else the district. State and country are left out.
    """
    area = _first(address, AREA_FIELDS) or _first(address, TOWN_FIELDS)
    town = _first(address, CITY_FIELDS, other_than=area)
    district = _first(address, DISTRICT_FIELDS)
    state = _clean(address.get("state"))
    part2 = town or (district if district and (not area or district.lower() != area.lower()) else None)
    if not area:
        area, part2 = part2 or state, None
    if not area:
        return None
    # "Pusat Bandar Subang Jaya, Subang Jaya" says it twice.
    name = area if not part2 or part2.lower() in area.lower() else f"{area}, {part2}"
    return {
        "name": name,
        # The town people would say they went to: the city or town, else the area itself.
        "town": _first(address, CITY_FIELDS) or area,
        "area": area,
        "district": district,
        "state": state,
    }


class Places:
    def __init__(self, cache_file: Path):
        self.cache_file = cache_file
        self.lock = threading.Lock()       # cache
        self.net = threading.Lock()        # one Nominatim request at a time
        self.next_at = 0.0
        self.blocked_until = 0.0
        self.dirty = False
        try:
            self.cache: Dict[str, Optional[Dict[str, Any]]] = json.loads(cache_file.read_text())
        except (FileNotFoundError, ValueError):
            self.cache = {}

    @property
    def enabled(self) -> bool:
        return URL.lower() != "off"

    def _save(self) -> None:
        with self.lock:
            if not self.dirty:
                return
            data = json.dumps(self.cache, ensure_ascii=False)
            self.dirty = False
        try:
            self.cache_file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            tmp = self.cache_file.with_suffix(".tmp")
            tmp.write_text(data)
            os.replace(tmp, self.cache_file)
        except OSError as e:
            log.warning("Could not save the place cache: %s", e)

    def _fetch(self, key: str) -> Tuple[bool, Optional[Dict[str, Any]]]:
        """(looked up, place). Not looked up means try again later (rate limit, network, server error)."""
        lat, lon = key.split(",")
        try:
            r = requests.get(URL, params={"format": "jsonv2", "lat": lat, "lon": lon, "zoom": 16, "addressdetails": 1},
                             headers={"User-Agent": USER_AGENT, "Accept-Language": LANG}, timeout=TIMEOUT_S)
        except requests.RequestException as e:
            log.warning("Place lookup failed: %s", e)
            self.blocked_until = time.time() + BACKOFF_S
            return False, None
        if r.status_code in (429, 503) or r.status_code >= 500:
            log.warning("Place lookup refused (%s); pausing lookups for %ss", r.status_code, BACKOFF_S)
            self.blocked_until = time.time() + BACKOFF_S
            return False, None
        try:
            data = r.json()
        except ValueError:
            return False, None
        # "Unable to geocode" (the sea, say) is an answer too: cache it as no place.
        return True, label(data.get("address") or {}) if isinstance(data, dict) else None

    def lookup(self, keys: List[str]) -> Dict[str, Any]:
        keys = [k for k in dict.fromkeys(keys) if isinstance(k, str) and _KEY.match(k)][:MAX_KEYS]
        with self.lock:
            out = {k: self.cache[k] for k in keys if k in self.cache}
        todo = [k for k in keys if k not in out]
        deadline = time.time() + BUDGET_S
        if self.enabled:
            for k in todo:
                # Wait for our turn, but give up on this call once the budget is spent.
                if not self.net.acquire(timeout=max(0.0, deadline - time.time())):
                    break
                try:
                    now = time.time()
                    if now < self.blocked_until or max(now, self.next_at) + 0.5 > deadline:
                        break
                    if self.next_at > now:
                        time.sleep(self.next_at - now)
                    with self.lock:
                        hit = k in self.cache  # another call may have just looked it up
                    if not hit:
                        ok, place = self._fetch(k)
                        self.next_at = time.time() + MIN_INTERVAL_S
                        if not ok:
                            break
                        with self.lock:
                            self.cache[k] = place
                            self.dirty = True
                    with self.lock:
                        out[k] = self.cache[k]
                finally:
                    self.net.release()
            self._save()
        return {"places": out, "pending": 0 if not self.enabled else len([k for k in keys if k not in out]),
                "enabled": self.enabled, "retryInS": max(0, round(self.blocked_until - time.time()))}
