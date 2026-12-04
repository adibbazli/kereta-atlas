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

/** A real map: the car's position, or a trip route with start (green) and end (red). */
export function MapView({ points, route }: { points: Location[]; route?: boolean }) {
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
      const latlngs = raw;
      const style = { lineJoin: "round", lineCap: "round" } as const;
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
  }, [key, route]);

  return <div ref={el} className={`mapview ${route ? "route" : ""}`} role="img" aria-label={route ? "Trip route map" : "Map of the car's position"} />;
}
