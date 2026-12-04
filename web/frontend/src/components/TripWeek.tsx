import { ArrowDown, ArrowUp, BarChart3, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";

import { addDays, barDays, change, duration, periodStats, spanLabel, tripsCost, weekLabel, weekStart, weekStats, type Metric, type Stats } from "../activity";
import { useCar } from "../car";
import { n, rangeMs } from "../format";
import { fuelBasis, loadPrices, rm } from "../fuel";
import type { FuelPrices, TripRange } from "../types";
import { Card, Segmented, Spinner, Stat } from "./ui";
import { fmtMetric, WeekChart } from "./WeekChart";

/** How far back the activity chart can be swiped. */
const MAX_WEEKS_BACK = 52;
/** Horizontal drag, in px, that turns the week. */
const SWIPE_PX = 50;

/** History (90 days by default) plus the basis used to estimate refuel trips. Loads on first use. */
export function useHistory(since?: number) {
  const { history, loadHistory, status } = useCar();
  useEffect(() => {
    if (history.loading || history.error) return;
    if (!history.data || (since != null && (history.since ?? Infinity) > since)) loadHistory(since);
  }, [history, loadHistory, since]);
  const basis = useMemo(() => fuelBasis(status?.status.avgFuelLPer100km, history.data), [status?.status.avgFuelLPer100km, history.data]);
  const covered = history.data != null && (since == null || (history.since ?? Infinity) <= since);
  return { history, basis, covered };
}

export function Delta({ pct, label = "from last week" }: { pct: number | null; label?: string }) {
  if (pct == null) return <span className="delta muted">no driving {label.replace(/^from /, "")}</span>;
  const r = Math.round(pct);
  if (r === 0) return <span className="delta">same as {label.replace(/^from /, "")}</span>;
  return (
    <span className="delta">
      {r > 0 ? <ArrowUp size={13} aria-label="up" /> : <ArrowDown size={13} aria-label="down" />}
      {Math.abs(r)}% {label}
    </span>
  );
}

/** A labelled headline number. `inline` puts the change on the right of the number instead of under it. */
function Figure({ label, value, delta, inline }: { label: string; value: ReactNode; delta?: ReactNode; inline?: boolean }) {
  return (
    <div className={`figure${inline ? " inline" : ""}`}>
      <span className="muted small">{label}</span>
      <span className="figure-value">{value}</span>
      {delta}
    </div>
  );
}

/** Totals for the tapped bar: a day, or a week (with its dates, and its day count when cut by the range). */
function BarReadout({ stats, index }: { stats: Stats; index: number | null }) {
  if (index == null) return <p className="day-readout muted small">Tap a {stats.unit} for its totals.</p>;
  const b = stats.bars[index];
  const est = b.segments.some((s) => s.estimated);
  const days = barDays(b);
  return (
    <p className="day-readout small">
      <b>
        {stats.unit === "day"
          ? new Date(b.start).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })
          : `${b.label} · ${spanLabel(b.start, b.end, false)}${days < 7 ? ` (${days} ${days === 1 ? "day" : "days"})` : ""}`}
      </b>
      {" · "}
      {b.trips} {b.trips === 1 ? "trip" : "trips"} · {n(b.km, 1)} km · {est ? "≈ " : ""}{n(b.litres, 1)} L · {duration(b.minutes)}
    </p>
  );
}

const METRICS: { value: Metric; label: string }[] = [{ value: "km", label: "Distance" }, { value: "L", label: "Fuel" }, { value: "min", label: "Time" }];
const metricName = (m: Metric) => (m === "km" ? "distance" : m === "L" ? "fuel" : "driving time");
const approxL = (s: Stats, text: string) => `${s.estimatedL ? "≈ " : ""}${text}`;

/** The headline average (per day, or per week for week bars) with its change, then the chart. */
function ChartBody({ cur, prev, metric, selected, onSelect, deltaLabel }: {
  cur: Stats; prev: Stats; metric: Metric; selected: number | null; onSelect: (i: number | null) => void; deltaLabel: string;
}) {
  const v = cur.barAvg[metric];
  return (
    <>
      <Figure
        inline
        label={`${cur.unit === "day" ? "Daily" : "Weekly"} ${metricName(metric)}${cur.unit === "week" ? " (average)" : ""}`}
        value={metric === "L" ? approxL(cur, fmtMetric(v, "L")) : fmtMetric(v, metric)}
        delta={<Delta pct={change(cur.avg[metric], prev.avg[metric])} label={deltaLabel} />}
      />
      <WeekChart stats={cur} metric={metric} selected={selected} onSelect={onSelect} />
    </>
  );
}


