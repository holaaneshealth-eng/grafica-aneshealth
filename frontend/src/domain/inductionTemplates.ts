// Plantillas de inducción: nombre + lista de fármacos con su vía y una dosis fija (total)
// o por kg. Se guardan en el servidor (compartidas) y se cargan en la ventana de fármacos
// para registrar varios de una vez con las dosis ya calculadas al peso del paciente.

export interface InductionTemplateDrug {
  drug: string; // nombre del fármaco (idealmente del catálogo)
  route?: string; // vía de administración (IV por defecto)
  perKg?: boolean; // true: `dose` es por kg; false/ausente: dosis total fija
  dose: number; // valor de la dosis (total o por kg)
  unit?: string; // unidad de masa (mg, mcg, UI…); por defecto la del catálogo o "mg"
}

export interface InductionTemplate {
  id: string;
  name: string;
  drugs: InductionTemplateDrug[];
}

/** Dosis total a administrar para un peso dado (o null si es por kg y no hay peso). */
export function resolvedDose(d: InductionTemplateDrug, weightKg?: number): number | null {
  if (!d.perKg) return d.dose;
  if (!weightKg || weightKg <= 0) return null;
  const total = d.dose * weightKg;
  // Redondeo con sentido: sin decimales a partir de 10, uno por debajo.
  return Math.abs(total) >= 10 ? Math.round(total) : Math.round(total * 10) / 10;
}
