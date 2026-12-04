import type { Location, Trip } from "./types";

/**
 * A journey is one outing as people think of it: leaving home until getting back home. A school run is one
 * journey, the commute is another, a weekend at the in-laws' (with the drives around their town) is one more.
 *
 * Trips are what the car reports, one per engine on/off cycle. Home is where the car most often parks
 * for the night. Without a known home (or without coordinates), a 6 h park ends a journey instead.
 */
const MIN = 60_000;
const HOUR = 60 * MIN;
/** Without a home to go by: parked this long and the next drive is a new journey. */
export const SESSION_GAP_MS = 6 * HOUR;
/** Back home and parked at least this long: the journey is over. */
const HOME_PARK_MS = 20 * MIN;
/** Away from home, a park this long still ends the journey (the car was left somewhere for days). */
const AWAY_GAP_MS = 3 * 24 * HOUR;
/** Points this close count as the same place. */
const SAME_PLACE_M = 300;
/** Stops shorter than this (an engine restart, a quick drop-off) aren't worth naming. */
const BRIEF_STOP_MS = 3 * MIN;

export type Stop = {
  loc: Location | null;
  /** Null for where the journey began. */
  arrivedAt: number | null;
  /** Null for where it ended. */
  leftAt: number | null;
  isHome: boolean;
  /** The drives that left from here, in order (a few metres' move to another bay included). */
  drives: Trip[];
};

export type Journey = {
  key: string;
  /** Oldest first, in the order they were driven. */
  trips: Trip[];
  startedAt: number;
  endedAt: number | null;
  km: number;
  /** Engine-on time across the trips, not the wall-clock span. */
  minutes: number;
  /** Where it began, every place the car was parked along the way, and where it ended. */
  stops: Stop[];
  /** Ended where it began. */
  round: boolean;
  /**
   * Index in `stops` of the place the journey was for: the furthest stop of a round trip, else the longest stay
   * (where it ended, usually). -1 when it never stopped away from where it began: see `needsRoute`.
   */
  main: number;
};

/** When the engine went off: the reported end, else start + duration. */
export const tripEnd = (t: Trip) => t.endedAt ?? (t.durationMin != null ? t.startedAt + t.durationMin * MIN : null);

/** Metres between two points (haversine). */
export function metres(a: Location, b: Location) {
  const r = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * r, dLon = (b.longitude - a.longitude) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * r) * Math.cos(b.latitude * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}
export const near = (a?: Location | null, b?: Location | null) => !!a && !!b && metres(a, b) < SAME_PLACE_M;

/** A park counts as a night when the car sat through this hour (local time)… */
const NIGHT_HOUR = 3;
/** …for at least this long, so a 3 am stop at an R&R on a night drive doesn't count. */
const NIGHT_MIN_MS = 4 * HOUR;

/** True when the car was parked from `from` to `to` through 3 am, for 4 h or more. */
function overnight(from: number, to: number) {
  if (to - from < NIGHT_MIN_MS) return false;
  const d = new Date(from);
  let night = new Date(d.getFullYear(), d.getMonth(), d.getDate(), NIGHT_HOUR).getTime();
  if (night < from) night = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, NIGHT_HOUR).getTime();
  return night <= to;
}

/**
 * Home: where the car most often spends the night (parked through 3 am). A long day parked at work doesn't
 * count. Needs at least 3 nights there, and a quarter of all nights, so a couple of hotel nights don't win.
 */
export function findHome(trips: Trip[], now = Date.now()): Location | null {
  const sorted = [...trips].sort((a, b) => a.startedAt - b.startedAt);
  const parks: Location[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const t = sorted[i], end = tripEnd(t);
    // The newest trip's park is still going: it counts up to now.
    if (t.end && end != null && overnight(end, sorted[i + 1]?.startedAt ?? now)) parks.push(t.end);
  }
  let best: Location[] = [];
  for (const p of parks) {
    const around = parks.filter((q) => metres(p, q) < SAME_PLACE_M);
    if (around.length > best.length) best = around;
  }
  if (best.length < 3 || best.length < parks.length / 4) return null;
  return {
    latitude: best.reduce((s, p) => s + p.latitude, 0) / best.length,
    longitude: best.reduce((s, p) => s + p.longitude, 0) / best.length,
  };
}

