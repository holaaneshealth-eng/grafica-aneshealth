import { useEffect, useMemo, useState } from "react";
import { Modal } from "./Modal";
import { TimeField } from "./TimeField";
import { TemplatePanel } from "./TemplatePanel";
import { DRUG_UNITS, drugByName, drugsForMode, dilutionsFor, tciInfo } from "../domain/drugs";
import { computeInfusion, rateFromDose, formatNum, round, type DoseRateUnit, type MassUnit } from "../domain/calculations";
import { useStore } from "../store/store";
import type { CaseState, InfusionRecord } from "../domain/events";
import { nowLocalInput, isoFromLocalInput, durationBetween } from "../utils/time";
import { lactationFor, localAnestheticMax, PED_DOSES, type PedDose } from "../domain/clinical";
import { laborLaWarning, laborLaConfirmText } from "../domain/laborLaMax";
import { resolvedDose } from "../domain/inductionTemplates";
import type { ApiInductionTemplate } from "../api";

// Perfusión de "ritmo simple" no ponderada (p. ej. oxitocina UI/h, amiodarona mg/h).
const SIMPLE_RATE_RE = /^(UI|mg|mcg|µg)\s*\/\s*h$/i;
const isSimpleRateDoseUnit = (u?: string): boolean => !!u && SIMPLE_RATE_RE.test(u.trim());

// Vía por defecto inferida del nombre para anestésicos locales con conc./volumen.
function inferRoute(name: string): string | null {
  const n = name.toLowerCase();
  if (n.includes("epidural")) return "Epidural";
  if (n.includes("intradural")) return "Intradural";
  if (n.includes("perineural") || n.includes("bloqueo")) return "Perineural";
  return null;
}

interface Props {
  cs: CaseState;
  onClose: () => void;
  onDone: (msg: string) => void;
  /** Vía preseleccionada al abrir (p. ej. "Infiltración" desde Anestesia local). */
  initialRoute?: string;
  /** Limita el catálogo a los anestésicos locales (medicación de la anestesia local). */
  onlyLocal?: boolean;
}

type Mode = "bolus" | "infusion" | "induccion" | "diluciones" | "pediatrica";

// Fármacos añadidos a "la lista" pendientes de registrar de una vez (a la misma hora).
// Los bolos se guardan de forma estructurada (dosis editable en la propia lista); las
// perfusiones guardan el payload ya construido (se editan quitándolas y volviendo a añadir).
interface PendingBolus {
  key: string;
  kind: "bolus";
  drug: string;
  unit: string;
  route: string;
  adrenaline: boolean;
  concVol?: boolean; // anestésico local con concentración/volumen
  dose: string; // dosis total (vacío si falta, p. ej. plantilla por kg sin peso)
  conc?: string;
  vol?: string;
}
interface PendingInfusion {
  key: string;
  kind: "infusion";
  drug: string;
  summary: string;
  payload: Record<string, unknown>; // sin id/startedAt (se inyectan al registrar)
}
type PendingItem = PendingBolus | PendingInfusion;
const DOSE_UNITS: DoseRateUnit[] = ["mcg/kg/min", "mcg/kg/h", "mg/kg/h", "mg/kg/min"];
// Formatos seleccionables para el ritmo de perfusión (incluye TCI plasmática/efecto).
const RATE_UNITS = ["ml/h", "mcg/kg/min", "mcg/kg/h", "mg/kg/h", "mg/kg/min", "TCI plasmática", "TCI efecto"];
const FLUID_VOLUME = 500;
// Vías de administración. Cada vía va en su propia fila en la gráfica.
const OTHER_ROUTE = "Otra…"; // permite escribir la vía en texto libre
const ROUTES = ["IV", "Intradural", "Epidural", "Perineural", "Interfascial", "Infiltración", "IM", "Subcutánea", "Inhalatoria", "Tópica", "Intranasal", "Oral", OTHER_ROUTE];