/** Location overview: this week's daily averages against last week's, and the week as a chart. */
export function TripAverage({ onOpen }: { onOpen: () => void }) {
  const { history, basis } = useHistory();
  const [metric, setMetric] = useState<"km" | "L">("km");
  const [day, setDay] = useState<number | null>(null);
  const now = Date.now();
  const start = weekStart(now);
  const { cur, prev } = useMemo(() => {
    const trips = history.data ?? [];
    return { cur: weekStats(trips, start, basis, now), prev: weekStats(trips, addDays(start, -7), basis, now) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history.data, start, basis]);

  return (
    <Card
      title={<><BarChart3 size={16} /> Trip average</>}
      action={<Segmented ariaLabel="Chart shows" value={metric} onChange={setMetric} options={[{ value: "km", label: "km" }, { value: "L", label: "L" }]} />}
    >
      {!history.data ? (
        history.error ? <p className="error">{history.error}</p> : <Spinner />
      ) : (
        <div className="stack-sm">
          <div className="figures">
            <Figure label="Daily distance" value={fmtMetric(cur.avg.km, "km")} delta={<Delta pct={change(cur.avg.km, prev.avg.km)} />} />
            <Figure label="Daily fuel" value={`${cur.estimatedL ? "≈ " : ""}${fmtMetric(cur.avg.L, "L")}`} delta={<Delta pct={change(cur.avg.L, prev.avg.L)} />} />
          </div>
          <WeekChart stats={cur} metric={metric} selected={day} onSelect={setDay} />
          <BarReadout stats={cur} index={day} />
          <p className="muted small">
            This week from Monday, against last week’s daily average. The dashed line is this week’s average.
          </p>
          <button className="btn wide" onClick={onOpen}>
            See all trip activity <ChevronRight size={16} />
          </button>
        </div>
      )}
    </Card>
  );
}

/**
 * Trip activity chart, following the date range: 7 days shows one Monday-start week (a bar per day, swipe for
 * earlier weeks); 30, 90 and custom ranges show a bar per week of the range (W1, W2, …).
 */
export function ActivityCard({ range }: { range: TripRange }) {
  const [metric, setMetric] = useState<Metric>("km");
  return range.preset === "7" ? <WeekView metric={metric} setMetric={setMetric} /> : <PeriodView range={range} metric={metric} setMetric={setMetric} />;
}

function WeekView({ metric, setMetric }: { metric: Metric; setMetric: (m: Metric) => void }) {
  const [back, setBack] = useState(0);
  const [day, setDay] = useState<number | null>(null);
  const [slide, setSlide] = useState<"older" | "newer" | null>(null);
  const [prices, setPrices] = useState<FuelPrices>();
  useEffect(() => {
    loadPrices().then(setPrices, () => {});
  }, []);

  const now = Date.now();
  const start = addDays(weekStart(now), -7 * back);
  // The week before is needed for the comparison.
  const { history, basis, covered } = useHistory(addDays(start, -7));
  const { cur, prev, cost } = useMemo(() => {
    const trips = history.data ?? [];
    const end = addDays(start, 7);
    const inWeek = trips.filter((t) => t.startedAt >= start && t.startedAt < end);
    return {
      cur: weekStats(trips, start, basis, now),
      prev: weekStats(trips, addDays(start, -7), basis, now),
      cost: prices ? tripsCost(inWeek, basis, prices.weeks) : null,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history.data, start, basis, prices]);

  const go = (dir: "older" | "newer") => {
    if (dir === "older" ? back >= MAX_WEEKS_BACK : back <= 0) return;
    setBack((b) => b + (dir === "older" ? 1 : -1));
    setSlide(dir);
    setDay(null);
  };

  // Swipe: dragging the chart right reveals the earlier week on its left, like scrolling back along a timeline.
  const drag = useRef<{ x: number; y: number; on: boolean; moved: boolean } | null>(null);
  const [dx, setDx] = useState(0);
  const onDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, on: false, moved: false };
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const ddx = e.clientX - d.x, ddy = e.clientY - d.y;
    if (!d.on) {
      if (Math.abs(ddy) > 10 && Math.abs(ddy) > Math.abs(ddx)) return void (drag.current = null); // vertical scroll
      if (Math.abs(ddx) < 8) return;
      d.on = d.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    // Resist past the newest week.
    setDx(back === 0 && ddx < 0 ? ddx / 4 : ddx);
  };
  const onUp = () => {
    const d = drag.current;
    if (d?.on) {
      if (dx > SWIPE_PX) go("older");
      else if (dx < -SWIPE_PX) go("newer");
    }
    setDx(0);
    // Keep `moved` for the click that follows this pointerup, then forget the drag.
    setTimeout(() => (drag.current = null), 0);
  };

  const title = back === 0 ? "This week" : back === 1 ? "Last week" : `${back} weeks ago`;
  const fuelText = (v: number) => approxL(cur, `${n(v, 1)} L`);
  const consumption = cur.measuredKm > 0 ? (cur.measuredL / cur.measuredKm) * 100 : null;

  return (
    <Card title={<><BarChart3 size={16} /> Activity</>}>
      <div className="stack-sm">
        <div className="week-title">
          <strong>{title}</strong>
          <span className="muted small">{weekLabel(start)}</span>
        </div>
        <Segmented ariaLabel="Chart shows" value={metric} onChange={setMetric} options={METRICS} />

        <div
          className="swipe"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onClickCapture={(e) => drag.current?.moved && e.stopPropagation()}
          tabIndex={0}
          aria-label="Week chart. Left and right arrow keys change the week."
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") go("older");
            else if (e.key === "ArrowRight") go("newer");
          }}
        >
          <div
            key={start}
            className={`swipe-pane${dx ? " dragging" : ""}${slide && !dx ? ` slide-${slide}` : ""}`}
            style={dx ? { transform: `translateX(${dx}px)` } : undefined}
          >
            {!covered ? (
              history.error ? <p className="error">{history.error} Press Refresh to try again.</p> : <div className="center-pad"><Spinner /></div>
            ) : (
              <ChartBody cur={cur} prev={prev} metric={metric} selected={day} onSelect={setDay} deltaLabel="from the week before" />
            )}
          </div>
        </div>
        {covered && <BarReadout stats={cur} index={day} />}
        <p className="muted small">Swipe the chart right for earlier weeks, left to come back. Weeks start on Monday.</p>

        {covered && (
          <div className="grid stats">
            <Stat label="Driving time" value={duration(cur.minutes)} sub={`${n(cur.trips)} ${cur.trips === 1 ? "trip" : "trips"}`} />
            <Stat label="Distance" value={`${n(cur.km, 1)} km`} sub={`${fmtMetric(cur.avg.km, "km")} a day`} />
            <Stat
              label="Fuel used"
              value={cur.trips ? fuelText(cur.litres) : "—"}
              sub={cur.unmeasured ? `${cur.unmeasured} ${cur.unmeasured === 1 ? "trip" : "trips"} without a reading` : cur.estimatedL ? `Incl. ≈ ${n(cur.estimatedL, 1)} L estimated` : undefined}
            />
            <Stat label="Avg consumption" value={consumption != null ? `${n(consumption, 1)} L/100 km` : "—"} sub={consumption ? `${n(100 / consumption, 1)} km/L` : undefined} />
            <Stat
              label="Fuel cost · BUDI95"
              value={cost ? `${cur.estimatedL ? "≈ " : ""}${rm(cost.cost)}` : "—"}
              sub={cost && cost.ron95 > cost.cost + 0.005 ? `${rm(cost.ron95)} at unsubsidised RON95` : !prices ? "Prices not loaded" : undefined}
            />
            <Stat label="Avg speed" value={cur.minutes > 0 ? `${n(cur.km / (cur.minutes / 60))} km/h` : "—"} sub="While driving" />
          </div>
        )}
      </div>
    </Card>
  );
}

