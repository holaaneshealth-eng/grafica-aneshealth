import { useMemo, type ReactNode, type MouseEvent } from "react";
import type { CaseState } from "../domain/events";
import { hhmm } from "../utils/time";
import { formatNum } from "../domain/calculations";
import { infusionChangeLabel } from "../domain/infusionLabel";

interface Props {
  cs: CaseState;
  light?: boolean;
  big?: boolean; // imagen embebida: textos y símbolos más grandes y legibles
  hideLegend?: boolean; // oculta la leyenda (imagen simplificada)
  onTimeClick?: (iso: string) => void;
}

const PALETTE = ["#0ea5e9", "#f59e0b", "#22c55e", "#ec4899", "#8b5cf6", "#14b8a6", "#f97316", "#6366f1", "#d946ef", "#84cc16", "#ef4444"];

// Constantes representadas en la gráfica (se excluyen de la tabla seriada).
// SpO2 se retira de la gráfica y pasa a la cronología de constantes.
export const CHARTED = new Set(["FC", "TAS", "TAD", "TAM", "PAIS", "PAID", "PAIM"]);

// Abreviaturas de hitos frecuentes para rotularlos de forma legible en la gráfica.
const MS_CODES: { match: RegExp; code: string }[] = [
  { match: /salida/i, code: "SAL" }, // antes que "entrada" para no confundir "Salida de quirófano"
  { match: /entrada/i, code: "ENT" },
  { match: /inicio.*anest/i, code: "IAN" },
  { match: /fin.*anest/i, code: "FAN" },
  { match: /inicio.*cirug|incisi[oó]n/i, code: "INC" },
  { match: /fin.*cirug|cierre/i, code: "FIN" },
  { match: /monitor/i, code: "MON" },
  { match: /preox/i, code: "PRE" },
  { match: /inducc/i, code: "IND" },
  { match: /intub/i, code: "IOT" },
  { match: /mascarilla|lar[ií]ngea|lma/i, code: "LMA" },
  { match: /extub/i, code: "EXT" },
  { match: /despertar|educci[oó]n/i, code: "DES" },
  { match: /torniquete/i, code: "TQ" },
  { match: /clampaje|clamp/i, code: "CLP" },
  { match: /reclut/i, code: "MR" },
];

function milestoneCode(label: string): string {
  for (const c of MS_CODES) if (c.match.test(label)) return c.code;
  // Personalizado: iniciales de hasta 3 palabras significativas.
  const code = label
    .replace(/[^0-9A-Za-zÁÉÍÓÚÜÑáéíóúüñ ]/g, "")
    .split(/\s+/)
    .filter((w) => w.length > 1)
    .slice(0, 3)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
  return code || label.slice(0, 3).toUpperCase() || "H";
}

function col(code: string, light?: boolean): string {
  const dark: Record<string, string> = { TAS: "#f87171", TAD: "#fb923c", TAM: "#facc15", FC: "#34d399", SPO2: "#38bdf8" };
  const lite: Record<string, string> = { TAS: "#dc2626", TAD: "#ea580c", TAM: "#b45309", FC: "#059669", SPO2: "#0284c7" };
  return (light ? lite : dark)[code] ?? "#14b8a6";
}

const W = 1000;
const padR = 16;