export function DrugModal({ cs, onClose, onDone, initialRoute, onlyLocal = false }: Props) {
  const append = useStore((s) => s.append);
  const addCustomDrug = useStore((s) => s.addCustomDrug);
  const customDrugs = useStore((s) => s.customDrugs); // repinta los chips al añadir uno nuevo
  const inductionTemplates = useStore((s) => s.inductionTemplates); // plantillas de inducción (servidor)
  const [mode, setMode] = useState<Mode>("bolus");
  const [pending, setPending] = useState<PendingItem[]>([]); // "la lista" de fármacos a registrar a la vez
  const [drug, setDrug] = useState("");
  const [time, setTime] = useState(nowLocalInput());

  // Bolus
  const [dose, setDose] = useState("");
  const [unit, setUnit] = useState("mg");
  const [route, setRoute] = useState(initialRoute ?? "IV"); // vía de administración (bolo/perfusión)
  const [routeOther, setRouteOther] = useState(""); // vía en texto libre cuando route = "Otra…"
  const [withAdr, setWithAdr] = useState(false); // anestésico local administrado con adrenalina
  const [conc, setConc] = useState(""); // neuroaxial %
  const [volml, setVolml] = useState(""); // neuroaxial ml

  // Perfusión nueva
  const [amount, setAmount] = useState("");
  const [amountUnit, setAmountUnit] = useState<MassUnit>("mg");
  const [diluent, setDiluent] = useState("");
  const [rate, setRate] = useState("");
  const [doseUnit, setDoseUnit] = useState<DoseRateUnit>("mcg/kg/min");
  const [rateUnit, setRateUnit] = useState<string>("ml/h"); // unidad seleccionada del ritmo
  const [tciUnit, setTciUnit] = useState("µg/ml"); // unidad del objetivo TCI
  const [tciModel, setTciModel] = useState(""); // modelo PK (opcional)
  const [totalInfused, setTotalInfused] = useState(""); // total según bomba al finalizar TCI
  const [totalInfusedUnit, setTotalInfusedUnit] = useState("ml");
  const [weight, setWeight] = useState(cs.preop.weightKg ? String(cs.preop.weightKg) : "");

  // Gas / cambio de ritmo
  const [gasPercent, setGasPercent] = useState("");
  const [newRate, setNewRate] = useState("");

  // Vía efectiva (texto libre si se eligió "Otra…").
  const effRoute = route === OTHER_ROUTE ? routeOther.trim() || "Otra" : route;
  // "Otro fármaco": el nombre escrito no está en el catálogo (ni favoritos ni personalizados).
  const isCustomDrug = !!drug.trim() && !drugByName(drug);
  // Al guardar un fármaco que no está en el catálogo, se añade a la lista para los
  // siguientes casos (nombre + unidad + modo de uso).
  function registerIfCustom(opts: { unit?: string; infusionDoseUnit?: string }) {
    const name = drug.trim();
    if (!name || drugByName(name)) return;
    addCustomDrug({ name, group: "Otro", defaultUnit: opts.unit ?? "mg", infusionDoseUnit: opts.infusionDoseUnit });
  }

  // mg entregados por una perfusión de anestésico local (p. ej. lidocaína IV) hasta `untilMs`.
  function infusionMgUpTo(inf: InfusionRecord, untilMs: number): number {
    const concMgPerMl = inf.concentrationUnit && /mcg|µg/i.test(inf.concentrationUnit) ? inf.concentration / 1000 : inf.concentration;
    if (!(concMgPerMl > 0)) return 0;
    const chs = (inf.changes ?? []).slice().sort((a, b) => a.at.localeCompare(b.at));
    let mg = 0;
    for (let i = 0; i < chs.length; i++) {
      if (chs[i].stop) continue;
      const fromMs = new Date(chs[i].at).getTime();
      if (fromMs >= untilMs) continue;
      const nextMs = chs[i + 1] ? new Date(chs[i + 1].at).getTime() : inf.stoppedAt ? new Date(inf.stoppedAt).getTime() : untilMs;
      const toMs = Math.min(nextMs, untilMs);
      if (toMs <= fromMs) continue;
      mg += ((chs[i].rateMlH * (toMs - fromMs)) / 3_600_000) * concMgPerMl;
    }
    return mg;
  }

  // Aviso de dosis máxima de anestésicos locales (toxicidad ADITIVA): para cada anestésico
  // local del caso (bolos + perfusión de lidocaína, con/sin adrenalina según cada
  // administración) se calcula el % de su dosis máxima para el peso, y se SUMAN los %.
  // Avisa si la suma supera el 100 %, con el desglose por fármaco. Devuelve true si se
  // puede guardar (no aplica, no supera, o el usuario lo confirma).
  function localMaxBatchOk(newItems: { drug: string; mg: number; adrenaline: boolean }[], at: string): boolean {
    const laAll = newItems.filter((it) => localAnestheticMax(it.drug)); // solo si hay algún anestésico local nuevo
    if (laAll.length === 0) return true;
    // En analgesia de parto: solo bolos (carga, rescates, extensión) de las 2 h previas,
    // sin contar la perfusión de la bomba. Se avisa por cada anestésico local de la lista.
    if (cs.caseType === "analgesia_parto") {
      for (const it of laAll) {
        const txt = laborLaConfirmText(laborLaWarning(cs, it.drug, it.mg, at, it.adrenaline));
        if (txt && !window.confirm(txt)) return false;
      }
      return true;
    }
    const w = cs.preop.weightKg;
    if (!w || w <= 0) {
      return window.confirm("Sin peso registrado: no se puede comprobar la dosis máxima de anestésicos locales.\n\n¿Guardar de todas formas?");
    }
    const untilMs = new Date(at).getTime();
    const items: { drug: string; mg: number; adrenaline?: boolean }[] = [];
    cs.boluses.forEach((b) => {
      if (!localAnestheticMax(b.drug)) return;
      const mg = b.unit === "mg" ? b.dose : b.unit === "mcg" ? b.dose / 1000 : 0;
      if (mg > 0) items.push({ drug: b.drug, mg, adrenaline: b.adrenaline });
    });
    cs.infusions.forEach((inf) => {
      if (!localAnestheticMax(inf.drug)) return;
      const mg = infusionMgUpTo(inf, untilMs);
      if (mg > 0) items.push({ drug: inf.drug, mg, adrenaline: inf.adrenaline });
    });
    // Toda la lista nueva de anestésicos locales (bolos pendientes de registrar).
    for (const it of laAll) if (it.mg > 0) items.push({ drug: it.drug, mg: it.mg, adrenaline: it.adrenaline });

    const byLabel = new Map<string, { mg: number; pct: number }>();
    let total = 0;
    for (const it of items) {
      const info = localAnestheticMax(it.drug, it.adrenaline);
      if (!info) continue;
      const maxMg = info.mgPerKg * w;
      const pct = maxMg > 0 ? (it.mg / maxMg) * 100 : 0;
      total += pct;
      const cur = byLabel.get(info.label) ?? { mg: 0, pct: 0 };
      cur.mg += it.mg;
      cur.pct += pct;
      byLabel.set(info.label, cur);
    }
    if (total <= 100) return true;
    const lines = Array.from(byLabel.entries())
      .map(([label, v]) => `• ${label}: ${formatNum(round(v.mg, 1))} mg (${formatNum(round(v.pct, 0))} %)`)
      .join("\n");
    return window.confirm(
      `Dosis acumulada de anestésicos locales: ${formatNum(round(total, 0))} % de la máxima para ${formatNum(w)} kg (la toxicidad es aditiva).\n\n${lines}\n\n¿Guardar de todas formas?`,
    );
  }

  // Compatibilidad: un solo fármaco (lo usan los cambios de ritmo de una perfusión en curso).
  function localMaxOk(triggerDrug: string, at: string, newBolusMg: number, adrenaline: boolean): boolean {
    return localMaxBatchOk([{ drug: triggerDrug, mg: newBolusMg, adrenaline }], at);
  }

  const def = drugByName(drug);
  const isGas = !!def?.gas;
  const isFluid = !!def?.fluid;
  const isConcVol = !!def?.concVol;
  const isSimpleRate = !!def?.infusionRateUnit; // perfusión de ritmo simple (UI/h, mg/h)
  const simpleRateUnit = def?.infusionRateUnit ?? "";
  const isLocalAnesthetic = !!localAnestheticMax(drug);
  const isPropofol = drug.trim().toLowerCase() === "propofol";
  const isTci = rateUnit.startsWith("TCI");
  const isMlh = rateUnit === "ml/h";
  const tciMode: "plasma" | "efecto" | undefined = rateUnit === "TCI plasmática" ? "plasma" : rateUnit === "TCI efecto" ? "efecto" : undefined;

  const activeInf: InfusionRecord | undefined = useMemo(
    () => cs.infusions.find((i) => i.active && i.drug.trim().toLowerCase() === drug.trim().toLowerCase()),
    [cs.infusions, drug],
  );

  const tciDef = tciInfo(drug);
  // Al cambiar de fármaco: ajusta la unidad diana y la del total según bomba; resetea el modelo.
  useEffect(() => {
    if (tciDef) {
      setTciUnit(tciDef.targetUnit);
      setTotalInfusedUnit(tciDef.totalUnit);
    }
    setTciModel("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drug]);

  const allergyHit = useMemo(() => {
    const a = cs.preop.allergies.trim().toLowerCase();
    const d = drug.trim().toLowerCase();
    if (!a || d.length < 3) return false;
    return a.includes(d) || d.split(/\s+/).some((w) => w.length >= 4 && a.includes(w));
  }, [cs.preop.allergies, drug]);

  // Alerta de compatibilidad con lactancia (solo si la lactancia está marcada).
  const lactationHit = useMemo(() => {
    if (cs.preop.breastfeeding !== true || drug.trim().length < 3) return null;
    const info = lactationFor(drug);
    if (!info || info.level === "compatible") return null;
    return info;
  }, [cs.preop.breastfeeding, drug]);

  // Peso para la calculadora pediátrica.
  const [pedWeight, setPedWeight] = useState(cs.preop.weightKg ? String(cs.preop.weightKg) : "");

  // Fármacos recientes (por recencia de uso), filtrados según el modo actual.
  const recents = useMemo(() => {
    const evs = [
      ...cs.boluses.map((b) => ({ n: b.drug, t: b.at })),
      ...cs.infusions.map((i) => ({ n: i.drug, t: i.startedAt })),
    ].sort((a, b) => b.t.localeCompare(a.t));
    const uniq: string[] = [];
    for (const e of evs) if (!uniq.includes(e.n)) uniq.push(e.n);
    return uniq
      .filter((n) => !onlyLocal || !!localAnestheticMax(n))
      .filter((n) => {
        const d = drugByName(n);
        if (!d) return true;
        return mode === "bolus" ? !d.gas && !d.fluid : d.infusionDoseUnit || d.gas || d.fluid;
      })
      .slice(0, 6);
  }, [cs.boluses, cs.infusions, mode, onlyLocal]);

  // Última dosis de este fármaco (para re-dosis en un toque).
  const lastBolus = useMemo(() => {
    if (!drug) return undefined;
    return cs.boluses
      .filter((b) => b.drug.toLowerCase() === drug.trim().toLowerCase())
      .sort((a, b) => b.at.localeCompare(a.at))[0];
  }, [cs.boluses, drug]);

  const dils = dilutionsFor(drug);

  function pickDrug(name: string) {
    setDrug(name);
    const d = drugByName(name);
    if (d) {
      setUnit(d.defaultUnit);
      if (d.defaultUnit === "mg" || d.defaultUnit === "mcg") setAmountUnit(d.defaultUnit as MassUnit);
      if (d.infusionDoseUnit) setDoseUnit(d.infusionDoseUnit as DoseRateUnit);
      if (d.gas || d.fluid) setMode("infusion");
      // Vía por defecto: la declarada en el catálogo; si no, inferida del nombre para
      // anestésicos locales con conc./volumen; si no, IV.
      if (d.defaultRoute) setRoute(d.defaultRoute);
      else if (d.concVol) setRoute(inferRoute(name) ?? "Intradural");
      else if (!d.gas && !d.fluid && !onlyLocal) setRoute("IV");
    }
    setWithAdr(false);
    const running = cs.infusions.find((i) => i.active && i.drug.trim().toLowerCase() === name.trim().toLowerCase());
    if (running) setMode("infusion");
  }

  const calc = useMemo(() => {
    if (isTci) return null; // en TCI no hay cálculo ml/h; se registra el objetivo
    const a = parseFloat(amount.replace(",", "."));
    const v = parseFloat(diluent.replace(",", "."));
    const val = parseFloat(rate.replace(",", "."));
    const w = parseFloat(weight.replace(",", "."));
    if (!a || !v || !w) return null;
    // ml/h: el valor introducido es el ritmo. Unidad ponderada: el valor es la dosis y se
    // calcula el ritmo (ml/h) necesario mediante el cálculo inverso.
    const mlh = isMlh ? (isFinite(val) ? val : 0) : rateFromDose(isFinite(val) ? val : 0, rateUnit as DoseRateUnit, a, amountUnit, v, w);
    const res = computeInfusion({ amount: a, amountUnit, diluentVolumeMl: v, rateMlH: mlh, weightKg: w, doseUnit: isMlh ? doseUnit : (rateUnit as DoseRateUnit) });
    return { ...res, effRateMlH: mlh };
  }, [amount, diluent, rate, weight, amountUnit, doseUnit, rateUnit, isMlh, isTci]);

  const propofolMgKgH = useMemo(() => {
    if (!isPropofol || !isMlh) return null;
    const a = parseFloat(amount.replace(",", "."));
    const v = parseFloat(diluent.replace(",", "."));
    const r = parseFloat(rate.replace(",", "."));
    const w = parseFloat(weight.replace(",", "."));
    if (!a || !v || !w || !r) return null;
    return computeInfusion({ amount: a, amountUnit, diluentVolumeMl: v, rateMlH: r, weightKg: w, doseUnit: "mg/kg/h" });
  }, [isPropofol, amount, diluent, rate, weight, amountUnit]);

  const changeCalc = useMemo(() => {
    if (!activeInf || activeInf.gas || activeInf.fluid) return null;
    const r = parseFloat(newRate.replace(",", "."));
    const w = cs.preop.weightKg ?? 0;
    if (!isFinite(r) || !w) return null;
    return computeInfusion({
      amount: activeInf.amount,
      amountUnit: activeInf.amountUnit as MassUnit,
      diluentVolumeMl: activeInf.diluentVolumeMl,
      rateMlH: r,
      weightKg: w,
      doseUnit: activeInf.doseUnit as DoseRateUnit,
    });
  }, [activeInf, newRate, cs.preop.weightKg]);

  const concVolDose = useMemo(() => {
    const c = parseFloat(conc.replace(",", "."));
    const v = parseFloat(volml.replace(",", "."));
    if (!c || !v) return null;
    return c * 10 * v; // 1% = 10 mg/ml
  }, [conc, volml]);

  // ----- "La lista": añadir varios fármacos y registrarlos a la misma hora -----

  // Limpia los campos de la entrada tras añadirla a la lista (conserva hora, peso y vía).
  function resetEntry() {
    setDrug("");
    setDose("");
    setConc("");
    setVolml("");
    setRate("");
    setAmount("");
    setDiluent("");
    setGasPercent("");
    setWithAdr(false);
    setTciModel("");
  }

  // Construye el bolo pendiente desde la entrada actual (null si falta lo esencial).
  function currentBolusItem(): PendingBolus | null {
    const name = drug.trim();
    if (!name) return null;
    if (isConcVol) {
      if (!conc || !volml) return null;
      return { key: rid(), kind: "bolus", drug: name, unit: "mg", route: effRoute, adrenaline: withAdr, concVol: true, dose: "", conc, vol: volml };
    }
    if (!dose) return null;
    return { key: rid(), kind: "bolus", drug: name, unit, route: effRoute, adrenaline: withAdr && isLocalAnesthetic, dose };
  }

  // Construye la perfusión pendiente desde la entrada actual (payload sin id/startedAt).
  function currentInfusionItem(): PendingInfusion | null {
    const name = drug.trim();
    if (!name) return null;
    if (isGas) {
      const pct = parseFloat(gasPercent.replace(",", "."));
      if (!isFinite(pct) || pct <= 0) return null;
      return { key: rid(), kind: "infusion", drug: name, summary: `${name} · ${formatNum(pct)} % (gas)`, payload: { drug: name, gas: true, gasPercent: pct, amount: 0, amountUnit: "%", diluentVolumeMl: 0, concentration: pct, concentrationUnit: "% esp", rateMlH: 0, weightBasedDose: 0, doseUnit: "% esp", summary: `${formatNum(pct)} % (espirado)`, active: true } };
    }
    if (isFluid) {
      return { key: rid(), kind: "infusion", drug: name, summary: `${name} · ${FLUID_VOLUME} ml`, payload: { drug: name, fluid: true, volumeMl: FLUID_VOLUME, amount: 0, amountUnit: "ml", diluentVolumeMl: 0, concentration: 0, concentrationUnit: "ml", rateMlH: 0, weightBasedDose: 0, doseUnit: "ml", summary: `${FLUID_VOLUME} ml (en curso)`, active: true } };
    }
    if (isSimpleRate) {
      const u = def?.infusionRateUnit;
      const r = parseFloat(rate.replace(",", "."));
      if (!u || !isFinite(r) || r <= 0) return null;
      const base = u.replace(/\s*\/\s*h$/i, "");
      return { key: rid(), kind: "infusion", drug: name, summary: `${name} · ${formatNum(r)} ${u}`, payload: { drug: name, route: effRoute, amount: 0, amountUnit: "mg", diluentVolumeMl: 0, concentration: 0, concentrationUnit: base, rateMlH: r, weightBasedDose: r, doseUnit: u, summary: `${formatNum(r)} ${u}`, active: true } };
    }
    if (isTci) {
      const target = parseFloat(rate.replace(",", "."));
      if (!isFinite(target) || target <= 0) return null;
      const modeLabel = tciMode === "plasma" ? "Cp" : "Ce";
      const sum = `${modeLabel} ${formatNum(target)} ${tciUnit}${tciModel ? ` (${tciModel})` : ""}`;
      return { key: rid(), kind: "infusion", drug: name, summary: `${name} · ${sum}`, payload: { drug: name, route: effRoute, tci: tciMode, tciUnit, tciModel: tciModel || undefined, amount: 0, amountUnit, diluentVolumeMl: 0, concentration: 0, concentrationUnit: tciUnit, rateMlH: target, weightBasedDose: target, doseUnit: `${tciUnit} (${modeLabel})`, summary: sum, active: true } };
    }
    if (!calc) return null;
    let summary = calc.summary;
    if (isPropofol && propofolMgKgH && !calc.doseUnit.startsWith("mg/kg/h")) summary = `${calc.summary} · ${formatNum(propofolMgKgH.weightBasedDose)} mg/kg/h`;
    return { key: rid(), kind: "infusion", drug: name, summary: `${name} · ${summary}`, payload: { drug: name, route: effRoute, amount: parseFloat(amount.replace(",", ".")), amountUnit, diluentVolumeMl: parseFloat(diluent.replace(",", ".")), concentration: calc.concentration, concentrationUnit: calc.concentrationUnit, rateMlH: calc.effRateMlH, weightBasedDose: calc.weightBasedDose, doseUnit: calc.doseUnit, summary, active: true, ...(withAdr && isLocalAnesthetic ? { adrenaline: true } : {}) } };
  }

  function currentEntryItem(): PendingItem | null {
    return mode === "bolus" ? currentBolusItem() : mode === "infusion" ? currentInfusionItem() : null;
  }

  // Efectos secundarios al fijar una entrada (fármaco nuevo al catálogo, peso actualizado).
  function registerEntrySideEffects() {
    if (mode === "bolus") {
      registerIfCustom({ unit });
    } else if (mode === "infusion") {
      registerIfCustom({ unit: amountUnit, infusionDoseUnit: isTci ? doseUnit : calc?.doseUnit });
      if (!isGas && !isFluid && !isSimpleRate && !isTci) {
        const w = parseFloat(weight.replace(",", "."));
        if (w && w !== cs.preop.weightKg) append(cs.caseId, "WEIGHT_UPDATED", { weightKg: w });
      }
    }
  }

  // "Añadir a la lista": no cierra, permite seguir añadiendo.
  function addToList() {
    const item = currentEntryItem();
    if (!item) return;
    registerEntrySideEffects();
    setPending((p) => [...p, item]);
    resetEntry();
  }

  function removePending(key: string) {
    setPending((p) => p.filter((x) => x.key !== key));
  }
  function updatePendingBolus(key: string, field: "dose" | "conc" | "vol", value: string) {
    setPending((p) => p.map((x) => (x.key === key && x.kind === "bolus" ? { ...x, [field]: value } : x)));
  }

  // Dosis total (y mg para el cálculo de anestésicos locales) de un bolo pendiente.
  function pendingBolusResolve(it: PendingBolus): { dose: number; mg: number } | null {
    if (it.concVol) {
      const c = parseFloat((it.conc ?? "").replace(",", "."));
      const v = parseFloat((it.vol ?? "").replace(",", "."));
      if (!isFinite(c) || !isFinite(v) || c <= 0 || v <= 0) return null;
      const d = c * 10 * v;
      return { dose: d, mg: localAnestheticMax(it.drug) ? d : 0 };
    }
    const d = parseFloat(it.dose.replace(",", "."));
    if (!isFinite(d) || d <= 0) return null;
    const mg = it.unit === "mg" ? d : it.unit === "mcg" ? d / 1000 : 0;
    return { dose: d, mg: localAnestheticMax(it.drug) ? mg : 0 };
  }

  // "Registrar N fármacos": incluye la entrada en curso si es válida, valida dosis y la dosis
  // máxima de anestésicos locales (toda la lista + lo ya registrado), y los guarda todos.
  function commitAll() {
    const current = currentEntryItem();
    if (current) registerEntrySideEffects();
    const items = current ? [...pending, current] : [...pending];
    if (items.length === 0) {
      onClose();
      return;
    }
    const at = isoFromLocalInput(time);
    const resolved = new Map<string, { dose: number; mg: number }>();
    const laItems: { drug: string; mg: number; adrenaline: boolean }[] = [];
    for (const it of items) {
      if (it.kind !== "bolus") continue;
      const r = pendingBolusResolve(it);
      if (!r) {
        window.alert(`Falta la dosis de ${it.drug}. Complétala o quítalo de la lista.`);
        return;
      }
      resolved.set(it.key, r);
      if (r.mg > 0) laItems.push({ drug: it.drug, mg: r.mg, adrenaline: it.adrenaline });
    }
    if (laItems.length > 0 && !localMaxBatchOk(laItems, at)) return;

    for (const it of items) {
      if (it.kind === "bolus") {
        const r = resolved.get(it.key)!;
        append(
          cs.caseId,
          "DRUG_BOLUS",
          {
            id: rid(), drug: it.drug, dose: r.dose, unit: it.concVol ? "mg" : it.unit, at, route: it.route,
            ...(it.concVol ? { concentration: parseFloat((it.conc ?? "").replace(",", ".")), volumeMl: parseFloat((it.vol ?? "").replace(",", ".")) } : {}),
            ...(it.adrenaline ? { adrenaline: true } : {}),
          },
          at,
        );
      } else {
        append(cs.caseId, "INFUSION_STARTED", { id: rid(), ...it.payload, startedAt: at }, at);
      }
    }
    onDone(items.length === 1 ? `${items[0].drug} registrado` : `${items.length} fármacos registrados`);
    onClose();
  }

  // Carga una plantilla de inducción en la lista con las dosis calculadas al peso del paciente.
  function loadTemplate(t: ApiInductionTemplate) {
    const w = cs.preop.weightKg ?? undefined;
    let missingWeight = false;
    const items: PendingBolus[] = t.drugs.map((d) => {
      const total = resolvedDose(d, w);
      if (d.perKg && total == null) missingWeight = true;
      const def2 = drugByName(d.drug);
      return {
        key: rid(),
        kind: "bolus",
        drug: d.drug,
        unit: d.unit || (def2?.defaultUnit && def2.defaultUnit !== "%" ? def2.defaultUnit : "mg"),
        route: d.route || def2?.defaultRoute || "IV",
        adrenaline: false,
        dose: total != null ? String(total) : "",
      };
    });
    setPending((p) => [...p, ...items]);
    setMode("bolus");
    onDone(missingWeight ? "Plantilla cargada · Sin peso registrado: ajusta las dosis por kg" : `Plantilla «${t.name}» cargada`);
  }

  // Cierre con confirmación si quedan fármacos sin registrar.
  function handleClose() {
    if (pending.length > 0 && !window.confirm(`Hay ${pending.length} fármaco(s) en la lista sin registrar. ¿Cerrar y descartarlos?`)) return;
    onClose();
  }

  function finishFluid() {
    if (!activeInf) return;
    const at = isoFromLocalInput(time);
    const vol = activeInf.volumeMl ?? FLUID_VOLUME;
    const hours = (new Date(at).getTime() - new Date(activeInf.startedAt).getTime()) / 3600000;
    const avg = hours > 0 ? Math.round(vol / hours) : 0;
    const summary = `${vol} ml · ${durationBetween(activeInf.startedAt, at)} · ≈ ${avg} ml/h`;
    append(cs.caseId, "INFUSION_RATE_CHANGED", { id: activeInf.id, drug: activeInf.drug, rateMlH: 0, weightBasedDose: avg, doseUnit: "ml/h", summary }, at);
    onDone(`Suero finalizado: ${activeInf.drug}`);
    onClose();
  }

  function saveRateChange() {
    if (!activeInf) return;
    const at = isoFromLocalInput(time);
    if (activeInf.fluid) return finishFluid();
    if (activeInf.gas) {
      const pct = parseFloat(gasPercent.replace(",", "."));
      if (isNaN(pct)) return;
      const stop = pct === 0;
      append(cs.caseId, "INFUSION_RATE_CHANGED", { id: activeInf.id, drug: activeInf.drug, gas: true, gasPercent: pct, rateMlH: 0, weightBasedDose: 0, doseUnit: "% esp", summary: stop ? "Fin" : `${formatNum(pct)} % (espirado)` }, at);
      onDone(stop ? "Fin de sevoflurano" : `Sevoflurano ${formatNum(pct)}%`);
      onClose();
      return;
    }
    if (activeInf.tci) {
      const target = parseFloat(newRate.replace(",", "."));
      if (isNaN(target)) return;
      const stop = target === 0;
      const modeLabel = activeInf.tci === "plasma" ? "Cp" : "Ce";
      const unit = activeInf.tciUnit ?? "µg/ml";
      const ti = parseFloat(totalInfused.replace(",", "."));
      append(
        cs.caseId,
        "INFUSION_RATE_CHANGED",
        {
          id: activeInf.id, drug: activeInf.drug, tci: activeInf.tci, rateMlH: target, weightBasedDose: target,
          doseUnit: `${unit} (${modeLabel})`, summary: stop ? "Fin" : `${modeLabel} ${formatNum(target)} ${unit}`,
          ...(stop && isFinite(ti) && ti > 0 ? { totalInfused: ti, totalInfusedUnit } : {}),
          ...(!stop && tciModel ? { tciModel } : {}),
        },
        at,
      );
      onDone(stop ? `Fin de perfusión: ${activeInf.drug}` : `TCI actualizada: ${activeInf.drug}`);
      onClose();
      return;
    }
    if (isSimpleRateDoseUnit(activeInf.doseUnit)) {
      const r = parseFloat(newRate.replace(",", "."));
      if (isNaN(r)) return;
      const stop = r === 0;
      const unit = activeInf.doseUnit;
      append(cs.caseId, "INFUSION_RATE_CHANGED", { id: activeInf.id, drug: activeInf.drug, rateMlH: r, weightBasedDose: r, doseUnit: unit, summary: stop ? "Fin" : `${formatNum(r)} ${unit}` }, at);
      onDone(stop ? `Fin de perfusión: ${activeInf.drug}` : `Ritmo actualizado: ${activeInf.drug}`);
      onClose();
      return;
    }
    const r = parseFloat(newRate.replace(",", "."));
    if (isNaN(r)) return;
    if (r === 0) {
      append(cs.caseId, "INFUSION_RATE_CHANGED", { id: activeInf.id, drug: activeInf.drug, rateMlH: 0, weightBasedDose: 0, doseUnit: activeInf.doseUnit, summary: "Fin" }, at);
      onDone(`Fin de perfusión: ${activeInf.drug}`);
      onClose();
      return;
    }
    if (!localMaxOk(activeInf.drug, at, 0, activeInf.adrenaline ?? false)) return;
    if (!changeCalc) return;
    let summary = changeCalc.summary;
    if (activeInf.drug.toLowerCase() === "propofol" && !changeCalc.doseUnit.startsWith("mg/kg/h") && cs.preop.weightKg) {
      const mg = computeInfusion({ amount: activeInf.amount, amountUnit: activeInf.amountUnit as MassUnit, diluentVolumeMl: activeInf.diluentVolumeMl, rateMlH: r, weightKg: cs.preop.weightKg, doseUnit: "mg/kg/h" });
      summary = `${changeCalc.summary} · ${formatNum(mg.weightBasedDose)} mg/kg/h`;
    }
    append(cs.caseId, "INFUSION_RATE_CHANGED", { id: activeInf.id, drug: activeInf.drug, rateMlH: r, weightBasedDose: changeCalc.weightBasedDose, doseUnit: changeCalc.doseUnit, summary }, at);
    onDone(`Ritmo actualizado: ${activeInf.drug}`);
    onClose();
  }

  const showChangeMode = mode === "infusion" && !!activeInf;
  const chipDrugs = useMemo(
    () =>
      mode === "induccion" || mode === "diluciones" || mode === "pediatrica"
        ? []
        : drugsForMode(mode).filter((d) => !onlyLocal || !!localAnestheticMax(d.name)),
    [mode, customDrugs, onlyLocal],
  );

  return (
    <Modal title="Administrar fármaco" onClose={handleClose}>
      <div className="seg">
        <button className={mode === "bolus" ? "on" : ""} onClick={() => setMode("bolus")} disabled={isGas || isFluid || showChangeMode}>
          Bolus
        </button>
        <button className={mode === "infusion" ? "on" : ""} onClick={() => setMode("infusion")}>
          Perfusión
        </button>
        <button className={mode === "induccion" ? "on" : ""} onClick={() => setMode("induccion")} disabled={showChangeMode}>
          Plantillas
        </button>
        <button className={mode === "diluciones" ? "on" : ""} onClick={() => setMode("diluciones")} disabled={showChangeMode}>
          Diluciones
        </button>
        <button className={mode === "pediatrica" ? "on" : ""} onClick={() => setMode("pediatrica")} disabled={showChangeMode}>
          Pediátrica
        </button>
      </div>

      {mode === "diluciones" ? (
        <TemplatePanel
          cs={cs}
          onDone={onDone}
          onClose={onClose}
          onStartInfusion={(name) => {
            pickDrug(name);
            setMode("infusion");
          }}
        />
      ) : mode === "induccion" ? (
        <InductionTemplatePicker templates={inductionTemplates} weightKg={cs.preop.weightKg ?? undefined} onLoad={loadTemplate} />
      ) : mode === "pediatrica" ? (
        <PediatricCalculator weight={pedWeight} onWeight={setPedWeight} />
      ) : (
        <>
          <div className="field">
            <label>Fármaco {drug && <span className="muted">· grupo {def?.group ?? "libre"}</span>}</label>
            {recents.length > 0 && (
              <div style={{ margin: "0 0 8px" }}>
                <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>Recientes</div>
                <div className="chips">
                  {recents.map((n) => (
                    <button key={n} className={`chip ${drug === n ? "on" : ""}`} onClick={() => pickDrug(n)}>
                      ↻ {n}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="chips" style={{ marginBottom: 10 }}>
              {chipDrugs.map((d) => {
                const running = cs.infusions.some((i) => i.active && i.drug.toLowerCase() === d.name.toLowerCase());
                return (
                  <button key={d.name} className={`chip ${drug === d.name ? "on" : ""}`} onClick={() => pickDrug(d.name)}>
                    {d.name} {running && <small style={{ color: "var(--accent)" }}>● en curso</small>}
                  </button>
                );
              })}
            </div>
            <input type="text" placeholder="Otro fármaco (escribe el nombre)" value={drug} onChange={(e) => setDrug(e.target.value)} />
            {isCustomDrug && (
              <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                Fármaco nuevo: indica dosis, unidad y vía. Al guardarlo quedará añadido a la lista para los siguientes casos.
              </div>
            )}
          </div>

          {allergyHit && (
            <div className="alert danger">
              Aviso de seguridad: este fármaco podría coincidir con una alergia registrada ("{cs.preop.allergies}"). Verifica antes de administrar.
            </div>
          )}

          {lactationHit && (
            <div className={`alert ${lactationHit.level === "evitar" ? "danger" : ""}`}>
              Lactancia materna: {lactationHit.level === "evitar" ? "compatibilidad DESFAVORABLE" : "usar con precaución"}
              {lactationHit.note ? ` — ${lactationHit.note}` : ""}. Consulta la ficha en{" "}
              <a href={`https://www.e-lactancia.org/breastfeeding/${encodeURIComponent(drug.trim().toLowerCase())}/product/`} target="_blank" rel="noreferrer">
                e-lactancia.org
              </a>
              . Dato orientativo.
            </div>
          )}

          <TimeField
            value={time}
            onChange={setTime}
            label={showChangeMode ? "Hora del cambio" : pending.length > 0 ? "Hora (común a los fármacos de la lista)" : mode === "infusion" ? "Hora de inicio de la perfusión" : "Hora de administración"}
          />

          {!showChangeMode && (mode === "bolus" || (mode === "infusion" && !isGas && !isFluid)) && (
            <div className="field">
              <label>Vía de administración</label>
              <select value={route} onChange={(e) => setRoute(e.target.value)}>
                {ROUTES.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
              {route === OTHER_ROUTE && (
                <input
                  type="text"
                  style={{ marginTop: 6 }}
                  placeholder="Escribe la vía"
                  value={routeOther}
                  onChange={(e) => setRouteOther(e.target.value)}
                />
              )}
            </div>
          )}

          {!showChangeMode && isLocalAnesthetic && (
            <div className="field">
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                <input type="checkbox" checked={withAdr} onChange={(e) => setWithAdr(e.target.checked)} />
                Con adrenalina (vasoconstrictor) — usa la dosis máxima mayor
              </label>
            </div>
          )}

          {mode === "bolus" ? (
            isConcVol ? (
              <>
                <div className="alert">Anestésico local: indica concentración y volumen (se calculan los mg).</div>
                <div className="row">
                  <div className="field">
                    <label>Concentración (%)</label>
                    <input inputMode="decimal" type="text" value={conc} onChange={(e) => setConc(e.target.value)} placeholder="Ej. 0,5" />
                  </div>
                  <div className="field">
                    <label>Volumen (ml)</label>
                    <input inputMode="decimal" type="text" value={volml} onChange={(e) => setVolml(e.target.value)} placeholder="Ej. 3" />
                  </div>
                </div>
                {concVolDose != null && (
                  <div className="calc-box">
                    <div className="muted" style={{ fontSize: 13 }}>Dosis total</div>
                    <div className="big">{formatNum(concVolDose)} mg</div>
                  </div>
                )}
                <button className="btn block lg" onClick={addToList} disabled={!drug || !concVolDose}>
                  ➕ Añadir a la lista
                </button>
              </>
            ) : (
              <>
                {lastBolus && (
                  <div className="field">
                    <label>Re-dosis</label>
                    <button
                      className="chip"
                      onClick={() => {
                        setDose(String(lastBolus.dose));
                        setUnit(lastBolus.unit);
                      }}
                    >
                      ↻ Repetir última: {formatNum(lastBolus.dose)} {lastBolus.unit}
                    </button>
                  </div>
                )}
                {def?.commonBolus && (
                  <div className="field">
                    <label>Dosis frecuentes</label>
                    <div className="chips">
                      {def.commonBolus.map((b) => (
                        <button key={b} className={`chip ${dose === String(b) ? "on" : ""}`} onClick={() => setDose(String(b))}>
                          {b} {def.defaultUnit}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="row">
                  <div className="field">
                    <label>Dosis</label>
                    <input inputMode="decimal" type="text" value={dose} onChange={(e) => setDose(e.target.value)} />
                  </div>
                  <div className="field">
                    <label>Unidad</label>
                    <select value={unit} onChange={(e) => setUnit(e.target.value)}>
                      {DRUG_UNITS.map((u) => (
                        <option key={u}>{u}</option>
                      ))}
                    </select>
                  </div>
                </div>
                <button className="btn block lg" onClick={addToList} disabled={!drug || !dose}>
                  ➕ Añadir a la lista
                </button>
              </>
            )
          ) : showChangeMode ? (
            <>
              <div className="calc-box">
                <div className="muted" style={{ fontSize: 13 }}>Perfusión en curso de {activeInf!.drug}</div>
                <div className="big" style={{ fontSize: 18 }}>{activeInf!.summary}</div>
              </div>
              {activeInf!.fluid ? (
                <>
                  <div className="alert">Suero en curso. Al finalizar se calcula el ritmo medio ({FLUID_VOLUME} ml / tiempo).</div>
                  <button className="btn danger block lg" onClick={finishFluid}>
                    Finalizar suero
                  </button>
                </>
              ) : activeInf!.gas ? (
                <>
                  <div className="field">
                    <label>Nuevo % espirado (0 para finalizar)</label>
                    <input inputMode="decimal" type="text" value={gasPercent} onChange={(e) => setGasPercent(e.target.value)} placeholder="Ej. 1,5 · 0 = fin" autoFocus />
                  </div>
                  <button className={`btn block lg ${gasPercent === "0" ? "danger" : "primary"}`} onClick={saveRateChange} disabled={gasPercent === ""}>
                    {gasPercent === "0" ? "Finalizar" : "Actualizar %"}
                  </button>
                </>
              ) : activeInf!.tci ? (
                <>
                  <div className="field">
                    <label>
                      Nuevo objetivo {activeInf!.tci === "plasma" ? "plasmático (Cp)" : "de efecto (Ce)"} en {activeInf!.tciUnit ?? "µg/ml"} — 0 para finalizar
                    </label>
                    <input inputMode="decimal" type="text" value={newRate} onChange={(e) => setNewRate(e.target.value)} placeholder="Ej. 3 · 0 = fin" autoFocus />
                  </div>
                  {newRate !== "0" && tciDef && (
                    <div className="field">
                      <label>Modelo farmacocinético (opcional)</label>
                      <select value={tciModel} onChange={(e) => setTciModel(e.target.value)}>
                        <option value="">— sin modelo —</option>
                        {tciDef.models.map((m) => (
                          <option key={m}>{m}</option>
                        ))}
                      </select>
                    </div>
                  )}
                  {newRate === "0" && (
                    <div className="row">
                      <div className="field">
                        <label>Total infundido según bomba (opcional)</label>
                        <input inputMode="decimal" type="text" value={totalInfused} onChange={(e) => setTotalInfused(e.target.value)} placeholder="Ej. 420" />
                      </div>
                      <div className="field">
                        <label>Unidad</label>
                        <select value={totalInfusedUnit} onChange={(e) => setTotalInfusedUnit(e.target.value)}>
                          <option>mg</option>
                          <option>µg</option>
                          <option>ml</option>
                        </select>
                      </div>
                    </div>
                  )}
                  <button className={`btn block lg ${newRate === "0" ? "danger" : "primary"}`} onClick={saveRateChange} disabled={newRate === ""}>
                    {newRate === "0" ? "Finalizar perfusión" : "Actualizar objetivo TCI"}
                  </button>
                </>
              ) : isSimpleRateDoseUnit(activeInf!.doseUnit) ? (
                <>
                  <div className="field">
                    <label>Nuevo ritmo ({activeInf!.doseUnit}) — escribe 0 para finalizar</label>
                    <input inputMode="decimal" type="text" value={newRate} onChange={(e) => setNewRate(e.target.value)} placeholder="Ej. 6 · 0 = fin" autoFocus />
                  </div>
                  <button className={`btn block lg ${newRate === "0" ? "danger" : "primary"}`} onClick={saveRateChange} disabled={newRate === ""}>
                    {newRate === "0" ? "Finalizar perfusión" : "Actualizar ritmo"}
                  </button>
                </>
              ) : (
                <>
                  <div className="field">
                    <label>Nuevo ritmo (ml/h) — escribe 0 para finalizar</label>
                    <input inputMode="decimal" type="text" value={newRate} onChange={(e) => setNewRate(e.target.value)} placeholder="Ej. 8 · 0 = fin" autoFocus />
                  </div>
                  {changeCalc && newRate && parseFloat(newRate.replace(",", ".")) > 0 && (
                    <div className="calc-box">
                      <div className="muted" style={{ fontSize: 13 }}>Nueva dosis calculada</div>
                      <div className="big">{formatNum(parseFloat(newRate.replace(",", ".")))} ml/h · {formatNum(changeCalc.weightBasedDose)} {changeCalc.doseUnit}</div>
                    </div>
                  )}
                  <button className={`btn block lg ${newRate === "0" ? "danger" : "primary"}`} onClick={saveRateChange} disabled={newRate === ""}>
                    {newRate === "0" ? "Finalizar perfusión" : "Actualizar ritmo"}
                  </button>
                </>
              )}
            </>
          ) : isGas ? (
            <>
              <div className="alert">Gas anestésico: registra el % en aire espirado. Para cambiarlo o finalizarlo, vuelve a pulsar el fármaco.</div>
              <div className="field">
                <label>% en aire espirado</label>
                <input inputMode="decimal" type="text" value={gasPercent} onChange={(e) => setGasPercent(e.target.value)} placeholder="Ej. 2,0" />
              </div>
              <button className="btn block lg" onClick={addToList} disabled={!drug || !gasPercent}>
                ➕ Añadir a la lista
              </button>
            </>
          ) : isFluid ? (
            <>
              <div className="alert">Suero: se cargan {FLUID_VOLUME} ml automáticamente. Para terminarlo, vuelve a pulsarlo y finaliza (calcula el ritmo medio).</div>
              <button className="btn block lg" onClick={addToList} disabled={!drug}>
                ➕ Añadir {drug || "suero"} ({FLUID_VOLUME} ml) a la lista
              </button>
            </>
          ) : isSimpleRate ? (
            <>
              <div className="alert">Perfusión en {simpleRateUnit}: indica el ritmo. Para cambiarlo o finalizarlo, vuelve a pulsar el fármaco.</div>
              <div className="field">
                <label>Ritmo ({simpleRateUnit})</label>
                <input inputMode="decimal" type="text" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="Ej. 3" autoFocus />
              </div>
              <button className="btn block lg" onClick={addToList} disabled={!drug || !rate}>
                ➕ Añadir a la lista
              </button>
            </>
          ) : (
            <>
              <div className="field">
                <label>Unidad del ritmo</label>
                <select value={rateUnit} onChange={(e) => setRateUnit(e.target.value)}>
                  {RATE_UNITS.map((u) => (
                    <option key={u}>{u}</option>
                  ))}
                </select>
              </div>

              {isTci ? (
                <>
                  <div className="alert">
                    Modo TCI ({tciMode === "plasma" ? "objetivo plasmático, Cp" : "objetivo de efecto, Ce"}): registra la concentración objetivo; la bomba de TCI gestiona el ritmo.
                  </div>
                  <div className="row">
                    <div className="field">
                      <label>Concentración objetivo</label>
                      <input inputMode="decimal" type="text" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="Ej. 3" autoFocus />
                    </div>
                    <div className="field">
                      <label>Unidad</label>
                      <select value={tciUnit} onChange={(e) => setTciUnit(e.target.value)}>
                        <option>µg/ml</option>
                        <option>ng/ml</option>
                      </select>
                    </div>
                  </div>
                  {tciDef && (
                    <div className="field">
                      <label>Modelo farmacocinético (opcional)</label>
                      <select value={tciModel} onChange={(e) => setTciModel(e.target.value)}>
                        <option value="">— sin modelo —</option>
                        {tciDef.models.map((m) => (
                          <option key={m}>{m}</option>
                        ))}
                      </select>
                    </div>
                  )}
                  <button className="btn block lg" onClick={addToList} disabled={!drug || !rate}>
                    ➕ Añadir TCI a la lista
                  </button>
                </>
              ) : (
                <>
                  {dils.length > 0 && (
                    <div className="field">
                      <label>Dilución estándar (editable)</label>
                      <div className="chips">
                        {dils.map((d) => (
                          <button
                            key={d.label}
                            className="chip"
                            onClick={() => {
                              setAmount(String(d.amount));
                              setAmountUnit(d.amountUnit);
                              setDiluent(String(d.diluentMl));
                            }}
                          >
                            {d.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="row">
                    <div className="field">
                      <label>Principio activo</label>
                      <input inputMode="decimal" type="text" value={amount} onChange={(e) => setAmount(e.target.value)} />
                    </div>
                    <div className="field">
                      <label>Unidad</label>
                      <select value={amountUnit} onChange={(e) => setAmountUnit(e.target.value as MassUnit)}>
                        <option value="mg">mg</option>
                        <option value="mcg">mcg</option>
                      </select>
                    </div>
                  </div>
                  <div className="field">
                    <label>Volumen del disolvente (ml)</label>
                    <input inputMode="decimal" type="text" value={diluent} onChange={(e) => setDiluent(e.target.value)} />
                  </div>
                  {calc && (
                    <div className="calc-box">
                      <div className="muted" style={{ fontSize: 13 }}>Concentración final</div>
                      <div className="big">{formatNum(calc.concentration)} {calc.concentrationUnit}</div>
                    </div>
                  )}
                  <div className="row">
                    <div className="field">
                      <label>{isMlh ? "Ritmo (ml/h)" : `Dosis (${rateUnit})`}</label>
                      <input inputMode="decimal" type="text" value={rate} onChange={(e) => setRate(e.target.value)} />
                    </div>
                    <div className="field">
                      <label>Peso (kg)</label>
                      <input inputMode="decimal" type="text" value={weight} onChange={(e) => setWeight(e.target.value)} />
                    </div>
                  </div>
                  {isMlh && (
                    <div className="field">
                      <label>Expresar dosis en</label>
                      <select value={doseUnit} onChange={(e) => setDoseUnit(e.target.value as DoseRateUnit)}>
                        {DOSE_UNITS.map((u) => (
                          <option key={u}>{u}</option>
                        ))}
                      </select>
                    </div>
                  )}
                  {calc && rate && (
                    <div className="calc-box">
                      <div className="muted" style={{ fontSize: 13 }}>Se conservan ambos datos (ml/h y dosis ponderada)</div>
                      <div className="big">{calc.summary}</div>
                      {isPropofol && propofolMgKgH && !doseUnit.startsWith("mg/kg/h") && (
                        <div className="big" style={{ fontSize: 18 }}>{formatNum(propofolMgKgH.weightBasedDose)} mg/kg/h</div>
                      )}
                    </div>
                  )}
                  {!weight && <div className="alert danger">Introduce el peso para calcular la dosis ponderada.</div>}
                  <button className="btn block lg" onClick={addToList} disabled={!drug || !calc}>
                    ➕ Añadir a la lista
                  </button>
                </>
              )}
            </>
          )}

          {!showChangeMode && (
            <>
              {pending.length > 0 && (
                <div className="card" style={{ background: "var(--bg)", marginTop: 12 }}>
                  <div className="section-title" style={{ margin: "0 0 6px" }}>Lista a registrar ({pending.length}) · se guardan a la hora indicada arriba</div>
                  <div className="pill-list">
                    {pending.map((it) =>
                      it.kind === "bolus" ? (
                        <div className="pill" key={it.key} style={{ flexWrap: "wrap", gap: 6 }}>
                          <span className="m" style={{ flex: "1 1 130px" }}>
                            <strong>{it.drug}</strong> <span className="sm muted">{it.route}{it.concVol ? " · anest. local" : ""}</span>
                          </span>
                          {it.concVol ? (
                            <>
                              <input inputMode="decimal" style={{ width: 64 }} placeholder="%" value={it.conc ?? ""} onChange={(e) => updatePendingBolus(it.key, "conc", e.target.value)} />
                              <input inputMode="decimal" style={{ width: 64 }} placeholder="ml" value={it.vol ?? ""} onChange={(e) => updatePendingBolus(it.key, "vol", e.target.value)} />
                              <span className="sm muted">mg</span>
                            </>
                          ) : (
                            <>
                              <input inputMode="decimal" style={{ width: 90 }} placeholder="dosis" value={it.dose} onChange={(e) => updatePendingBolus(it.key, "dose", e.target.value)} />
                              <span className="sm muted">{it.unit}</span>
                            </>
                          )}
                          <button className="btn ghost" style={{ minHeight: 36, padding: "0 10px" }} onClick={() => removePending(it.key)} title="Quitar de la lista">
                            ✕
                          </button>
                        </div>
                      ) : (
                        <div className="pill" key={it.key}>
                          <span className="m">
                            <strong>{it.drug}</strong> <small className="muted">perfusión</small>
                            <div className="sm">{it.summary}</div>
                          </span>
                          <button className="btn ghost" style={{ minHeight: 36, padding: "0 10px" }} onClick={() => removePending(it.key)} title="Quitar de la lista">
                            ✕
                          </button>
                        </div>
                      ),
                    )}
                  </div>
                </div>
              )}
              <button className="btn primary block lg" style={{ marginTop: 12 }} onClick={commitAll} disabled={pending.length === 0 && !currentEntryItem()}>
                {(() => {
                  const n = pending.length + (currentEntryItem() ? 1 : 0);
                  return n >= 2 ? `Registrar ${n} fármacos` : n === 1 ? "Registrar fármaco" : "Registrar";
                })()}
              </button>
            </>
          )}
        </>
      )}
    </Modal>
  );
}

// Selector de plantillas de inducción: lista las plantillas del servidor y las carga en la
// lista de fármacos con las dosis calculadas al peso del paciente.
function InductionTemplatePicker({ templates, weightKg, onLoad }: { templates: ApiInductionTemplate[]; weightKg?: number; onLoad: (t: ApiInductionTemplate) => void }) {
  if (templates.length === 0) {
    return (
      <div className="empty">
        No hay plantillas de inducción. Un administrador puede crearlas en Administración → Ajustes → «Plantillas inducción».
      </div>
    );
  }
  return (
    <div>
      <p className="sub">
        Carga una plantilla en la lista de fármacos. Las dosis por kg se calculan con el peso del paciente
        {weightKg ? ` (${formatNum(weightKg)} kg)` : " — sin peso registrado, quedarán vacías para que las completes"}. Podrás ajustarlas antes de registrar.
      </p>
      <div className="pill-list">
        {templates.map((t) => (
          <button key={t.id} className="btn block" style={{ justifyContent: "flex-start", textAlign: "left", height: "auto", padding: "10px 12px" }} onClick={() => onLoad(t)}>
            <span>
              <strong>{t.name}</strong>
              <div className="sm muted">
                {t.drugs.map((d) => `${d.drug} ${d.dose} ${d.unit ?? "mg"}${d.perKg ? "/kg" : ""}`).join(" · ")}
              </div>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function rid(): string {
  return "r-" + Math.random().toString(36).slice(2, 10);
}

function formatPedDose(pd: PedDose, w: number): string {
  const total = pd.perKg * w;
  const capped = pd.max != null ? Math.min(total, pd.max) : total;
  const val = formatNum(Math.round(capped * 100) / 100);
  const perKg = `${formatNum(pd.perKg)} ${pd.unit}/kg`;
  if (pd.isMax) return `máx ${val} ${pd.unit} (${perKg})`;
  const capNote = pd.max != null && total > pd.max ? ` · tope ${formatNum(pd.max)} ${pd.unit}` : "";
  return `${val} ${pd.unit} (${perKg})${capNote}`;
}

function PediatricCalculator({ weight, onWeight }: { weight: string; onWeight: (v: string) => void }) {
  const w = parseFloat(weight.replace(",", "."));
  const valid = isFinite(w) && w > 0;
  const entries = Object.entries(PED_DOSES);
  return (
    <div>
      <div className="alert">
        Calculadora auxiliar de dosis pediátrica. <b>Orientativa</b>: verifica siempre con protocolos y ficha técnica. Los anestésicos locales
        muestran la <b>dosis máxima</b> de seguridad.
      </div>
      <div className="field">
        <label>Peso (kg)</label>
        <input inputMode="decimal" type="text" value={weight} onChange={(e) => onWeight(e.target.value)} placeholder="Ej. 18" autoFocus />
      </div>
      {!valid ? (
        <div className="empty">Introduce el peso para calcular las dosis.</div>
      ) : (
        <table className="mini-table" style={{ width: "100%", fontSize: 13 }}>
          <thead>
            <tr>
              <th style={{ textAlign: "left" }}>Fármaco</th>
              <th style={{ textAlign: "left" }}>Dosis estimada</th>
            </tr>
          </thead>
          <tbody>
            {entries.map(([name, pd]) => (
              <tr key={name}>
                <td style={{ paddingRight: 8 }}>{name}</td>
                <td>
                  {formatPedDose(pd, w)}
                  {pd.note ? <span className="muted"> · {pd.note}</span> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
