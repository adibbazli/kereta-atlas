import { ArrowRight, ChevronRight, History, House, MapPin, Repeat, Route, Search, X } from "lucide-react";
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";

import { addDays, duration, tripsCost } from "../activity";
import { clock, n } from "../format";
import { loadPrices, rm, tripFuel, type FuelBasis } from "../fuel";
import { findHome, groupJourneys, journeyPoints, stay, viaStops, type Journey, type Stop } from "../journeys";
import { usePlaces, type Places } from "../places";
import type { FuelPrices, Location, Trip } from "../types";
import { useHistory } from "./TripWeek";
import { Card, Empty, Spinner, Stat } from "./ui";

// ---------- fuel flags (shared with the trip page) ----------

/** Readings the server set aside (see web/proton/mappers.py check_trip_fuel). "missing" is just no data. */
const FUEL_FLAG: Record<"refuel" | "low" | "high", { tag: string; why: string }> = {
  refuel: {
    tag: "refuelled",
    why: "The car reported a negative amount, which happens when you refuel with the engine running. It measures fuel as tank level at the start minus tank level at the end.",
  },
  low: {
    tag: "fuel reading too low",
    why: "The car reported less fuel than this distance could use. That usually means a top-up during the trip cancelled out part of what was burnt.",
  },
  high: {
    tag: "fuel reading too high",
    why: "The car reported more fuel than this distance and time could use, so the reading is likely a sensor glitch.",
  },
};
export const fuelFlag = (t: Trip) => (t.fuelFlag && t.fuelFlag !== "missing" ? FUEL_FLAG[t.fuelFlag] : null);

export function TripFuelText({ trip, basis }: { trip: Trip; basis: FuelBasis | null }) {
  const f = tripFuel(trip, basis);
  const flag = fuelFlag(trip);
  return (
    <>
      {f && <> · {f.estimated ? "≈ " : ""}{n(f.litres, 1)} L</>}
      {flag && <> · <span className="warn-text">{flag.tag}</span></>}
    </>
  );
}

// ---------- words ----------

const MIN = 60_000;
const HOUR = 60 * MIN;

/** "Home", a place name, or what we know so far. */
function stopName(s: Stop | undefined, places: Places) {
  if (!s) return "Unknown place";
  if (s.isHome) return "Home";
  const p = places.get(s.loc);
  return p ? p.name : p === undefined ? "Finding place…" : "Unknown place";
}
/** Lower-case "home" mid-sentence. */
const inline = (name: string) => (name === "Home" ? "home" : name);

/** "Round trip from home · via Ipoh · 2 days" */
function journeySub(j: Journey, places: Places) {
  const from = inline(stopName(j.stops[0], places));
  const parts = [j.main < 0 ? `Drive around ${from}` : j.round ? `Round trip from ${from}` : `From ${from}`];
  // A town name says nothing when it's the town you started from: name the area instead ("via Seksyen 7").
  const fromTown = places.get(j.stops[0].loc)?.town;
  const via = [...new Set(viaStops(j).map((s) => {
    const p = places.get(s.loc);
    return p ? (p.town === fromTown ? p.area : p.town) : stopName(s, places);
  }))].filter((v) => v !== "Finding place…");
  if (via.length) parts.push(`via ${via.slice(0, 2).join(", ")}${via.length > 2 ? ` +${via.length - 2} more` : ""}`);
  const days = j.endedAt ? daysSpanned(j.startedAt, j.endedAt) : 1;
  if (days > 1) parts.push(`${days} days`);
  return parts.join(" · ");
}
const journeyTitle = (j: Journey, places: Places) => (j.main < 0 ? stopName(j.stops[0], places) : stopName(j.stops[j.main], places));

const midnight = (ms: number) => addDays(ms, 0);
const daysSpanned = (a: number, b: number) => Math.round((midnight(b) - midnight(a)) / 86_400_000) + 1;

function partOfDay(ms: number) {
  const h = new Date(ms).getHours();
  return h >= 5 && h < 12 ? "Morning" : h >= 12 && h < 17 ? "Afternoon" : h >= 17 && h < 21 ? "Evening" : "Night";
}
const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: "short" });
/** A clock time, with the weekday when it's not on `ref`'s day. */
const dayClock = (ms: number, ref: number) => (midnight(ms) === midnight(ref) ? clock(ms) : `${WEEKDAY.format(ms)} ${clock(ms)}`);
const timeSpan = (j: Journey) => `${partOfDay(j.startedAt)} · ${clock(j.startedAt)}${j.endedAt ? ` – ${dayClock(j.endedAt, j.startedAt)}` : ""}`;

