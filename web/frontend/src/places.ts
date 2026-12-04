import { useEffect, useSyncExternalStore } from "react";

import { api } from "./api";
import type { Location } from "./types";

/** A trip end point's name, from the server's reverse geocoder (web/places.py). */
export type Place = {
  /** "Seksyen 7, Shah Alam": local area, then town or district. */
  name: string;
  /** The town people would say they went to: "Shah Alam". */
  town: string;
  area: string;
  district?: string | null;
  state?: string | null;
};

type Reply = { places: Record<string, Place | null>; pending: number; enabled: boolean; retryInS: number };

/** "3.073,101.518": rounded to about 110 m, the same key the server caches by. */
export const placeKey = (l?: Location | null) => (l ? `${l.latitude.toFixed(3)},${l.longitude.toFixed(3)}` : null);

// Known names, shared by every screen and kept in localStorage so each spot is asked for once per browser.
const STORE_KEY = "mk.places.v1";
const BATCH = 100;
const known = new Map<string, Place | null>();
try {
  for (const [k, v] of Object.entries(JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as Record<string, Place | null>)) known.set(k, v);
} catch {
  // Unreadable or blocked storage: start empty.
}

const queue = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
let running = false;
let enabled = true;
let failedAt = 0;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

const notify = () => {
  version++;
  listeners.forEach((l) => l());
};
const save = () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(known)));
    } catch {
      // Storage full or blocked: names are still shown, just looked up again next time.
    }
  }, 500);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Asks the server for queued keys. It answers what it can in a few seconds, so this keeps asking until done. */
async function pump() {
  if (running || !enabled || Date.now() - failedAt < 30_000) return;
  running = true;
  try {
    while (queue.size && enabled) {
      const keys = [...queue].slice(0, BATCH);
      const r = await api<Reply>("/api/places", { method: "POST", body: { keys } });
      enabled = r.enabled;
      const got = Object.keys(r.places);
      for (const k of got) {
        known.set(k, r.places[k]);
        queue.delete(k);
      }
      if (got.length) {
        save();
        notify();
      }
      if (!r.enabled) break;
      // Nothing new this round: the server is pacing itself (or backing off). Give it a moment.
      if (!got.length) await wait(Math.max(2, r.retryInS) * 1000);
    }
  } catch {
    failedAt = Date.now();
  } finally {
    running = false;
    notify();
  }
}

function request(keys: string[]) {
  let added = false;
  for (const k of keys) if (!known.has(k) && !queue.has(k)) queue.add(k), (added = true);
  if (added || queue.size) void pump();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export type Places = {
  /** undefined: not known yet; null: nowhere with a name (the sea, or lookups are off). */
  get: (l?: Location | null) => Place | null | undefined;
  /** Keys asked for that have no answer yet. */
  pending: number;
  /** False when the server has place lookups turned off. */
  enabled: boolean;
};

/** Names for these points, looked up in the background. Re-renders as names arrive. */
export function usePlaces(points: (Location | null | undefined)[]): Places {
  const keys = [...new Set(points.map(placeKey).filter((k): k is string => !!k))];
  const sig = keys.join(";");
  useEffect(() => {
    if (sig) request(sig.split(";"));
  }, [sig]);
  useSyncExternalStore(subscribe, () => version);
  return {
    get: (l) => {
      const k = placeKey(l);
      if (!k) return null;
      if (known.has(k)) return known.get(k);
      return enabled ? undefined : null;
    },
    pending: enabled ? keys.filter((k) => !known.has(k)).length : 0,
    enabled,
  };
}
