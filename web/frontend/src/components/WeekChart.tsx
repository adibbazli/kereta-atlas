import { useId } from "react";

import { duration, metricOf, spanLabel, type Metric, type Stats } from "../activity";
import { n } from "../format";

export const UNIT: Record<Metric, string> = { km: "km", L: "L", min: "min" };
export const fmtMetric = (v: number, m: Metric, withUnit = true) =>
  m === "min" ? duration(v) : `${n(v, m === "L" || v < 10 ? 1 : 0)}${withUnit ? ` ${UNIT[m]}` : ""}`;

const W = 340, H = 168, PAD_L = 4, PAD_R = 52, PAD_T = 16, PAD_B = 24;
const PLOT_W = W - PAD_L - PAD_R, PLOT_H = H - PAD_T - PAD_B;
const GAP = 2; // surface gap between stacked segments
/** Narrowest room per axis label before labels are thinned out (svg units). */
const LABEL_W = 22;

/** A round axis top just above `v` (1, 1.5, 2, 2.5, 3, 4, 5, 6, 8 × 10^k), so bars use most of the height. */
function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => s * p >= v) ?? 10) * p;
}

/**
 * Bars stacked by trip (day bars) or by day (week bars), with a dashed line at the average per bar.
 * Fuel stacks lighten litres estimated for refuel trips. Tapping or hovering a bar selects it.
 */
export function WeekChart({
  stats,
  metric,
  selected,
  onSelect,
}: {
  stats: Stats;
  metric: Metric;
  selected?: number | null;
  onSelect?: (bar: number | null) => void;
}) {
  const clip = useId();
  const { bars } = stats;
  const totals = bars.map((b) => metricOf(b, metric));
  const avg = stats.barAvg[metric];
  const top = niceMax(Math.max(...totals, avg) * 1.08);
  const y = (v: number) => PAD_T + PLOT_H - (v / top) * PLOT_H;
  const slot = PLOT_W / bars.length;
  const barW = Math.max(2, Math.min(30, slot * 0.58));
  // With many weeks, label every k-th bar (always the last, the most recent).
  const every = Math.max(1, Math.ceil(LABEL_W / slot));
  const showLabel = (i: number) => (bars.length - 1 - i) % every === 0;
  const segValue = (s: Stats["bars"][number]["segments"][number]) => (metric === "km" ? s.km : metric === "L" ? s.litres ?? 0 : s.minutes);
  const what = metric === "km" ? "distance" : metric === "L" ? "fuel" : "driving time";

  return (
    <svg
      className="week-chart"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`${stats.unit === "day" ? "Daily" : "Weekly"} ${what}: ${bars
        .map((b, i) => `${stats.unit === "day" ? b.label : `${b.label} (${spanLabel(b.start, b.end, false)})`} ${b.future ? "–" : fmtMetric(totals[i], metric)}`)
        .join(", ")}. Average ${fmtMetric(avg, metric)} per ${stats.unit}.`}
      onMouseLeave={() => onSelect?.(null)}
    >
      <line className="wc-grid" x1={PAD_L} x2={PAD_L + PLOT_W} y1={y(top)} y2={y(top)} />
      <text className="wc-axis" x={PAD_L + PLOT_W + 6} y={y(top) + 4}>{fmtMetric(top, metric)}</text>
      <line className="wc-base" x1={PAD_L} x2={PAD_L + PLOT_W} y1={y(0)} y2={y(0)} />

      {bars.map((b, i) => {
        const cx = PAD_L + slot * i + slot / 2;
        const x = cx - barW / 2;
        const total = totals[i];
        const dim = selected != null && selected !== i;
        let acc = 0;
        return (
          <g key={b.start} className={dim ? "wc-dim" : undefined}>
            <clipPath id={`${clip}-${i}`}>
              <rect x={x} y={y(total)} width={barW} height={Math.max(0, y(0) - y(total)) + 4} rx={Math.min(4, barW / 2)} />
            </clipPath>
            <g clipPath={`url(#${clip}-${i})`}>
              {b.segments.map((s, k) => {
                const v = segValue(s);
                if (v <= 0) return null;
                const y0 = y(acc);
                acc += v;
                // The gap comes off the top of every segment but the last, so stacks read as separate pieces.
                const gap = acc < total - 1e-9 ? GAP : 0;
                const h = Math.max(0.5, y0 - y(acc) - gap);
                return <rect key={k} className={metric === "L" && s.estimated ? "wc-bar wc-est" : "wc-bar"} x={x} y={y0 - h} width={barW} height={h} />;
              })}
            </g>
            {showLabel(i) && (
              <text className={`wc-day${b.current ? " wc-today" : ""}${b.future ? " wc-future" : ""}`} x={cx} y={H - 6} textAnchor="middle">
                {b.label}
              </text>
            )}
            {onSelect && !b.future && (
              <rect
                className="wc-hit"
                x={PAD_L + slot * i}
                y={0}
                width={slot}
                height={H}
                onPointerEnter={(e) => e.pointerType !== "touch" && onSelect(i)}
                // Select, never toggle: with a mouse, hovering has already selected this bar before the click.
                onClick={() => onSelect(i)}
              />
            )}
          </g>
        );
      })}

      {stats.elapsed > 0 && (
        <g className="wc-avg" pointerEvents="none">
          <line x1={PAD_L} x2={PAD_L + PLOT_W} y1={y(avg)} y2={y(avg)} />
          <text x={PAD_L + PLOT_W + 6} y={y(avg) + 4}>avg</text>
        </g>
      )}
    </svg>
  );
}