export function AnesthesiaChart({ cs, light, big, hideLegend, onTimeClick }: Props) {
  const gridColor = light ? "#e2e2e2" : "#2a3742";
  const axisText = light ? "#555" : "#9fb0bf";
  const strong = light ? "#222" : "#e8eef4";

  // Escalas para el modo "big": textos, símbolos y trazos mayores + más espacio,
  // pensados para que la imagen siga siendo legible embebida y reducida en SAP.
  const fs = (n: number) => (big ? Math.round(n * 1.55 * 10) / 10 : n);
  const ss = big ? 1.5 : 1; // factor de símbolos
  const sw = big ? 1.5 : 1; // factor de trazos
  const padL = big ? 156 : 116;
  const topBand = big ? 64 : 52;
  const hemoH = big ? 244 : 200;
  const laneH = big ? 46 : 32;
  const hemoTop = topBand;
  const hemoBottom = hemoTop + hemoH;
  const lanesTop = hemoBottom + (big ? 34 : 26);
  const maxName = big ? 13 : 17;

  const model = useMemo(() => {
    const allVitals = cs.vitals.slice().sort((a, b) => a.at.localeCompare(b.at));
    const drugs = Array.from(new Set([...cs.boluses.map((b) => b.drug), ...cs.infusions.map((i) => i.drug)]));
    const times: number[] = [new Date(cs.createdAt).getTime()];
    allVitals.forEach((v) => times.push(new Date(v.at).getTime()));
    cs.boluses.forEach((b) => times.push(new Date(b.at).getTime()));
    cs.infusions.forEach((i) => {
      times.push(new Date(i.startedAt).getTime());
      (i.changes ?? []).forEach((c) => times.push(new Date(c.at).getTime()));
      if (i.stoppedAt) times.push(new Date(i.stoppedAt).getTime());
    });
    cs.milestones.forEach((m) => times.push(new Date(m.at).getTime()));
    cs.incidents.forEach((i) => times.push(new Date(i.at).getTime()));
    const end = cs.endedAt ? new Date(cs.endedAt).getTime() : Date.now();
    times.push(end);
    // La gráfica se acota al rango [entrada a quirófano, salida de quirófano] si existen
    // esos hitos; fuera de ese intervalo no se plasma ningún dato.
    const entradaMs = cs.milestones.find((m) => /entrada/i.test(m.label));
    const salidaMs = cs.milestones.find((m) => /salida/i.test(m.label));
    const rawT0 = Math.min(...times);
    const rawT1 = Math.max(...times, rawT0 + 60000);
    let t0 = entradaMs ? new Date(entradaMs.at).getTime() : rawT0;
    let t1 = salidaMs ? new Date(salidaMs.at).getTime() : rawT1;
    if (t1 <= t0) t1 = t0 + 60000; // salvaguarda ante horas incoherentes
    const inRange = (iso: string) => {
      const t = new Date(iso).getTime();
      return t >= t0 - 1000 && t <= t1 + 1000;
    };
    const vitals = allVitals.filter((v) => inRange(v.at));
    let maxVal = 160;
    vitals.forEach((v) => ["TAS", "TAM", "FC", "TAD", "PAIS", "PAIM"].forEach((k) => {
      const nn = v.values[k];
      if (typeof nn === "number" && nn > maxVal) maxVal = nn;
    }));
    return { vitals, drugs, t0, t1, span: Math.max(1, t1 - t0), yMax: Math.ceil((maxVal + 10) / 20) * 20, inRange };
  }, [cs]);

  const lanesBottom = lanesTop + model.drugs.length * laneH;
  const totalH = lanesBottom + (big ? 40 : 28);
  const X = (iso: string) => padL + ((new Date(iso).getTime() - model.t0) / model.span) * (W - padL - padR);
  const Xn = (t: number) => padL + ((t - model.t0) / model.span) * (W - padL - padR);
  const Y = (v: number) => hemoBottom - (v / model.yMax) * hemoH;
  const clampX = (x: number) => Math.min(W - padR, Math.max(padL, x));

  if (model.vitals.length === 0 && model.drugs.length === 0) {
    return <div className="empty">Aún no hay datos para la gráfica.</div>;
  }

  const hlines: number[] = [];
  for (let g = 0; g <= model.yMax; g += 40) hlines.push(g);
  const TICKS = 6;
  const ticks = Array.from({ length: TICKS + 1 }, (_, i) => model.t0 + (model.span * i) / TICKS);
  const events = [
    ...cs.milestones.map((m) => ({ at: m.at, code: milestoneCode(m.label), full: m.label, color: light ? "#0e7c7b" : "#2dd4bf" })),
    ...cs.incidents.map((i) => ({ at: i.at, code: "⚠", full: "Incidencia", color: "#ef4444" })),
  ]
    .filter((ev) => model.inRange(ev.at))
    .sort((a, b) => a.at.localeCompare(b.at));
  // Leyenda de hitos: código -> etiqueta (solo hitos, sin duplicados).
  const milestoneLegend = Array.from(new Map(cs.milestones.map((m) => [milestoneCode(m.label), m.label])).entries());
  const tamPts = model.vitals.filter((v) => typeof v.values.TAM === "number").map((v) => `${X(v.at)},${Y(v.values.TAM)}`);

  function handleClick(e: MouseEvent<SVGSVGElement>) {
    if (!onTimeClick) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const vbX = ((e.clientX - rect.left) / rect.width) * W;
    const t = model.t0 + ((vbX - padL) / (W - padL - padR)) * model.span;
    onTimeClick(new Date(Math.min(model.t1, Math.max(model.t0, t))).toISOString());
  }

  return (
    <div style={{ overflowX: light ? "visible" : "auto", width: "100%" }}>
      <svg
        viewBox={`0 0 ${W} ${totalH}`}
        preserveAspectRatio="xMinYMin meet"
        style={{ display: "block", height: "auto", width: "100%", minWidth: light ? undefined : 880, cursor: onTimeClick ? "crosshair" : "default" }}
        onClick={handleClick}
      >
        {/* Rejilla horizontal + valores */}
        {hlines.map((g) => (
          <g key={"h" + g}>
            <line x1={padL} y1={Y(g)} x2={W - padR} y2={Y(g)} stroke={gridColor} strokeWidth={0.6} />
            <text x={padL - 6} y={Y(g) + 4} fontSize={fs(11)} fill={axisText} textAnchor="end">
              {g}
            </text>
          </g>
        ))}
        <line x1={padL} y1={Y(65)} x2={W - padR} y2={Y(65)} stroke="#ef4444" strokeWidth={0.6} strokeDasharray="4 3" opacity={0.55} />

        {/* Ticks verticales de tiempo */}
        {ticks.map((t, i) => (
          <line key={"v" + i} x1={Xn(t)} y1={hemoTop} x2={Xn(t)} y2={lanesBottom} stroke={gridColor} strokeWidth={0.6} />
        ))}

        {/* Eventos: línea vertical + código arriba */}
        {events.map((ev, i) => (
          <g key={"ev" + i}>
            <line x1={X(ev.at)} y1={hemoTop} x2={X(ev.at)} y2={lanesBottom} stroke={ev.color} strokeWidth={1 * sw} strokeDasharray="3 2" opacity={0.85} />
            <text x={X(ev.at)} y={hemoTop - (big ? 9 : 6)} fontSize={fs(13)} fontWeight={700} fill={ev.color} textAnchor="middle">
              {ev.code}
            </text>
          </g>
        ))}

        {/* Tendencia TAM */}
        {tamPts.length > 1 && <polyline points={tamPts.join(" ")} fill="none" stroke={col("TAM", light)} strokeWidth={1.8 * sw} opacity={0.9} />}

        {/* Constantes hemodinámicas */}
        {model.vitals.map((v, i) => {
          const x = X(v.at);
          const els: ReactNode[] = [];
          const tas = v.values.TAS;
          const tad = v.values.TAD;
          const cap = 3.5 * ss;
          if (typeof tas === "number" && typeof tad === "number") {
            els.push(<line key="ta" x1={x} y1={Y(tad)} x2={x} y2={Y(tas)} stroke={col("TAS", light)} strokeWidth={1.6 * sw} />);
            els.push(<line key="c1" x1={x - cap} y1={Y(tas)} x2={x + cap} y2={Y(tas)} stroke={col("TAS", light)} strokeWidth={1.6 * sw} />);
            els.push(<line key="c2" x1={x - cap} y1={Y(tad)} x2={x + cap} y2={Y(tad)} stroke={col("TAD", light)} strokeWidth={1.6 * sw} />);
          }
          if (typeof v.values.TAM === "number") els.push(<circle key="tam" cx={x} cy={Y(v.values.TAM)} r={2.7 * ss} fill={col("TAM", light)} />);
          // PA invasiva: barra azul con extremos en triángulo + cuadrado hueco (media).
          const ibpColor = light ? "#2563eb" : "#60a5fa";
          const pais = v.values.PAIS;
          const paid = v.values.PAID;
          const paim = v.values.PAIM;
          const t = 3 * ss;
          if (typeof pais === "number" && typeof paid === "number") {
            els.push(<line key="ibp" x1={x} y1={Y(paid)} x2={x} y2={Y(pais)} stroke={ibpColor} strokeWidth={1.6 * sw} />);
            els.push(<path key="ibps" d={`M${x} ${Y(pais) - t}L${x + t} ${Y(pais)}L${x - t} ${Y(pais)}Z`} fill={ibpColor} />);
            els.push(<path key="ibpd" d={`M${x} ${Y(paid) + t}L${x + t} ${Y(paid)}L${x - t} ${Y(paid)}Z`} fill={ibpColor} />);
          }
          if (typeof paim === "number") {
            const r = 2.4 * ss;
            els.push(<rect key="ibpm" x={x - r} y={Y(paim) - r} width={r * 2} height={r * 2} fill="none" stroke={ibpColor} strokeWidth={1.4 * sw} />);
          }
          if (typeof v.values.FC === "number") {
            const y = Y(v.values.FC);
            const d = 3.6 * ss;
            els.push(<path key="fc" d={`M${x} ${y - d}L${x + d} ${y}L${x} ${y + d}L${x - d} ${y}Z`} fill={col("FC", light)} />);
          }
          return <g key={i}>{els}</g>;
        })}

        {/* Separador de fármacos */}
        <line x1={padL} y1={lanesTop - 10} x2={W - padR} y2={lanesTop - 10} stroke={gridColor} strokeWidth={1 * sw} />

        {/* Carriles de fármacos */}
        {model.drugs.map((drug, idx) => {
          const color = PALETTE[idx % PALETTE.length];
          const y = lanesTop + idx * laneH + laneH / 2;
          const boluses = cs.boluses.filter((b) => b.drug === drug && model.inRange(b.at));
          const infusions = cs.infusions.filter((i) => i.drug === drug);
          const half = 4 * ss;
          return (
            <g key={drug}>
              <text x={4} y={y + 4} fontSize={fs(12.5)} fill={strong} fontWeight={700}>
                {drug.length > maxName ? drug.slice(0, maxName - 1) + "…" : drug}
              </text>
              {infusions.map((inf) => {
                const x1 = clampX(X(inf.startedAt));
                const x2 = clampX(inf.stoppedAt ? X(inf.stoppedAt) : Xn(model.t1));
                const changes = (inf.changes ?? []).filter((c) => !c.stop);
                return (
                  <g key={inf.id}>
                    <rect x={x1} y={y - half} width={Math.max(1.5, x2 - x1)} height={half * 2} rx={3} fill={color} opacity={0.6} />
                    {changes.map((c, ci) => (
                      <text key={ci} x={clampX(X(c.at))} y={y - (big ? 13 : 9)} fontSize={fs(11.5)} fontWeight={600} fill={color} textAnchor="middle">
                        {inf.fluid ? `${inf.volumeMl ?? 500}ml` : infusionChangeLabel(inf, c, ci === 0)}
                      </text>
                    ))}
                  </g>
                );
              })}
              {boluses.map((b, bi) => {
                const x = clampX(X(b.at));
                const ly = bi % 2 === 0 ? y - (big ? 13 : 9) : y - (big ? 26 : 18); // escalonado para no solapar
                return (
                  <g key={b.id}>
                    <path d={`M${x} ${y - half}L${x + half} ${y}L${x} ${y + half}L${x - half} ${y}Z`} fill={color} />
                    <text x={x} y={ly} fontSize={fs(11.5)} fontWeight={600} fill={color} textAnchor="middle">
                      {b.concentration && b.volumeMl ? `${formatNum(b.volumeMl)}ml` : `${formatNum(b.dose)}`}
                    </text>
                  </g>
                );
              })}
            </g>
          );
        })}

        {/* Eje de tiempo */}
        {ticks.map((t, i) => (
          <text key={"t" + i} x={Xn(t)} y={lanesBottom + (big ? 26 : 18)} fontSize={fs(11)} fill={axisText} textAnchor="middle">
            {hhmm(new Date(t).toISOString())}
          </text>
        ))}
      </svg>

      {/* Leyenda en una sola línea: símbolos + abreviaturas de hitos (HTML, no se escala) */}
      {!hideLegend && (
        <div className="anes-legend anes-legend-1">
          <span style={{ color: col("TAS", light) }}>▮ TA (no invasiva)</span>
          <span style={{ color: col("TAM", light) }}>● TAM</span>
          <span style={{ color: light ? "#2563eb" : "#60a5fa" }}>▲▼□ PA (invasiva)</span>
          <span style={{ color: col("FC", light) }}>◆ FC</span>
          <span style={{ color: light ? "#0e7c7b" : "#2dd4bf" }}>┊ hitos</span>
          <span style={{ color: "#ef4444" }}>┊ incid.</span>
          {milestoneLegend.map(([code, label]) => (
            <span key={code} style={{ color: light ? "#0e7c7b" : "#2dd4bf" }}>
              <b>{code}</b>={label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
