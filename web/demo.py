"""Simulated car shaped like a Proton S70 (same fields, same supported commands). No account needed."""

from __future__ import annotations

import copy
import time
from typing import Any, Dict, List, Optional

from proton.api import ProviderError
from proton.client import COMMANDS as PROTON_COMMANDS
from proton.mappers import _label, map_trip

DEMO_PIN = "1234"
# Commands that need the PIN in the demo, to exercise the PIN step.
PIN_COMMANDS = {"unlock", "engine_start"}
SUPPORTED = ["lock", "unlock", "horn_lights", "windows_open", "windows_close", "ventilate_on", "ventilate_off", "trunk_open",
             "climate_on", "climate_off", "engine_start", "engine_stop"]
COMMANDS = [{**c, "isPinRequired": c["id"] in PIN_COMMANDS} for c in PROTON_COMMANDS if c["id"] in SUPPORTED]

_POSITIONS = ("frontLeft", "frontRight", "rearLeft", "rearRight")
_STATE: Dict[str, Any] = {
    "lock": "locked",
    "isParkingBrakeOn": True,
    "fuelLitres": 15.5,
    "rangeKm": 167,
    "odometerKm": 1042.2,
    "avgFuelLPer100km": 7.67,
    "avgSpeedKmh": 34,
    "isEngineOn": False,
    "climate": {"isOn": False, "cabinTempC": None, "outsideTempC": 25, "targetTempC": None},
    "doors": {p: "closed" for p in _POSITIONS} | {"trunk": "closed", "hood": "closed"},
    "isTrunkLocked": True,
    "windows": {p: "closed" for p in _POSITIONS} | {"sunroof": "closed"},
    "windowPositions": {p: 0 for p in _POSITIONS},
    "tyres": {"frontLeft": 212.8, "frontRight": 210.1, "rearLeft": 215.6, "rearRight": 215.6},
    "tyreWarnings": {p: None for p in _POSITIONS},
    "warnings": [],
    "serviceDueKm": 7476,
    "serviceDueDays": None,
    "batteryVoltage": 12.6,
    "speedKmh": 0,
    "engineRpm": None,
    "coolantTempC": None,
    "isVentilating": False,
}


# Messages made by demo commands, newest first. Module-level, so every client in this process (a
# browser's, or the push cron's) sees the same inbox. Lost on restart, like the rest of the demo.
_COMMAND_NOTICES: List[Dict[str, Any]] = []
_NOTICE_TEXT = {"lock": "was locked", "unlock": "was unlocked", "horn_lights": "flashed its lights and sounded the horn",
                "engine_start": "engine started", "engine_stop": "engine stopped", "climate_on": "climate turned on",
                "climate_off": "climate turned off", "windows_close": "windows closed", "windows_open": "windows opened"}


def sign_in(values: Dict[str, str]) -> Dict[str, Any]:
    return {"session": {"token": "demo"}, "accountLabel": (values.get("name") or "").strip()[:40] or "Demo driver"}