/** Splits trips into journeys. Newest journey first. */
export function groupJourneys(trips: Trip[], home: Location | null): Journey[] {
  const groups: Trip[][] = [];
  let prev: Trip | null = null;
  let lastEnd = -Infinity; // latest engine-off in the current group
  for (const t of [...trips].sort((a, b) => a.startedAt - b.startedAt)) {
    const gap = t.startedAt - lastEnd;
    const atHome = home && (near(prev?.end, home) || near(t.start, home));
    const known = home && (prev?.end || t.start);
    const split = !prev || (atHome ? gap >= HOME_PARK_MS : known ? gap >= AWAY_GAP_MS : gap >= SESSION_GAP_MS);
    if (split) {
      groups.push([t]);
      lastEnd = -Infinity;
    } else groups[groups.length - 1].push(t);
    lastEnd = Math.max(lastEnd, tripEnd(t) ?? t.startedAt);
    prev = t;
  }
  return groups.map((g) => build(g, home)).reverse();
}

function build(trips: Trip[], home: Location | null): Journey {
  const j: Journey = { key: trips[0].id, trips, startedAt: trips[0].startedAt, endedAt: null, km: 0, minutes: 0, stops: [], round: false, main: -1 };
  const isHome = (l: Location | null) => !!home && near(l, home);
  j.stops.push({ loc: trips[0].start ?? null, arrivedAt: null, leftAt: trips[0].startedAt, isHome: isHome(trips[0].start ?? null), drives: [] });
  trips.forEach((t, i) => {
    j.km += t.distanceKm ?? 0;
    j.minutes += t.durationMin ?? 0;
    const end = tripEnd(t);
    if (end != null) j.endedAt = Math.max(j.endedAt ?? 0, end);
    const next = trips[i + 1];
    const loc = t.end ?? next?.start ?? null;
    const last = j.stops[j.stops.length - 1];
    last.drives.push(t);
    // Moved the car a few metres (another parking bay): still the same stop.
    if (next && near(loc, last.loc)) last.leftAt = next.startedAt;
    else j.stops.push({ loc, arrivedAt: end, leftAt: next?.startedAt ?? null, isHome: isHome(loc), drives: [] });
  });

  const first = j.stops[0], final = j.stops[j.stops.length - 1];
  j.round = j.stops.length > 1 && (near(first.loc, final.loc) || (first.isHome && final.isHome));
  if (j.stops.length === 1) j.round = true;
  // What the journey was for. A round trip: the stop furthest from where it began. Otherwise the longest
  // stay (where it ended counts as the longest). Never home, never back where it started.
  const furthest = j.round && first.loc;
  let best = -1, bestScore = -1;
  j.stops.forEach((s, i) => {
    if (i === 0 || s.isHome || near(s.loc, first.loc)) return;
    const score = furthest
      ? (s.loc ? metres(first.loc!, s.loc) : 0)
      : s.leftAt != null && s.arrivedAt != null ? s.leftAt - s.arrivedAt : i === j.stops.length - 1 ? Infinity : 0;
    if (score > bestScore) (best = i), (bestScore = score);
  });
  j.main = best >= 0 ? best : j.round ? -1 : j.stops.length - 1;
  return j;
}

/** A round trip with no stop away from where it began (a school drop-off with the engine running): only its route says where it went. */
export const needsRoute = (j: Journey) => j.main < 0 && j.trips.length > 0;

/** How long the car stayed at a stop, or null at either end of the journey. */
export const stay = (s: Stop) => (s.arrivedAt != null && s.leftAt != null ? s.leftAt - s.arrivedAt : null);

/** Stops worth naming as "via": not either end, not the main one, not home, not a brief halt. */
export const viaStops = (j: Journey) =>
  j.stops.filter((s, i) => i > 0 && i < j.stops.length - 1 && i !== j.main && !s.isHome && (stay(s) ?? 0) >= BRIEF_STOP_MS);

/** Every point a journey's trips started or ended at, for place lookups. */
export const journeyPoints = (js: Journey[]) => js.flatMap((j) => j.stops.map((s) => s.loc));
