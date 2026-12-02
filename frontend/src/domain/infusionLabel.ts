import { formatNum } from "./calculations";
import type { InfusionRecord, InfusionChange } from "./events";

/** mcg -> µg para presentación. */
export function prettyUnit(u: string): string {
  return (u || "").replace(/mcg/g, "µg");
}

/** Redondea a 2 cifras significativas (ritmos ponderados: 0,1 µg/kg/min, no 0,0972). */
function sig2(n: number): number {
  if (!isFinite(n) || n === 0) return 0;
  const power = 2 - Math.ceil(Math.log10(Math.abs(n)));
  const f = Math.pow(10, power);
  return Math.round(n * f) / f;
}

/**
 * Etiqueta de un cambio de perfusión, IDÉNTICA en la gráfica del PDF y en la de pantalla
 * (fuente única para que no diverjan).
 * - TCI: la diana con su unidad y el modelo la primera vez ("Ce 3,5 µg/ml (Schnider)") y solo
 *   el valor en los cambios ("Ce 3"). NUNCA en ml/h.
 * - Gas (sevoflurano): "% " espirado.
 * - Ritmo ponderado (µg/kg/min, mg/kg/h…): la dosis a 2 cifras con su unidad la primera vez.
 * - Resto: ml/h.
 */
export function infusionChangeLabel(inf: InfusionRecord, c: InfusionChange, first: boolean): string {
  const modeLabel = inf.tci === "plasma" ? "Cp" : inf.tci === "efecto" ? "Ce" : "";
  if (inf.tci) {
    if (first) {
      const unit = prettyUnit(inf.tciUnit ?? "µg/ml");
      return `${modeLabel} ${formatNum(c.rateMlH)} ${unit}${inf.tciModel ? ` (${inf.tciModel})` : ""}`;
    }
    return `${modeLabel} ${formatNum(c.rateMlH)}`;
  }
  if (inf.gas) return first ? `${formatNum(c.gasPercent ?? 0)} %` : `${formatNum(c.gasPercent ?? 0)}`;
  if (c.doseUnit && !/ml\/h/i.test(c.doseUnit) && c.weightBasedDose) {
    return first ? `${formatNum(sig2(c.weightBasedDose))} ${prettyUnit(c.doseUnit)}` : `${formatNum(sig2(c.weightBasedDose))}`;
  }
  return first ? `${formatNum(c.rateMlH)} ml/h` : `${formatNum(c.rateMlH)}`;
}
