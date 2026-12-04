import { Banknote, BatteryMedium, ChevronDown, Droplet, Fuel, Gauge, Info, Signal, Wrench } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { tripsCost } from "../activity";
import { useHistory } from "../components/TripWeek";
import { loadPrices, rm, tripFuel } from "../fuel";
import type { FuelPrices } from "../types";

import { useCar } from "../car";
import { CarTopView } from "../components/CarTopView";
import { Bar, Card, Dot, Spinner, Stat } from "../components/ui";
import { batteryLevel, bytes, fuelLevel, fuelPercent, label, n, percentLevel, serviceLevel, THRESHOLDS, type Level } from "../format";
import type { Position } from "../types";

/** The monthly estimate scales this many days of driving to a 30-day month. */
const SAMPLE_DAYS = 90;
const MONTH_DAYS = 30;

const POSITIONS: Position[] = ["frontLeft", "frontRight", "rearLeft", "rearRight"];

export function Health() {
  const { status, vehicle, usage, loadUsage, provider, simulate } = useCar();
  useEffect(() => {
    if (usage.data === undefined && !usage.loading && !usage.error) loadUsage();
  }, [usage, loadUsage]);
  if (!status) return null;
  const s = status.status;
  const fuel = fuelPercent(s.fuelLitres, vehicle.fuelTankLitres, s.fuelPercent);
  const used = usage.data?.usedBytes ?? null;
  const left = usage.data?.remainingBytes ?? null;
  const planPct = used != null && left != null && used + left > 0 ? (left / (used + left)) * 100 : null;
  const tyreLevel = (p: Position): Level => {
    const w = s.tyreWarnings?.[p];
    return w == null ? "none" : w ? "bad" : "good";
  };
  const hasTyreFlags = POSITIONS.some((p) => s.tyreWarnings?.[p] != null);

  return (
    <div className="stack">
      <div className="grid two">
        <Card title={<><Fuel size={16} /> Fuel</>}>
          <div className="big-row">
            <span className="big">{fuel.pct != null ? `${n(fuel.pct)}%` : "—"}</span>
            <Dot level={fuelLevel(fuel.pct)} />
          </div>
          <Bar pct={fuel.pct} level={fuelLevel(fuel.pct)} />
          <p className="muted small">
            {s.fuelLitres != null ? `${n(s.fuelLitres, 1)} L` : "—"}
            {vehicle.fuelTankLitres ? ` of ${vehicle.fuelTankLitres} L` : ""} · {s.rangeKm != null ? `${n(s.rangeKm)} km range` : "range —"}
            {fuel.estimated && " · % estimated from the tank size"}
          </p>
        </Card>

        <Card title={<><Wrench size={16} /> Service</>}>
          <div className="big-row">
            <span className="big">{s.serviceDueKm != null ? `${n(s.serviceDueKm)} km` : s.serviceDueDays != null ? `${s.serviceDueDays} d` : "—"}</span>
            <Dot level={serviceLevel(s.serviceDueKm, s.serviceDueDays)} />
          </div>
          <p className="muted small">
            {s.serviceDueKm != null && s.serviceDueKm < 0 ? "Overdue" : "Until the next service"}
            {s.serviceDueDays != null ? ` · ${s.serviceDueDays} days` : " · the car doesn’t report days"}
          </p>
        </Card>

        <Card title={<><BatteryMedium size={16} /> 12 V battery</>}>
          <div className="big-row">
            <span className="big">{s.batteryVoltage != null ? `${n(s.batteryVoltage, 1)} V` : "—"}</span>
            <Dot level={batteryLevel(s.batteryVoltage)} />
          </div>
          <p className="muted small">{s.isEngineOn ? "Engine running: charging voltage is higher" : "Resting voltage"}</p>
        </Card>

        <Card title={<><Signal size={16} /> Car data plan</>}>
          {usage.loading ? (
            <Spinner />
          ) : usage.error ? (
            <p className="muted small">{usage.error}</p>
          ) : usage.data ? (
            <>
              <div className="big-row">
                <span className="big">{bytes(left)}</span>
                <Dot level={percentLevel(planPct)} />
              </div>
              <Bar pct={planPct} level={percentLevel(planPct)} />
              <p className="muted small">left · {bytes(used)} used</p>
            </>
          ) : (
            <p className="muted small">Not available</p>
          )}
        </Card>

        <MonthlyFuel />
      </div>

      <Card title="Tyres">
        <div className="tyres">
          {POSITIONS.map((p) => (
            <div key={p} className={`tyre tyre-${p}`}>
              <span className="tyre-name">{label(p)}</span>
              <span className="tyre-value">
                {s.tyres?.[p] != null ? `${n(s.tyres[p], 0)} kPa` : "—"}
                <Dot level={tyreLevel(p)} />
              </span>
              <span className="muted small">{s.tyres?.[p] != null ? `${n(s.tyres[p]! / 100, 2)} bar · ${n(s.tyres[p]! * 0.145038, 0)} psi` : ""}</span>
            </div>
          ))}
          <div className="tyre-car" aria-hidden />
        </div>
        {!hasTyreFlags && <p className="muted small">Your car doesn’t send tyre-pressure warnings, so no colour is shown.</p>}
      </Card>

      <Card title={<><Gauge size={16} /> Driving</>}>
        <div className="grid stats">
          <Stat label="Odometer" value={s.odometerKm != null ? `${n(s.odometerKm, 1)} km` : "—"} />
          <Stat label="Avg consumption" value={s.avgFuelLPer100km != null ? `${n(s.avgFuelLPer100km, 2)} L/100km` : "—"} />
          <Stat label="Avg speed" value={s.avgSpeedKmh != null ? `${n(s.avgSpeedKmh)} km/h` : "—"} />
          <Stat label="Speed now" value={s.speedKmh != null ? `${n(s.speedKmh)} km/h` : "—"} />
          <Stat label="Engine" value={s.isEngineOn == null ? "—" : s.isEngineOn ? "Running" : "Off"} />
          <Stat label="Engine speed" value={s.engineRpm != null ? `${n(s.engineRpm)} rpm` : "—"} sub={s.engineRpm == null ? "Not valid right now" : undefined} />
          <Stat label="Coolant" value={s.coolantTempC != null ? `${n(s.coolantTempC)}°C` : "—"} sub={s.coolantTempC == null ? "Not valid right now" : undefined} />
          <Stat label="Parking brake" value={s.isParkingBrakeOn == null ? "—" : s.isParkingBrakeOn ? "On" : "Off"} />
        </div>
      </Card>

      <Card title="Doors" action={provider === "demo" ? <span className="muted small">Demo: tap a door to open it</span> : undefined}>
        <CarTopView status={s} onPartClick={provider === "demo" ? simulate : undefined} />
      </Card>

      <Card title="Windows">
        <ul className="kv">
          {Object.entries(s.windows ?? {}).map(([k, v]) => {
            const pos = s.windowPositions?.[k as Position];
            return (
              <li key={k}>
                <span>{label(k)}</span>
                <span>
                  {v}
                  {pos != null && pos > 0 ? ` · ${n(pos)}%` : ""} <Dot level={v === "open" ? "warn" : "good"} />
                </span>
              </li>
            );
          })}
        </ul>
      </Card>

      <details className="card raw">
        <summary>
          <span>All data from the car</span>
          <ChevronDown size={16} />
        </summary>
        <p className="muted small">Every field your car reported, as sent. Codes without a known meaning are shown raw.</p>
        <table>
          <tbody>
            {(status.raw ?? []).map(([k, v]) => (
              <tr key={k}>
                <th>{label(k)}</th>
                <td>{String(v)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>

      <div className="legend">
        <Info size={14} />
        <ul>
          {Object.values(THRESHOLDS).map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/**
 * Monthly fuel use and BUDI95 cost, estimated from the last 90 days of trips (the shared trip history) scaled to
 * 30 days. Refuel trips count at their estimate; trips without a usable reading aren't counted, which lowers it.
 */
function MonthlyFuel() {
  const { history, basis } = useHistory();
  const [prices, setPrices] = useState<FuelPrices>();
  const [priceError, setPriceError] = useState<string>();
  useEffect(() => {
    loadPrices().then(setPrices, (e) => setPriceError((e as Error).message));
  }, []);
  const m = useMemo(() => {
    if (!history.data) return null;
    // History starts at least 90 days back, and further after swiping through older weeks; only the last 90 days count.
    const cutoff = Date.now() - SAMPLE_DAYS * 86_400_000;
    const trips = history.data.filter((t) => t.startedAt >= cutoff);
    let litres = 0, km = 0, estimated = 0, unmeasured = 0;
    for (const t of trips) {
      km += t.distanceKm ?? 0;
      const f = tripFuel(t, basis);
      if (!f) unmeasured++;
      else {
        litres += f.litres;
        if (f.estimated) estimated++;
      }
    }
    const scale = MONTH_DAYS / SAMPLE_DAYS;
    const cost = prices ? tripsCost(trips, basis, prices.weeks) : null;
    return { trips: trips.length, litres: litres * scale, km: km * scale, estimated, unmeasured, cost: cost && { ...cost, cost: cost.cost * scale, ron95: cost.ron95 * scale } };
  }, [history.data, basis, prices]);

  const loading = <Spinner />;
  const approx = m?.estimated ? "≈ " : "";
  const basisNote = m && `From ${m.trips} ${m.trips === 1 ? "trip" : "trips"} in the last ${SAMPLE_DAYS} days`;

  return (
    <>
      <Card title={<><Droplet size={16} /> Fuel per month</>}>
        {history.error ? (
          <p className="muted small">{history.error}</p>
        ) : !m ? (
          loading
        ) : (
          <>
            <div className="big-row">
              <span className="big">{approx}{n(m.litres, 1)} L</span>
            </div>
            <p className="muted small">
              ≈ {n(m.km)} km a month · {basisNote}, scaled to {MONTH_DAYS} days
              {m.unmeasured > 0 && ` · ${m.unmeasured} without a usable fuel reading aren’t counted`}
            </p>
          </>
        )}
      </Card>

      <Card title={<><Banknote size={16} /> BUDI95 cost per month</>}>
        {history.error || priceError ? (
          <p className="muted small">{history.error ?? priceError}</p>
        ) : !m?.cost ? (
          loading
        ) : (
          <>
            <div className="big-row">
              <span className="big">{approx}{rm(m.cost.cost)}</span>
            </div>
            <p className="muted small">
              {m.cost.ron95 > m.cost.cost + 0.005 && <>{rm(m.cost.ron95)} at the unsubsidised RON95 price · </>}
              Each trip’s litres × that week’s pump price, {MONTH_DAYS}-day average of the last {SAMPLE_DAYS} days. The monthly BUDI95 quota isn’t applied.
            </p>
          </>
        )}
      </Card>
    </>
  );
}