class DemoClient:
    provider = {"id": "demo", "name": "Demo car", "commands": COMMANDS}

    def __init__(self, session: Dict[str, Any], save_session=None, reload_session=None):
        self.state = copy.deepcopy(_STATE)
        # Like Proton's cloud copy: the timestamp only moves when the car "uploads" (a change).
        self.uploaded_at = time.time() * 1000
        self.vehicles = [{
            "id": "DEMO00000000001", "vin": "DEMO00000000001", "name": "Demo S70", "model": "P380-1.5-7DCT-2WD",
            "isDefault": True, "isPinRequired": False, "fuelTankLitres": 50, "commands": SUPPORTED,
        }]

    def _vehicle(self, vin: str) -> Dict[str, Any]:
        v = next((x for x in self.vehicles if x["vin"] == vin), None)
        if not v:
            raise ProviderError("Unknown vehicle", 404)
        return v

    def list_vehicles(self) -> List[Dict[str, Any]]:
        time.sleep(0.3)
        return self.vehicles

    def get_status(self, vin: str) -> Dict[str, Any]:
        self._vehicle(vin)
        time.sleep(0.3)
        now = time.time() * 1000
        s = copy.deepcopy(self.state)
        s["updatedAt"] = self.uploaded_at
        # Same wording as the real mapper (proton/mappers.py map_status).
        name = lambda k: _label("bonnet" if k == "hood" else k)
        s["warnings"] = ([f"{name(k)} open" for k, v in s["doors"].items() if v == "open"]
                         + [f"{name(k)} open" for k, v in s["windows"].items() if v == "open"])
        raw = [["exteriorTemp", "25"], ["fuelLevel", str(s["fuelLitres"])], ["voltage", "12.6"],
               ["distanceToService", "7476"], ["engineStatus", "0" if s["isEngineOn"] else "1"],
               ["odometer", "1042.2"], ["transimissionGearPostion", "1"]]
        return {"status": s, "location": {"latitude": 3.139, "longitude": 101.6869, "updatedAt": self.uploaded_at}, "raw": raw}

    def send_command(self, vin: str, command: str, pin: Optional[str], params: Dict[str, Any]) -> Dict[str, Any]:
        self._vehicle(vin)
        if command not in SUPPORTED:
            raise ProviderError("Your car doesn’t support this command", 400)
        time.sleep(1.2)
        if command in PIN_COMMANDS and pin != DEMO_PIN:
            return {"isOk": False, "message": "Wrong PIN (demo PIN is 1234)", "isConfirmed": True}
        s = self.state
        if command == "lock":
            s["lock"], s["isTrunkLocked"] = "locked", True
            s["doors"]["trunk"] = "closed"
        elif command == "unlock":
            s["lock"] = "unlocked"
        elif command == "trunk_open":
            s["isTrunkLocked"] = False
        elif command == "climate_on":
            temp = float(params.get("temp", 22))
            if not 16 <= temp <= 32:
                raise ProviderError("Temperature must be between 16 and 32 °C", 400)
            s["climate"] = {**s["climate"], "isOn": True, "targetTempC": temp}
            s["isEngineOn"] = True  # remote climate runs the engine on this car
        elif command == "climate_off":
            s["climate"] = {**s["climate"], "isOn": False, "targetTempC": None}
        elif command == "engine_start":
            if int(params.get("minutes", 10)) not in (3, 5, 8, 10):
                raise ProviderError("Run time must be 3, 5, 8 or 10 minutes", 400)
            s["isEngineOn"] = True
        elif command == "engine_stop":
            s["isEngineOn"] = False
            s["climate"] = {**s["climate"], "isOn": False}
        elif command in ("windows_open", "windows_close", "ventilate_off"):
            opening = command == "windows_open"
            s["windows"] = {p: "open" if opening else "closed" for p in _POSITIONS} | {"sunroof": "closed"}
            s["windowPositions"] = {p: 100 if opening else 0 for p in _POSITIONS}
            s["isVentilating"] = False
        elif command == "ventilate_on":
            # Like the real car: every window opens to the ventilation gap (position 8).
            s["windows"] = {p: "open" for p in _POSITIONS} | {"sunroof": "closed"}
            s["windowPositions"] = {p: 8 for p in _POSITIONS}
            s["isVentilating"] = True
        self.uploaded_at = time.time() * 1000
        if command in _NOTICE_TEXT:
            now = time.time() * 1000
            _COMMAND_NOTICES.insert(0, {"id": f"cmd-{int(now)}", "title": "Remote control",
                                        "body": f"Demo S70 {_NOTICE_TEXT[command]}.", "createdAt": now,
                                        "kind": "security", "isRead": False})
            del _COMMAND_NOTICES[20:]
        return {"isOk": True, "message": "Done", "isConfirmed": True}

    def simulate_part(self, vin: str, part: str) -> None:
        """Demo only: flip a door, the bonnet or the trunk between open and closed."""
        self._vehicle(vin)
        doors = self.state["doors"]
        if part not in doors:
            raise ProviderError("Unknown part", 400)
        doors[part] = "closed" if doors[part] == "open" else "open"
        self.uploaded_at = time.time() * 1000

    def rename(self, vin: str, name: str) -> None:
        self._vehicle(vin)["name"] = name

    def data_usage(self, vin: str):
        return {"usedBytes": 1.2 * 1024 ** 3, "remainingBytes": 3.8 * 1024 ** 3}

    def trips(self, vin: str, range_start: int, range_end: int) -> List[Dict[str, Any]]:
        out = []
        for i, t in enumerate(_demo_drives(range_start, min(range_end, time.time() * 1000))):
            (a_lat, a_lng), (b_lat, b_lng) = t["from"], t["to"]
            litres = round(t["km"] * (6.2 + (i * 7) % 30 / 10) / 100, 2)
            # Refuelled with the engine running: the car reports fuel level start - end.
            if i % 11 == 4:
                litres = round(litres - 32.0, 2)   # filled up: negative
            elif i % 11 == 9:
                litres = round(litres - 0.9 * litres, 2)   # topped up a little: too small
            trip = map_trip({
                "tripStartTime": t["start"], "tripEndTime": t["start"] + t["mins"] * 60_000,
                "tripUseTimes": str(t["mins"] * 60_000), "tripUseMiles": t["km"],
                "avgSpeed": round(t["km"] / t["mins"] * 60), "tripPowerCns": litres,
                "tripStartLatitude": a_lat, "tripStartLongitude": a_lng, "tripEndLatitude": b_lat, "tripEndLongitude": b_lng,
            }, i)
            if trip:
                out.append(trip)
        return sorted(out, key=lambda t: t["startedAt"], reverse=True)

    def trip_track(self, vin: str, start: int, end: int) -> List[Dict[str, float]]:
        # Gently curved lines from the trip's start to its end, through its waypoint if it has one.
        def leg(a, b):
            (a_lat, a_lng), (b_lat, b_lng) = a, b
            pts = []
            for i in range(41):
                f = i / 40
                bend = 0.08 * f * (1 - f)
                pts.append({"latitude": a_lat + (b_lat - a_lat) * f + (b_lng - a_lng) * bend,
                            "longitude": a_lng + (b_lng - a_lng) * f - (b_lat - a_lat) * bend})
            return pts
        for t in _demo_drives(start - 60_000, end):
            if abs(t["start"] - start) < 60_000:
                return leg(t["from"], t["via"]) + leg(t["via"], t["to"])[1:] if t["via"] else leg(t["from"], t["to"])
        return []

    def notices(self) -> List[Dict[str, Any]]:
        now = time.time() * 1000
        return [
            *(dict(n) for n in _COMMAND_NOTICES),
            {"id": "n1", "title": "Service due soon", "body": "Your next service is in 800 km.", "createdAt": now - 3600_000, "kind": "service", "isRead": False},
            {"id": "n2", "title": "Vehicle locked", "body": "Demo S70 was locked remotely.", "createdAt": now - 86_400_000, "isRead": True, "kind": "security"},
        ]

    def mark_read(self, notice_id: str) -> None:
        for n in _COMMAND_NOTICES:
            if n["id"] == notice_id:
                n["isRead"] = True


