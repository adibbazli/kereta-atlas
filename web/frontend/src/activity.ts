import { isoDate } from "./format";
import { priceOn, tripFuel, type FuelBasis } from "./fuel";
import type { FuelPrices, Trip } from "./types";

export const DAY = 86_400_000;
export type Metric = "km" | "L" | "min";

/** Monday 00:00 local of the week containing `ms`. */
export function weekStart(ms: number) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)).getTime();
}
/** Calendar arithmetic (DST-safe): the local midnight `n` days after `ms`'s day. */
export const addDays = (ms: number, n: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime();
};
const midnight = (ms: number) => addDays(ms, 0);
/** Whole calendar days in [start, end), both local midnights. */
const daysBetween = (start: number, end: number) => Math.round((end - start) / DAY);

/** One stacked piece of a bar: a trip (day bars) or a day's trips (week bars). */
export type Segment = { km: number; litres: number | null; estimated: boolean; minutes: number };

export type Bar = {
  /** Local midnight; `end` is exclusive. A week bar at the edge of a range covers only the range's days. */
  start: number;
  end: number;
  /** "M".."S" for days, "W1".."Wn" for weeks. */
  label: string;
  segments: Segment[];
  trips: number;
  km: number;
  litres: number;
  minutes: number;
  /** Starts after now. */
  future: boolean;
  /** Contains now. */
  current: boolean;
};

export type Stats = {
  unit: "day" | "week";
  start: number;
  end: number;
  bars: Bar[];
  trips: number;
  km: number;
  litres: number;
  minutes: number;
  /** Litres that came from refuel-trip estimates. */
  estimatedL: number;
  /** Trips with no usable fuel reading. */
  unmeasured: number;
  /** Km and litres of the measured trips only, for L/100 km. */
  measuredKm: number;
  measuredL: number;
  /** Days covered so far (up to today). Daily averages divide by this. */
  elapsed: number;
  /** Per day. */
  avg: Record<Metric, number>;
  /** Per bar unit: the daily average, or ×7 for weeks. What the chart's dashed line shows. */
  barAvg: Record<Metric, number>;
};

export const metricOf = (x: { km: number; litres: number; minutes: number }, m: Metric) => (m === "km" ? x.km : m === "L" ? x.litres : x.minutes);

function bar(start: number, end: number, label: string, now: number): Bar {
  return { start, end, label, segments: [], trips: 0, km: 0, litres: 0, minutes: 0, future: start > now, current: start <= now && now < end };
}

/** Fills bars (in time order, back to back) from trips. Week bars stack one segment per day rather than per trip. */
function collect(trips: Trip[], bars: Bar[], unit: Stats["unit"], basis: FuelBasis | null, now: number): Stats {
  const start = bars[0].start, end = bars[bars.length - 1].end;
  const s: Stats = {
    unit, start, end, bars, trips: 0, km: 0, litres: 0, minutes: 0, estimatedL: 0, unmeasured: 0, measuredKm: 0, measuredL: 0,
    elapsed: Math.max(0, daysBetween(start, Math.min(end, addDays(now, 1)))), avg: { km: 0, L: 0, min: 0 }, barAvg: { km: 0, L: 0, min: 0 },
  };
  let b = 0, lastDay = -1;
  for (const t of [...trips].sort((x, y) => x.startedAt - y.startedAt)) {
    if (t.startedAt < start || t.startedAt >= end) continue;
    while (t.startedAt >= bars[b].end) { b++; lastDay = -1; }
    const into = bars[b];
    const f = tripFuel(t, basis);
    const km = t.distanceKm ?? 0, minutes = t.durationMin ?? 0, litres = f?.litres ?? null;
    const day = midnight(t.startedAt);
    const prev = into.segments[into.segments.length - 1];
    if (unit === "week" && prev && day === lastDay) {
      prev.km += km;
      prev.minutes += minutes;
      if (litres != null) prev.litres = (prev.litres ?? 0) + litres;
      prev.estimated ||= !!f?.estimated;
    } else into.segments.push({ km, litres, estimated: !!f?.estimated, minutes });
    lastDay = day;
    into.trips++;
    into.km += km;
    into.minutes += minutes;
    into.litres += litres ?? 0;
    s.trips++;
    if (!f) s.unmeasured++;
    else if (f.estimated) s.estimatedL += f.litres;
    else { s.measuredL += f.litres; s.measuredKm += km; }
  }
  for (const x of bars) { s.km += x.km; s.litres += x.litres; s.minutes += x.minutes; }
  if (s.elapsed > 0) {
    s.avg = { km: s.km / s.elapsed, L: s.litres / s.elapsed, min: s.minutes / s.elapsed };
    const k = unit === "week" ? 7 : 1;
    s.barAvg = { km: s.avg.km * k, L: s.avg.L * k, min: s.avg.min * k };
  }
  return s;
}

const DAY_LETTER = ["M", "T", "W", "T", "F", "S", "S"];

/** The Monday-start week `start`, a bar per day stacked by trip. */
export function weekStats(trips: Trip[], start: number, basis: FuelBasis | null, now = Date.now()): Stats {
  const bars = DAY_LETTER.map((l, i) => bar(addDays(start, i), addDays(start, i + 1), l, now));
  return collect(trips, bars, "day", basis, now);
}

/**
 * The days [start, end) (local midnights), a bar per Monday-start week labelled W1, W2, … and stacked by day.
 * The first and last weeks are cut to the range, so they can cover fewer than 7 days.
 */
export function periodStats(trips: Trip[], start: number, end: number, basis: FuelBasis | null, now = Date.now()): Stats {
  const bars: Bar[] = [];
  for (let mon = weekStart(start); mon < end; mon = addDays(mon, 7))
    bars.push(bar(Math.max(mon, start), Math.min(addDays(mon, 7), end), `W${bars.length + 1}`, now));
  return collect(trips, bars, "week", basis, now);
}

/** Days a bar covers. */
export const barDays = (b: Bar) => daysBetween(b.start, b.end);

/** Percent change of `cur` over `prev`, or null when there's nothing to compare with. */
export const change = (cur: number, prev: number) => (prev > 0 ? ((cur - prev) / prev) * 100 : null);

/** Fuel cost of trips at each trip's weekly pump price (BUDI95 when it applies). */
export function tripsCost(trips: Trip[], basis: FuelBasis | null, weeks: FuelPrices["weeks"]) {
  let cost = 0, ron95 = 0, unpriced = 0;
  for (const t of trips) {
    const f = tripFuel(t, basis);
    if (!f) continue;
    const p = priceOn(weeks, isoDate(new Date(t.startedAt)));
    if (!p) { unpriced++; continue; }
    cost += f.litres * p.price;
    ron95 += f.litres * (p.week.ron95 ?? p.price);
  }
  return { cost, ron95, unpriced };
}

export const duration = (mins: number) => (mins >= 60 ? `${Math.floor(mins / 60)} h ${Math.round(mins % 60)} min` : `${Math.round(mins)} min`);

const RANGE_FMT = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const SHORT_FMT = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
/** "Nov 23 – 29, 2026" for the days [start, end), in the viewer's locale. */
export const spanLabel = (start: number, end: number, year = true) => {
  const last = new Date(addDays(end, -1));
  return last.getTime() <= start ? (year ? RANGE_FMT : SHORT_FMT).format(new Date(start)) : (year ? RANGE_FMT : SHORT_FMT).formatRange(new Date(start), last);
};
export const weekLabel = (start: number) => spanLabel(start, addDays(start, 7));
