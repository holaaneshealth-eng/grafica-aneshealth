// Banco de pruebas de TCI: evita que las perfusiones TCI (propofol / remifentanilo)
// vuelvan a mostrarse en ml/h en vez de concentración diana sin que nadie lo detecte.
//
// Cubre la fuente ÚNICA de etiquetas (infusionChangeLabel) que usan a la vez la gráfica
// del PDF (buildSegments en buildChartModel) y la gráfica de pantalla (AnesthesiaChart),
// más el modelo de gráfica completo construido desde los eventos reales.
//
// Ejecutar con:  npx tsx scripts/tci.test.ts
import type { BaseEvent, EventType, InfusionRecord, InfusionChange } from "../src/domain/events";
import { projectCase } from "../src/store/projection";
import { buildChartModel } from "../src/pdf/model/buildChartModel";
import { infusionChangeLabel } from "../src/domain/infusionLabel";

function assert(c: boolean, m: string) {
  console.log((c ? "✓ " : "✗ ") + m);
  if (!c) process.exitCode = 1;
}

const MIN = 60 * 1000;

class Builder {
  events: BaseEvent[] = [];
  private n = 0;
  constructor(private caseId: string, private actor = "Dr. Prueba") {}
  add(type: EventType, payload: Record<string, unknown>, at: number): void {
    const iso = new Date(at).toISOString();
    this.events.push({ eventId: `e${this.n++}`, caseId: this.caseId, type, occurredAt: iso, recordedAt: iso, actor: this.actor, payload });
  }
}

// --- Caso con TCI de propofol Y remifentanilo, cada una con un cambio de diana ---
function makeTciCase() {
  const b = new Builder("tci");
  const ent = new Date("2026-03-01T08:00:00").getTime();
  const end = ent + 120 * MIN;
  b.add("CASE_CREATED", { ia: "26-000099-Z", year: 2026, ordinal: 99 }, ent - 15 * MIN);
  b.add("PREOP_INFO_RECORDED", { allergies: "No", heightCm: 172, weightKg: 75, history: "-", medication: "-", asa: "II" }, ent - 12 * MIN);
  b.add("MONITORING_SELECTED", { standard: ["TAS", "TAD", "TAM", "FC", "SPO2", "BIS"], custom: [] }, ent - 10 * MIN);
  b.add("MILESTONE", { id: "m0", at: new Date(ent).toISOString(), label: "Entrada a quirófano" }, ent);
  b.add("MILESTONE", { id: "m1", at: new Date(end).toISOString(), label: "Salida de quirófano" }, end);

  // Propofol TCI plasmática (µg/ml, Eleveld): Cp 3,5 -> Cp 3,0
  b.add("INFUSION_STARTED", { id: "inf-prop", drug: "Propofol", tci: "plasma", tciUnit: "µg/ml", tciModel: "Eleveld", rateMlH: 3.5, weightBasedDose: 3.5, doseUnit: "µg/ml (Cp)", summary: "Cp 3,5 µg/ml (Eleveld)", startedAt: new Date(ent + 5 * MIN).toISOString(), active: true }, ent + 5 * MIN);
  b.add("INFUSION_RATE_CHANGED", { id: "inf-prop", tci: "plasma", rateMlH: 3.0, weightBasedDose: 3.0, doseUnit: "µg/ml (Cp)", summary: "Cp 3 µg/ml" }, ent + 40 * MIN);

  // Remifentanilo TCI de efecto (ng/ml, Minto): Ce 3 -> Ce 4, con fin y total en µg
  b.add("INFUSION_STARTED", { id: "inf-remi", drug: "Remifentanilo", tci: "efecto", tciUnit: "ng/ml", tciModel: "Minto", rateMlH: 3, weightBasedDose: 3, doseUnit: "ng/ml (Ce)", summary: "Ce 3 ng/ml (Minto)", startedAt: new Date(ent + 5 * MIN).toISOString(), active: true }, ent + 5 * MIN);
  b.add("INFUSION_RATE_CHANGED", { id: "inf-remi", tci: "efecto", rateMlH: 4, weightBasedDose: 4, doseUnit: "ng/ml (Ce)", summary: "Ce 4 ng/ml" }, ent + 30 * MIN);
  b.add("INFUSION_RATE_CHANGED", { id: "inf-remi", tci: "efecto", rateMlH: 0, weightBasedDose: 0, doseUnit: "ng/ml (Ce)", summary: "Fin", totalInfused: 820, totalInfusedUnit: "µg" }, end - 5 * MIN);

  b.add("SURGERY_ENDED", {}, end);
  return projectCase(b.events)!;
}

