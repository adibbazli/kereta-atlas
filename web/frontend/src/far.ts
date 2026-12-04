import { useEffect, useSyncExternalStore } from "react";

import { api, vinPath } from "./api";
import { metres, needsRoute, tripEnd, type Journey } from "./journeys";
import type { Location } from "./types";

/**
 * The furthest point of a round trip that never stopped away from home: the car only reports where each drive
 * started and ended, so this reads the drive's route (once) and keeps its furthest point.
 */
export type Far = { loc: Location; metres: number };

/** Closer than this, it was a drive around the block: no furthest point worth naming. */
const MIN_FAR_M = 500;
const WORKERS = 2;

const keyOf = (vin: string, j: Journey) => `${vin}:${j.trips.map((t) => t.startedAt).join("+")}`;
const STORE_KEY = "mk.far.v1";
const known = new Map<string, Far | null>();
try {
  for (const [k, v] of Object.entries(JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as Record<string, Far | null>)) known.set(k, v);
} catch {
  // Unreadable or blocked storage: start empty.
}
const failed = new Set<string>(); // this page load only: a failed route read isn't retried in a loop
const queue = new Map<string, { vin: string; j: Journey }>();
const listeners = new Set<() => void>();
let version = 0;
let busy = 0;

const notify = () => {
  version++;
  listeners.forEach((l) => l());
};
const save = () => {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(known)));
  } catch {
    // Storage full or blocked: looked up again next time.
  }
};

async function furthest(vin: string, j: Journey): Promise<Far | null> {
  let origin = j.stops[0].loc;
  let best: Far | null = null;
  for (const t of j.trips) {
    const end = tripEnd(t);
    if (end == null) continue;
    const pts = await api<Location[]>(vinPath(vin, `/track?start=${Math.round(t.startedAt)}&end=${Math.round(end)}`));
    origin ??= pts[0] ?? null;
    if (!origin) continue;
    for (const p of pts) {
      const m = metres(origin, p);
      if (!best || m > best.metres) best = { loc: { latitude: p.latitude, longitude: p.longitude }, metres: m };
    }
  }
  return best && best.metres >= MIN_FAR_M ? best : null;
}

async function work() {
  while (busy < WORKERS && queue.size) {
    const [k, { vin, j }] = queue.entries().next().value!;
    queue.delete(k);
    busy++;
    furthest(vin, j)
      .then((f) => {
        known.set(k, f);
        save();
      })
      .catch(() => failed.add(k))
      .finally(() => {
        busy--;
        notify();
        void work();
      });
  }
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** undefined while the route is being read; null when there's no furthest point (no route, or it stayed close). */
export type FarOf = (j: Journey) => Far | null | undefined;

/** Furthest points for the journeys that need one, read in the background. */
export function useFar(vin: string, journeys: Journey[]): FarOf {
  const wanted = journeys.filter(needsRoute);
  const sig = wanted.map((j) => keyOf(vin, j)).join(";");
  useEffect(() => {
    for (const j of wanted) {
      const k = keyOf(vin, j);
      if (!known.has(k) && !failed.has(k) && !queue.has(k)) queue.set(k, { vin, j });
    }
    void work();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);
  useSyncExternalStore(subscribe, () => version);
  return (j) => {
    if (!needsRoute(j)) return null;
    const k = keyOf(vin, j);
    return known.has(k) ? known.get(k) : failed.has(k) ? null : undefined;
  };
}