# -- demo driving: a household's weeks around Shah Alam, with day trips and a family visit up north --

_HOME = (3.0733, 101.5185)      # Seksyen 14, Shah Alam
_SCHOOL = (3.0727, 101.4954)    # Seksyen 7
_OFFICE = (3.1478, 101.7123)    # Bukit Bintang, KL
_SUBANG = (3.0757, 101.5866)    # SS 15, Subang Jaya
_GROCER = (3.0870, 101.5330)    # Seksyen 13
_GENTING = (3.4236, 101.7934)
_IPOH = (4.5975, 101.0901)
_KK = (4.7731, 100.9375)        # Kuala Kangsar
_MYT = 8 * 3600_000             # the demo drives on Malaysian time
_DAY = 86_400_000


def _day_plan(day: int, weekday: int):
    """(hour, minute, from, to, km, minutes[, via]) for one day. `day` counts days since the epoch, for variety."""
    if weekday < 5:
        if day % 2:  # the school run with the engine running: one drive, home to home, then the commute
            plan = [(7, 10, _HOME, _HOME, 8.6, 24, _SCHOOL), (8, 15, _HOME, _OFFICE, 34.0, 52), (18, 15, _OFFICE, _HOME, 33.0, 58)]
        else:
            plan = [(7, 10, _HOME, _SCHOOL, 4.2, 12), (7, 30, _SCHOOL, _OFFICE, 31.5, 46), (18, 15, _OFFICE, _HOME, 33.0, 58)]
        if day % 3 == 0:
            plan += [(20, 40, _HOME, _SUBANG, 11.8, 21), (22, 50, _SUBANG, _HOME, 12.1, 19)]
        return plan
    week = (day + 3) // 7
    if week % 4 == 1:  # every fourth weekend: the family in Kuala Kangsar, via Ipoh
        return ([(9, 0, _HOME, _IPOH, 196.0, 135), (12, 40, _IPOH, _KK, 49.5, 48)] if weekday == 5
                else [(15, 10, _KK, _HOME, 247.0, 175)])
    if weekday == 5:
        return [(10, 5, _HOME, _GROCER, 5.1, 14), (11, 25, _GROCER, _HOME, 5.3, 15)]
    if week % 4 == 3 and weekday == 6:  # a Sunday up to Genting, a fortnight after
        return [(8, 30, _HOME, _GENTING, 74.5, 82), (17, 5, _GENTING, _HOME, 75.2, 88)]
    return []


def _demo_drives(range_start: float, range_end: float):
    first = int((range_start + _MYT) // _DAY)
    last = int((range_end + _MYT) // _DAY)
    for day in range(max(first, last - 400), last + 1):
        weekday = (day + 3) % 7  # 1 Jan 1970 was a Thursday
        for h, m, a, b, km, mins, *via in _day_plan(day, weekday):
            start = day * _DAY - _MYT + (h * 60 + m) * 60_000
            if range_start <= start <= range_end:
                yield {"start": start, "from": a, "to": b, "km": km, "mins": mins, "via": via[0] if via else None}