const cs = makeTciCase();
const model = buildChartModel(cs);

const prop = model.drugRows.find((d) => d.name === "Propofol");
const remi = model.drugRows.find((d) => d.name === "Remifentanilo");

assert(!!prop, "la gráfica incluye la fila de Propofol");
assert(!!remi, "la gráfica incluye la fila de Remifentanilo");

// 1) Unidad de la fila: concentración diana, NUNCA ml/h.
assert(prop?.unit === "µg/ml", `unidad de Propofol es µg/ml (fue "${prop?.unit}")`);
assert(remi?.unit === "ng/ml", `unidad de Remifentanilo es ng/ml (fue "${remi?.unit}")`);

// 2) Etiquetas de los cambios en la gráfica: diana + unidad + modelo la 1ª vez; solo valor después.
const ps = prop?.infusions ?? [];
assert(ps.length === 2, `Propofol tiene 2 segmentos de ritmo (fueron ${ps.length})`);
assert(ps[0]?.label === "Cp 3,5 µg/ml (Eleveld)", `1er segmento Propofol = "Cp 3,5 µg/ml (Eleveld)" (fue "${ps[0]?.label}")`);
assert(ps[1]?.label === "Cp 3", `2º segmento Propofol = "Cp 3" sin unidad (fue "${ps[1]?.label}")`);

const rs = remi?.infusions ?? [];
assert(rs.length === 2, `Remifentanilo tiene 2 segmentos de ritmo (el fin se omite) (fueron ${rs.length})`);
assert(rs[0]?.label === "Ce 3 ng/ml (Minto)", `1er segmento Remi = "Ce 3 ng/ml (Minto)" (fue "${rs[0]?.label}")`);
assert(rs[1]?.label === "Ce 4", `2º segmento Remi = "Ce 4" sin unidad (fue "${rs[1]?.label}")`);

// 3) Ningún segmento TCI debe mostrarse en ml/h.
const allTciLabels = [...ps, ...rs].map((s) => s.label);
assert(allTciLabels.every((l) => !/ml\/h/i.test(l)), "ningún segmento TCI se muestra en ml/h");

// 4) Total: el de remi viene de la bomba, en masa (µg), NO en ml.
assert(!!remi?.total?.text && /µg/.test(remi!.total!.text) && !/\bml\b/.test(remi!.total!.text),
  `total de Remifentanilo en µg y no en ml (fue "${remi?.total?.text ?? "null"}")`);
// Propofol sin total declarado por la bomba: no debe inventarse un total en ml.
assert(!prop?.total || !/\bml\b/.test(prop!.total!.text),
  `total de Propofol no se expresa en ml (fue "${prop?.total?.text ?? "null"}")`);

// 5) La fuente única de etiquetas (usada por PDF y pantalla) es coherente por sí misma.
const propRec = cs.infusions.find((i) => i.id === "inf-prop") as InfusionRecord;
const changes = (propRec.changes ?? []) as InfusionChange[];
assert(infusionChangeLabel(propRec, changes[0], true) === "Cp 3,5 µg/ml (Eleveld)", "infusionChangeLabel: 1er cambio con unidad y modelo");
assert(infusionChangeLabel(propRec, changes[1], false) === "Cp 3", "infusionChangeLabel: cambio posterior solo con el valor");

console.log(process.exitCode ? "\nRESULTADO: con fallos" : "\nRESULTADO: todo OK");
