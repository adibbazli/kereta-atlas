import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useEffect, useRef } from "react";

import type { Location } from "../types";

// Esri's World Street Map: a Google-Maps-like palette (yellow and orange main roads, green parks, blue water),
// the same in light and dark mode. No API key; Esri asks for the attribution below.
const TILES = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}";
const ATTRIBUTION = 'Tiles &copy; <a href="https://www.esri.com" target="_blank" rel="noopener noreferrer">Esri</a>, HERE, Garmin, &copy; OpenStreetMap contributors, and the GIS user community';

// Google Maps' route and marker colours, fixed so they read the same on the map in either theme.
const ROUTE = "#4285f4";
const ROUTE_EDGE = "#1a5fc8";
const START = "#34a853";
const END = "#ea4335";

/**
 * Rounds a polyline's corners (Chaikin's corner cutting): each pass replaces every corner with two points a
 * quarter of the way along its sides. Used only for raw GPS lines; lines snapped to roads already follow them.
 */
export function smooth(pts: L.LatLngTuple[], passes = 3): L.LatLngTuple[] {
  let line = pts;
  for (let k = 0; k < passes && line.length > 2; k++) {
    const out: L.LatLngTuple[] = [line[0]];
    for (let i = 0; i < line.length - 1; i++) {
      const [a, b] = [line[i], line[i + 1]];
      out.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]], [0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
    }
    out.push(line[line.length - 1]);
    line = out;
  }
  return line;
}

/**
 * A real map: the car's position, or a trip route with start (green) and end (red).
 * `snapped` says the route already follows the roads; otherwise its corners are rounded.
 */
export function MapView({ points, route, snapped }: { points: Location[]; route?: boolean; snapped?: boolean }) {
  const el = useRef<HTMLDivElement>(null);
  // Re-create the map only when the coordinates change, not on every parent re-render.
  const key = points.map((p) => `${p.latitude},${p.longitude}`).join(";");

  useEffect(() => {
    if (!el.current || !points.length) return;
    const map = L.map(el.current, { zoomControl: true, attributionControl: true, scrollWheelZoom: false });
    L.tileLayer(TILES, {
      attribution: ATTRIBUTION,
      maxZoom: 19,
      // Tile servers expect a referrer; send only the origin (the API keeps no-referrer).
      referrerPolicy: "strict-origin-when-cross-origin",
    }).addTo(map);

    const raw = points.map((p) => [p.latitude, p.longitude] as L.LatLngTuple);
    if (route && raw.length > 1) {
      const latlngs = snapped ? raw : smooth(raw);
      const style = { lineJoin: "round", lineCap: "round", smoothFactor: 0.5 } as const;
      // A darker edge under the line, like Google's route.
      L.polyline(latlngs, { ...style, color: ROUTE_EDGE, weight: 8, opacity: 1 }).addTo(map);
      const line = L.polyline(latlngs, { ...style, color: ROUTE, weight: 5, opacity: 1 }).addTo(map);
      L.circleMarker(raw[0], { radius: 7, color: "#fff", weight: 3, fillColor: START, fillOpacity: 1 }).addTo(map).bindTooltip("Start");
      L.circleMarker(raw[raw.length - 1], { radius: 7, color: "#fff", weight: 3, fillColor: END, fillOpacity: 1 }).addTo(map).bindTooltip("End");
      map.fitBounds(line.getBounds(), { padding: [28, 28] });
    } else {
      const here = raw[0];
      L.circle(here, { radius: 60, color: ROUTE, weight: 1, opacity: 0.4, fillColor: ROUTE, fillOpacity: 0.12 }).addTo(map);
      L.circleMarker(here, { radius: 8, color: "#fff", weight: 3, fillColor: ROUTE, fillOpacity: 1 }).addTo(map).bindTooltip("Your car");
      map.setView(here, 16);
    }
    // Tiles can render grey if the container was laid out after creation.
    const t = setTimeout(() => map.invalidateSize(), 50);
    return () => {
      clearTimeout(t);
      map.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, route, snapped]);

  return <div ref={el} className={`mapview ${route ? "route" : ""}`} role="img" aria-label={route ? "Trip route map" : "Map of the car's position"} />;
}