/** 30 / 90 days or a custom range: a bar per week, against the same number of days just before the range. */
function PeriodView({ range, metric, setMetric }: { range: TripRange; metric: Metric; setMetric: (m: Metric) => void }) {
  const [sel, setSel] = useState<number | null>(null);
  const now = Date.now();
  const r = rangeMs(range, now);
  const start = r.start;
  const end = addDays(r.end, 1); // midnight after the last day
  const days = Math.round((end - start) / 86_400_000);
  const prevStart = addDays(start, -days);
  const { history, basis, covered } = useHistory(prevStart);
  const { cur, prev } = useMemo(() => {
    const trips = history.data ?? [];
    return { cur: periodStats(trips, start, end, basis, now), prev: periodStats(trips, prevStart, start, basis, now) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history.data, start, end, prevStart, basis]);
  useEffect(() => setSel(null), [start, end]);

  const first = cur.bars[0], last = cur.bars[cur.bars.length - 1];
  const cut = [first, last].filter((b, i, a) => barDays(b) < 7 && a.indexOf(b) === i).map((b) => b.label);

  return (
    <Card title={<><BarChart3 size={16} /> Activity</>}>
      <div className="stack-sm">
        <div className="week-title">
          <strong>{range.preset === "custom" ? `${days} ${days === 1 ? "day" : "days"}` : `Last ${range.preset} days`}</strong>
          <span className="muted small">{spanLabel(start, end)}</span>
        </div>
        <Segmented ariaLabel="Chart shows" value={metric} onChange={setMetric} options={METRICS} />
        {!covered ? (
          history.error ? <p className="error">{history.error} Press Refresh to try again.</p> : <div className="center-pad"><Spinner /></div>
        ) : (
          <>
            <ChartBody
              cur={cur}
              prev={prev}
              metric={metric}
              selected={sel}
              onSelect={setSel}
              deltaLabel={range.preset === "custom" ? `from the ${days} days before` : `from the previous ${days} days`}
            />
            <BarReadout stats={cur} index={sel} />
            <p className="muted small">
              One bar per week, Monday to Sunday. The dashed line is the average week.
              {cut.length > 0 && ` ${cut.join(" and ")} ${cut.length === 1 ? "is a partial week" : "are partial weeks"}.`}
            </p>
          </>
        )}
      </div>
    </Card>
  );
}