/** "Today", "Yesterday", "Monday", "Sat, 21 Nov", "Sat, 21 Nov 2025". */
export function dayHeading(ms: number, now = Date.now()) {
  const days = Math.round((midnight(now) - midnight(ms)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  const d = new Date(ms);
  if (days > 1 && days < 7) return d.toLocaleDateString(undefined, { weekday: "long" });
  return d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: d.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric" });
}

/** "8 min", "1 h 25 min", "1 d 2 h" */
function stayText(ms: number) {
  if (ms >= 24 * HOUR) {
    const d = Math.floor(ms / (24 * HOUR)), h = Math.round((ms % (24 * HOUR)) / HOUR);
    return h ? `${d} d ${h} h` : `${d} d`;
  }
  return duration(ms / MIN);
}

// ---------- data ----------

let pricesCache: FuelPrices | undefined;
/** The weekly pump prices, for costs. Missing prices just leave the cost out. */
function usePrices() {
  const [prices, setPrices] = useState(pricesCache);
  useEffect(() => {
    if (!prices) loadPrices().then((p) => setPrices((pricesCache = p)), () => {});
  }, [prices]);
  return prices;
}

function journeyFuel(j: Journey, basis: FuelBasis | null, prices?: FuelPrices) {
  let litres = 0, estimated = false, any = false;
  for (const t of j.trips) {
    const f = tripFuel(t, basis);
    if (!f) continue;
    any = true;
    litres += f.litres;
    estimated ||= f.estimated;
  }
  const cost = prices && any ? tripsCost(j.trips, basis, prices.weeks).cost : null;
  return { litres: any ? litres : null, estimated, cost: cost && cost > 0 ? cost : null };
}

/** Home and journeys for a set of trips. Home comes from the longer history when there is one. */
export function useJourneys(trips: Trip[] | undefined, historyTrips: Trip[] | undefined) {
  const home = useMemo(() => findHome(historyTrips ?? trips ?? []), [historyTrips, trips]);
  const journeys = useMemo(() => (trips ? groupJourneys(trips, home) : []), [trips, home]);
  return { home, journeys };
}

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
function matches(j: Journey, places: Places, q: string) {
  return j.stops.some((s) => {
    const p = places.get(s.loc);
    const text = [s.isHome ? "home" : "", p?.name, p?.town, p?.area, p?.district, p?.state].filter(Boolean).join(" | ");
    return fold(text).includes(q);
  });
}

// ---------- the list ----------

function JourneyRow({ j, places, basis, prices, onOpen }: { j: Journey; places: Places; basis: FuelBasis | null; prices?: FuelPrices; onOpen: (j: Journey) => void }) {
  const f = journeyFuel(j, basis, prices);
  const icon = j.main >= 0 && j.stops[j.main].isHome ? <House size={16} /> : j.round ? <Repeat size={16} /> : <ArrowRight size={16} />;
  const title = journeyTitle(j, places);
  return (
    <button className="journey" onClick={() => onOpen(j)}>
      <span className="journey-icon" aria-hidden>{icon}</span>
      <span className="journey-text">
        <span className={`journey-title${title === "Finding place…" ? " muted" : ""}`}>{title}</span>
        <span className="journey-sub">{journeySub(j, places)}</span>
        <span className="journey-time">{timeSpan(j)}</span>
      </span>
      <span className="journey-nums">
        <b>{n(j.km, j.km < 10 ? 1 : 0)} km</b>
        {f.litres != null && <span>{f.estimated ? "≈ " : ""}{n(f.litres, 1)} L</span>}
        {f.cost != null && <span>{f.estimated ? "≈ " : ""}{rm(f.cost)}</span>}
      </span>
      <ChevronRight size={16} className="journey-chev" aria-hidden />
    </button>
  );
}

/** Journeys under day headings ("Today", "Yesterday", …). */
function JourneyList({ journeys, places, basis, onOpen }: { journeys: Journey[]; places: Places; basis: FuelBasis | null; onOpen: (j: Journey) => void }) {
  const prices = usePrices();
  const now = Date.now();
  const days: { label: string; items: Journey[] }[] = [];
  for (const j of journeys) {
    const label = dayHeading(j.startedAt, now);
    if (days[days.length - 1]?.label === label) days[days.length - 1].items.push(j);
    else days.push({ label, items: [j] });
  }
  return (
    <div className="journey-days">
      {days.map((d) => (
        <section key={d.label + d.items[0].key}>
          <h3 className="day-head">{d.label}</h3>
          <ul className="list">
            {d.items.map((j) => (
              <li key={j.key}>
                <JourneyRow j={j} places={places} basis={basis} prices={prices} onOpen={onOpen} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Towns the journeys went to (not home), most visited first. */
function townsOf(journeys: Journey[], places: Places) {
  const count = new Map<string, number>();
  for (const j of journeys) {
    const towns = new Set<string>();
    for (const [i, s] of j.stops.entries()) {
      if (i === 0 || s.isHome) continue;
      const t = places.get(s.loc)?.town;
      if (t) towns.add(t);
    }
    // Back where it started isn't somewhere you went, unless it was the whole point.
    const origin = places.get(j.stops[0].loc)?.town;
    if (origin && j.stops.length > 1 && j.main >= 0 && places.get(j.stops[j.main].loc)?.town !== origin) towns.delete(origin);
    towns.forEach((t) => count.set(t, (count.get(t) ?? 0) + 1));
  }
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

const SEARCH_DAYS = 365;

/** The Trips card on Trip activity: where you went in the range, a search over the last year, and the journeys. */
export function TripsCard({ title, trips, loading, error, basis, onOpen }: {
  title: ReactNode; trips?: Trip[]; loading: boolean; error?: string; basis: FuelBasis | null; onOpen: (j: Journey) => void;
}) {
  const [text, setText] = useState("");
  const [town, setTown] = useState<string | null>(null);
  const q = fold(text.trim());
  const searching = q.length >= 2;
  const [yearAgo] = useState(() => addDays(Date.now(), -SEARCH_DAYS));
  const { history, covered } = useHistory(searching ? yearAgo : undefined);
  const { journeys, home } = useJourneys(trips, history.data);
  const pastJourneys = useMemo(() => (searching && history.data ? groupJourneys(history.data, home) : []), [searching, history.data, home]);
  const places = usePlaces(searching ? journeyPoints(pastJourneys) : journeyPoints(journeys));
  useEffect(() => setTown(null), [trips]);

  const towns = useMemo(() => townsOf(journeys, places), [journeys, places]);
  const shown = searching
    ? pastJourneys.filter((j) => matches(j, places, q))
    : town
      ? journeys.filter((j) => j.stops.some((s, i) => i > 0 && !s.isHome && places.get(s.loc)?.town === town))
      : journeys;

  return (
    <Card title={<><Route size={16} /> {title}</>}>
      <div className="stack-sm">
        <label className="search">
          <Search size={16} aria-hidden />
          <input type="search" placeholder="Find a place, e.g. Kuala Kangsar" value={text} onChange={(e) => setText(e.target.value)} aria-label="Find trips by place" />
          {text && (
            <button type="button" className="icon-btn" onClick={() => setText("")} aria-label="Clear search">
              <X size={16} />
            </button>
          )}
        </label>

        {!searching && towns.length > 1 && (
          <div className="place-chips" role="group" aria-label="Places you went">
            {towns.slice(0, 8).map(([t, c]) => (
              <button key={t} type="button" className={`chip${town === t ? " on" : ""}`} aria-pressed={town === t} onClick={() => setTown(town === t ? null : t)}>
                <MapPin size={13} /> {t} <span className="muted">{c}</span>
              </button>
            ))}
          </div>
        )}

        {searching ? (
          <>
            <p className="muted small">
              <History size={13} className="inline-icon" /> Searching the last 12 months
              {!covered && history.loading && " · loading older trips…"}
              {covered && places.pending > 0 && ` · still naming ${places.pending} places, more results may appear`}
            </p>
            {history.error ? (
              <p className="error">{history.error}</p>
            ) : !covered ? (
              <Spinner />
            ) : shown.length ? (
              <JourneyList journeys={shown} places={places} basis={basis} onOpen={onOpen} />
            ) : (
              <Empty>{places.pending > 0 ? "Nothing yet. Still naming places…" : `No trips to a place matching “${text.trim()}”.`}</Empty>
            )}
          </>
        ) : loading && !trips ? (
          <Spinner />
        ) : error ? (
          <p className="error">{error}</p>
        ) : !trips?.length ? (
          <Empty>No trips in this range.</Empty>
        ) : (
          <JourneyList journeys={shown} places={places} basis={basis} onOpen={onOpen} />
        )}

        <Footnote home={home} places={places} />
      </div>
    </Card>
  );
}

function Footnote({ home, places }: { home: Location | null; places: Places }) {
  return (
    <p className="muted small">
      {home
        ? "A trip runs from leaving home until you’re back. Home is where the car is most often parked overnight."
        : "Trips are grouped until the car is parked for 6 hours. Once the car has spent a few nights in one place, that’s taken as home and trips run from home and back."}
      {places.enabled ? " Place names come from OpenStreetMap." : " Place names are turned off on this server."}
    </p>
  );
}

/** Location overview: the last few journeys, so "where was I last night?" needs no tapping. */
export function RecentTrips({ basis, onOpen, onAll }: { basis: FuelBasis | null; onOpen: (j: Journey) => void; onAll: () => void }) {
  const { history } = useHistory();
  const { journeys } = useJourneys(history.data, history.data);
  const recent = journeys.slice(0, 3);
  const places = usePlaces(journeyPoints(recent));
  return (
    <Card title={<><Route size={16} /> Recent trips</>}>
      {!history.data ? (
        history.error ? <p className="error">{history.error}</p> : <Spinner />
      ) : !recent.length ? (
        <Empty>No trips in the last 90 days.</Empty>
      ) : (
        <div className="stack-sm">
          <JourneyList journeys={recent} places={places} basis={basis} onOpen={onOpen} />
          <button className="btn wide" onClick={onAll}>
            All trips <ChevronRight size={16} />
          </button>
        </div>
      )}
    </Card>
  );
}

// ---------- one journey ----------

/** One journey: totals, then a timeline of where the car stopped, with each drive between (tap for its map). */
export function JourneyDetail({ journey: j, basis, backLabel, onBack, onTrip }: {
  journey: Journey; basis: FuelBasis | null; backLabel: string; onBack: () => void; onTrip: (t: Trip) => void;
}) {
  const places = usePlaces(journeyPoints([j]));
  const prices = usePrices();
  const f = journeyFuel(j, basis, prices);
  const date = new Date(j.startedAt).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });

  return (
    <div className="stack">
      <button className="link" onClick={onBack}>
        <ChevronRight size={16} style={{ transform: "rotate(180deg)" }} /> {backLabel}
      </button>
      <div>
        <h2 className="title">{journeyTitle(j, places)}</h2>
        <p className="muted">{journeySub(j, places)}</p>
        <p className="muted small">{date} · {timeSpan(j)}</p>
      </div>
      <div className="grid stats">
        <Stat label="Distance" value={`${n(j.km, 1)} km`} sub={`${j.trips.length} ${j.trips.length === 1 ? "drive" : "drives"}`} />
        <Stat label="Driving time" value={duration(j.minutes)} />
        <Stat label="Fuel used" value={f.litres != null ? `${f.estimated ? "≈ " : ""}${n(f.litres, 1)} L` : "—"} />
        <Stat label="Fuel cost" value={f.cost != null ? `${f.estimated ? "≈ " : ""}${rm(f.cost)}` : "—"} sub={f.cost != null ? "At that week’s pump price" : undefined} />
      </div>
      <Card title={<><MapPin size={16} /> Stops and drives</>}>
        <ol className="timeline">
          {j.stops.map((s, i) => {
            const p = places.get(s.loc);
            const st = stay(s);
            return (
              <Fragment key={i}>
                <li className={`tl-stop${i === j.main ? " main" : ""}`}>
                  <span className="tl-dot" aria-hidden />
                  <div className="tl-body">
                    <strong>{stopName(s, places)}</strong>
                    {s.isHome && p && <span className="muted small">{p.name}</span>}
                    <span className="muted small">
                      {i === 0
                        ? `Left ${clock(s.leftAt)}`
                        : s.leftAt == null
                          ? `Arrived ${s.arrivedAt ? dayClock(s.arrivedAt, j.startedAt) : "—"}`
                          : `${s.arrivedAt ? dayClock(s.arrivedAt, j.startedAt) : "—"} – ${dayClock(s.leftAt, j.startedAt)}${st != null ? ` · stayed ${stayText(st)}` : ""}`}
                    </span>
                  </div>
                </li>
                {s.drives.map((t) => (
                  <li key={t.id} className="tl-drive">
                    <button className="list-row" onClick={() => onTrip(t)}>
                      <span>{clock(t.startedAt)}</span>
                      <span className="muted">
                        {n(t.distanceKm, 1)} km · {n(t.durationMin)} min
                        <TripFuelText trip={t} basis={basis} />
                        <ChevronRight size={14} className="inline-icon" />
                      </span>
                    </button>
                  </li>
                ))}
              </Fragment>
            );
          })}
        </ol>
        <p className="muted small tl-note">Tap a drive for its route on the map.</p>
      </Card>
    </div>
  );
}

/** "Home → Fair Park, Ipoh" for one drive. */
export function useTripTitle(trip: Trip, home: Location | null) {
  const places = usePlaces([trip.start, trip.end]);
  const name = (l?: Location | null) => {
    if (home && l && Math.abs(l.latitude - home.latitude) < 0.003 && Math.abs(l.longitude - home.longitude) < 0.003) return "Home";
    const p = places.get(l);
    return p ? p.name : p === undefined ? "…" : "Unknown place";
  };
  return `${name(trip.start)} → ${name(trip.end)}`;
}
