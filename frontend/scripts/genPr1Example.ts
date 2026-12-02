// PDF de ejemplo para el PR 1 (ajustes y corrección TCI). Muestra:
//  - TCI de propofol y remifentanilo con la concentración DIANA y su unidad (no ml/h),
//    con un cambio de diana cada una y el total de la bomba en masa.
//  - Hito «Maniobra de reclutamiento» (abreviatura MR con su línea vertical y leyenda).
//  - Sin checklist de la OMS ni comprobaciones de monitor/máquina (se han eliminado):
//    la página de datos ya no incluye el apartado «Checklists».
import { jsPDF } from "jspdf";
import { writeFileSync, mkdirSync } from "node:fs";
import type { BaseEvent, EventType } from "../src/domain/events";
import { projectCase } from "../src/store/projection";
import { generateGraphicPages, renderDataPage } from "../src/pdf";

const MIN = 60 * 1000;
let n = 0;
const ev: BaseEvent[] = [];
const add = (type: EventType, payload: Record<string, unknown>, at: number) => {
  const iso = new Date(at).toISOString();
  ev.push({ eventId: `e${n++}`, caseId: "pr-1", type, occurredAt: iso, recordedAt: iso, actor: "quirofano3", payload });
};

const ent = new Date("2026-08-04T09:00:00").getTime();
const end = ent + 120 * MIN;

add("CASE_CREATED", { ia: "26-000061-1", year: 2026, ordinal: 61 }, ent - 15 * MIN);
add("RESPONSIBLE_SET", { anesthesiologistId: "an-1", name: "Ana García López", colegiado: "282812345", title: "Dra." }, ent - 14 * MIN);
add("PREOP_INFO_RECORDED", { allergies: "No conocidas", heightCm: 172, weightKg: 75, history: "HTA", medication: "Enalapril", asa: "II", asaEmergency: false }, ent - 12 * MIN);
add("MONITORING_SELECTED", { standard: ["TAS", "TAD", "TAM", "FC", "SPO2", "ETCO2", "BIS", "VT", "FR", "PEEP", "FIO2"], custom: [] }, ent - 11 * MIN);

const hitos: [string, number][] = [
  ["Entrada a quirófano", 0], ["Inicio de anestesia", 6], ["Inicio de cirugía", 14],
  ["Maniobra de reclutamiento", 45], ["Maniobra de reclutamiento", 95],
  ["Fin de cirugía", 110], ["Fin de anestesia", 115], ["Salida de quirófano", 120],
];
hitos.forEach(([label, m], i) => add("MILESTONE", { id: `m${i}`, at: new Date(ent + m * MIN).toISOString(), label }, ent + m * MIN));

add("VENT_MODE_SET", { id: "vm1", at: new Date(ent + 8 * MIN).toISOString(), mode: "VC" }, ent + 8 * MIN);
for (let t = ent; t <= end; t += 5 * MIN) {
  const k = (t - ent) / MIN;
  add("VITALS_RECORDED", { id: `v${k}`, at: new Date(t).toISOString(), source: "manual", values: { TAS: 120 + Math.round(12 * Math.sin(k / 10)), TAD: 70 + Math.round(8 * Math.sin(k / 12)), TAM: 88, FC: 72 + Math.round(10 * Math.sin(k / 9)), SPO2: 98, ETCO2: 35, BIS: 45, VT: 500, FR: 12, PEEP: 5, FIO2: 50 } }, t);
}
add("TECHNIQUE_ADDED", { id: "t1", type: "gen_iot", label: "General con intubación orotraqueal", details: { cormack: "I", tubeType: "Orotraqueal", caliber: "7.5" }, at: new Date(ent + 7 * MIN).toISOString() }, ent + 7 * MIN);

// TCI de propofol (µg/ml, Eleveld): Cp 3,5 -> Cp 3
add("INFUSION_STARTED", { id: "inf-prop", drug: "Propofol", tci: "plasma", tciUnit: "µg/ml", tciModel: "Eleveld", rateMlH: 3.5, weightBasedDose: 3.5, doseUnit: "µg/ml (Cp)", summary: "Cp 3,5 µg/ml (Eleveld)", startedAt: new Date(ent + 5 * MIN).toISOString(), active: true }, ent + 5 * MIN);
add("INFUSION_RATE_CHANGED", { id: "inf-prop", tci: "plasma", rateMlH: 3.0, weightBasedDose: 3.0, doseUnit: "µg/ml (Cp)", summary: "Cp 3 µg/ml" }, ent + 40 * MIN);
add("INFUSION_RATE_CHANGED", { id: "inf-prop", tci: "plasma", rateMlH: 0, weightBasedDose: 0, doseUnit: "µg/ml (Cp)", summary: "Fin", totalInfused: 1180, totalInfusedUnit: "mg" }, end - 5 * MIN);

// TCI de remifentanilo (ng/ml, Minto): Ce 3 -> Ce 4
add("INFUSION_STARTED", { id: "inf-remi", drug: "Remifentanilo", tci: "efecto", tciUnit: "ng/ml", tciModel: "Minto", rateMlH: 3, weightBasedDose: 3, doseUnit: "ng/ml (Ce)", summary: "Ce 3 ng/ml (Minto)", startedAt: new Date(ent + 5 * MIN).toISOString(), active: true }, ent + 5 * MIN);
add("INFUSION_RATE_CHANGED", { id: "inf-remi", tci: "efecto", rateMlH: 4, weightBasedDose: 4, doseUnit: "ng/ml (Ce)", summary: "Ce 4 ng/ml" }, ent + 30 * MIN);
add("INFUSION_RATE_CHANGED", { id: "inf-remi", tci: "efecto", rateMlH: 0, weightBasedDose: 0, doseUnit: "ng/ml (Ce)", summary: "Fin", totalInfused: 820, totalInfusedUnit: "µg" }, end - 5 * MIN);

add("SURGERY_ENDED", {}, end);
add("CASE_SIGNED", { signedBy: "Ana García López", anesthesiologistId: "an-1", colegiado: "282812345", title: "Dra." }, end + 3 * MIN);

const cs = projectCase(ev)!;
const doc = new jsPDF("l", "mm", "a4");
generateGraphicPages(doc, cs, { reuseFirstPage: true });
renderDataPage(doc, cs);
mkdirSync("out", { recursive: true });
const outPath = "out/ejemplo-pr-1-tci-y-reclutamiento.pdf";
writeFileSync(outPath, Buffer.from(doc.output("arraybuffer")));
console.log("PDF escrito en " + outPath);
const prop = cs.infusions.find((i) => i.id === "inf-prop");
const remi = cs.infusions.find((i) => i.id === "inf-remi");
console.log("Propofol TCI:", prop?.summary, "· total bomba", prop?.totalInfused, prop?.totalInfusedUnit);
console.log("Remifentanilo TCI:", remi?.summary, "· total bomba", remi?.totalInfused, remi?.totalInfusedUnit);
console.log("Hitos MR:", cs.milestones.filter((m) => /reclut/i.test(m.label)).length);
