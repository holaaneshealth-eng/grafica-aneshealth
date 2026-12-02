import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "./store/store";
import { setUnauthorizedHandler } from "./api";
import { Login, ChangePassword } from "./screens/Login";
import { Admin } from "./screens/Admin";
import { Home } from "./screens/Home";
import { Phase1, phase1Complete } from "./screens/Phase1";
import { Phase2, phase2Ready } from "./screens/Phase2";
import { Summary } from "./screens/Summary";
import { LaborScreen } from "./screens/LaborScreen";
import { DrugModal } from "./components/DrugModal";
import { VitalsModal } from "./components/VitalsModal";
import { IncidentModal } from "./components/IncidentModal";
import { RelayModal } from "./components/AnesthSign";
import { TimeField } from "./components/TimeField";
import { hhmmss, nowLocalInput, isoFromLocalInput } from "./utils/time";
import { matchAntibiotic } from "./domain/clinical";

type Modal = null | "drug" | "vitals" | "incident" | "relay";
const INACTIVITY_MS = 30 * 60 * 1000; // cierre de sesion por inactividad

export default function App() {
  const user = useStore((s) => s.user);
  const booting = useStore((s) => s.booting);
  const bootstrap = useStore((s) => s.bootstrap);
  const handleUnauthorized = useStore((s) => s.handleUnauthorized);
  const logout = useStore((s) => s.logout);
  const theme = useStore((s) => s.theme);
  const toggleTheme = useStore((s) => s.toggleTheme);

  const activeCaseId = useStore((s) => s.activeCaseId);
  const openCase = useStore((s) => s.openCase);
  const setActiveCase = useStore((s) => s.setActiveCase);
  const append = useStore((s) => s.append);
  const online = useStore((s) => s.online);
  const setOnline = useStore((s) => s.setOnline);
  const flush = useStore((s) => s.flush);
  const pending = useStore((s) => s.pending.length);
  const canWrite = useStore((s) => s.canWrite);
  const cases = useStore((s) => s.cases);

  const events = useStore((s) => s.events);
  const cs = useStore((s) => (activeCaseId ? s.getCaseState(activeCaseId) : null));
  void events;

  const [modal, setModal] = useState<Modal>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [clock, setClock] = useState(new Date().toISOString());
  const [showAdmin, setShowAdmin] = useState(false);
  const [vitalsTime, setVitalsTime] = useState<string | undefined>(undefined);
  // Pregunta de entrada a quirófano al pasar de preoperatorio a quirófano.
  const [entradaPrompt, setEntradaPrompt] = useState(false);
  const [entradaTime, setEntradaTime] = useState<string>(nowLocalInput());
  const [reminderMin, setReminderMin] = useState<number>(() => {
    const v = typeof localStorage !== "undefined" ? localStorage.getItem("ah-reminder-min") : null;
    return v ? parseInt(v, 10) : 5;
  });

  const showToast = useCallback((m: string) => {
    setToast(m);
    setTimeout(() => setToast(null), 1900);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler((code) => handleUnauthorized(code));
    void bootstrap();
  }, [bootstrap, handleUnauthorized]);

  useEffect(() => {
    const t = setInterval(() => setClock(new Date().toISOString()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    const iv = setInterval(() => void flush(), 5000);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
      clearInterval(iv);
    };
  }, [setOnline, flush]);

  // Cierre de sesion por inactividad.
  const idleRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!user) return;
    const reset = () => {
      window.clearTimeout(idleRef.current);
      idleRef.current = window.setTimeout(() => {
        void logout();
        showToast("Sesión cerrada por inactividad");
      }, INACTIVITY_MS);
    };
    const evs = ["mousemove", "keydown", "touchstart", "click"];
    evs.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    reset();
    return () => {
      evs.forEach((e) => window.removeEventListener(e, reset));
      window.clearTimeout(idleRef.current);
    };
  }, [user, logout, showToast]);

  if (booting) {
    return (
      <div className="login-wrap">
        <div className="login-card" style={{ textAlign: "center" }}>Cargando...</div>
      </div>
    );
  }
  if (!user) return <Login />;
  if (user.mustChangePassword) return <ChangePassword />;

  const activeCase = cases.find((c) => c.caseId === activeCaseId);
  const writable = activeCaseId ? canWrite(activeCaseId) : false;
  // La cuenta de administrador NO puede firmar; firma el propietario del caso (con PIN del anestesiólogo).
  const canSign = !!activeCase && user.role !== "admin" && activeCase.ownerUserId === user.id && activeCase.status !== "signed";
  const canReopen = !!activeCase && activeCase.status === "closed" && (user.role === "admin" || activeCase.ownerUserId === user.id);
  const showEditingFlow = cs && writable && cs.phase !== "CLOSED";
  // Analgesia de parto en curso (aún no convertida a cesárea): flujo propio.
  const laborActive = !!cs && cs.caseType === "analgesia_parto" && !cs.convertedAt;

  // Recordatorio de constantes: minutos desde el último registro.
  const lastVitalsMs = cs
    ? Math.max(new Date(cs.createdAt).getTime(), ...cs.vitals.map((v) => new Date(v.at).getTime()))
    : 0;
  const minsSinceVitals = Math.floor((Date.parse(clock) - lastVitalsMs) / 60000);
  const vitalsOverdue = !!showEditingFlow && cs?.phase === "OR" && minsSinceVitals >= reminderMin;

  // Recordatorio de redosificación de antibiótico profiláctico.
  const antibioticReminder = (() => {
    if (!cs || cs.phase !== "OR") return null;
    const name = cs.preop.antibiotic?.trim();
    if (!name) return null;
    const match = matchAntibiotic(name);
    if (!match || match.minutes == null) return null;
    const times: number[] = [];
    if (cs.preop.antibioticTime) times.push(new Date(cs.preop.antibioticTime).getTime());
    cs.boluses.forEach((b) => {
      if (matchAntibiotic(b.drug)?.label === match.label) times.push(new Date(b.at).getTime());
    });
    if (times.length === 0) return null;
    const last = Math.max(...times);
    const elapsedMin = Math.floor((Date.parse(clock) - last) / 60000);
    if (elapsedMin < match.minutes) return null;
    return { label: match.label, elapsedMin, interval: match.minutes };
  })();

  function changeReminder(min: number) {
    setReminderMin(min);
    try {
      localStorage.setItem("ah-reminder-min", String(min));
    } catch {
      /* ignore */
    }
  }
  function openVitalsAt(iso?: string) {
    setVitalsTime(iso);
    setModal("vitals");
  }

  function advanceFromPhase1() {
    if (cs && phase1Complete(cs)) {
      append(cs.caseId, "PHASE_COMPLETED", { from: "PREOP", next: "OR" });
      // Se pregunta si registrar la entrada a quirófano ahora, con la hora editable.
      setEntradaTime(nowLocalInput());
      setEntradaPrompt(true);
    }
  }
  function confirmEntrada() {
    if (cs) {
      append(cs.caseId, "MILESTONE", { id: "m-" + Date.now(), at: isoFromLocalInput(entradaTime), label: "Entrada a quirófano" });
      showToast("Entrada a quirófano registrada");
    }
    setEntradaPrompt(false);
  }
  function endSurgery() {
    if (cs) append(cs.caseId, "SURGERY_ENDED", {});
  }

  return (
    <div className="app">
      <header className="topbar">
        <div
          className="brand"
          onClick={() => {
            setActiveCase(null);
            setShowAdmin(false);
          }}
          style={{ cursor: "pointer" }}
        >
          <span className="logo">A</span>
          <span className="no-print">AnesHealth</span>
        </div>
        {cs && !showAdmin && <span className="ia-badge">{cs.ia}</span>}
        <span className="spacer" />
        <span className={`status-dot ${online ? "" : "off"} no-print`}>
          <i />
          {online ? (pending > 0 ? `Sync ${pending}` : "En línea") : "Offline"}
        </span>
        <span className="clock no-print">{hhmmss(clock).slice(0, 5)}</span>
        <button
          className="link-btn no-print"
          onClick={toggleTheme}
          title={theme === "dark" ? "Cambiar a modo claro" : "Cambiar a modo oscuro"}
          aria-label={theme === "dark" ? "Cambiar a modo claro" : "Cambiar a modo oscuro"}
        >
          {theme === "dark" ? "☀" : "☾"}
        </button>
        <span className="user-chip no-print">
          {user.displayName}
          {user.role === "admin" && (
            <button className="link-btn" onClick={() => setShowAdmin((v) => !v)}>
              Admin
            </button>
          )}
          <button className="link-btn" onClick={() => void logout()}>
            Salir
          </button>
        </span>
      </header>

      <main className="content">
        {showAdmin && user.role === "admin" ? (
          <Admin onClose={() => setShowAdmin(false)} onToast={showToast} />
        ) : (
          <>
            {!cs && <Home onOpen={(id) => void openCase(id)} onToast={showToast} />}

            {cs && (
              <>
                {!writable && cs.phase !== "CLOSED" && (
                  <div className="alert" style={{ marginTop: 4 }}>
                    Modo solo lectura. No eres el responsable de este paciente o el caso ya no está activo.
                  </div>
                )}

                {showEditingFlow && laborActive && <LaborScreen cs={cs} onToast={showToast} />}

                {showEditingFlow && !laborActive && (
                  <div className="stepper no-print">
                    <div className={`step ${cs.phase === "PREOP" ? "active" : "done"}`}>1. Preparación</div>
                    <div className={`step ${cs.phase === "OR" ? "active" : ""}`}>2. Quirófano</div>
                    <div className="step">3. Cierre</div>
                  </div>
                )}

                {showEditingFlow && !laborActive && cs.phase === "PREOP" && (
                  <>
                    <Phase1 cs={cs} />
                    <button className="btn primary block lg no-print" disabled={!phase1Complete(cs)} onClick={advanceFromPhase1}>
                      {phase1Complete(cs) ? "Continuar a quirófano" : "Completa todos los campos"}
                    </button>
                  </>
                )}

                {showEditingFlow && !laborActive && cs.phase === "OR" && antibioticReminder && (
                  <div className="alert danger" style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span style={{ flex: 1 }}>
                      💉 Redosis de antibiótico: <strong>{antibioticReminder.label}</strong> — han pasado{" "}
                      {antibioticReminder.elapsedMin} min (intervalo {antibioticReminder.interval} min). Considera redosificar.
                    </span>
                    <button className="btn primary" onClick={() => setModal("drug")}>
                      Registrar dosis
                    </button>
                  </div>
                )}

                {showEditingFlow && !laborActive && cs.phase === "OR" && (
                  <>
                    <Phase2 cs={cs} onToast={showToast} onAddVitalsAt={openVitalsAt} />
                    <button
                      className="btn primary block lg no-print"
                      style={{ marginTop: 8 }}
                      disabled={!phase2Ready(cs)}
                      onClick={endSurgery}
                    >
                      {phase2Ready(cs) ? "Fin de cirugía" : "Registra monitorización y técnica"}
                    </button>
                  </>
                )}

                {!showEditingFlow && <Summary cs={cs} onToast={showToast} canSign={canSign} canReopen={canReopen} />}
              </>
            )}
          </>
        )}
      </main>

      {cs && vitalsOverdue && modal === null && (
        <div className="reminder-banner no-print">
          <span>⏱ Constantes: hace {minsSinceVitals} min</span>
          <span className="spacer" />
          <select value={reminderMin} onChange={(e) => changeReminder(parseInt(e.target.value, 10))} title="Cada cuántos minutos avisar">
            <option value={5}>cada 5 min</option>
            <option value={10}>cada 10 min</option>
            <option value={15}>cada 15 min</option>
          </select>
          <button className="btn primary" onClick={() => openVitalsAt(undefined)}>
            Registrar
          </button>
        </div>
      )}

      {cs && showEditingFlow && cs.phase === "OR" && (
        <nav className="actionbar no-print">
          <button className="btn primary" onClick={() => setModal("drug")}>
            + Fármaco
          </button>
          <button className="btn" onClick={() => openVitalsAt(undefined)}>
            + Constantes
          </button>
          <button className="btn danger" onClick={() => setModal("incident")}>
            Incidencia
          </button>
          <button className="btn" onClick={() => setModal("relay")}>
            Relevo
          </button>
        </nav>
      )}

      {cs && modal === "drug" && <DrugModal cs={cs} onClose={() => setModal(null)} onDone={showToast} />}
      {cs && modal === "vitals" && (
        <VitalsModal
          cs={cs}
          initialTime={vitalsTime}
          onClose={() => {
            setModal(null);
            setVitalsTime(undefined);
          }}
          onDone={showToast}
        />
      )}
      {cs && modal === "incident" && <IncidentModal cs={cs} onClose={() => setModal(null)} onDone={showToast} />}
      {cs && modal === "relay" && <RelayModal cs={cs} onClose={() => setModal(null)} onDone={showToast} />}

      {cs && entradaPrompt && (
        <div className="modal-backdrop" onClick={() => setEntradaPrompt(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-grip" />
            <div className="modal-head">
              <h3>¿Registrar la entrada a quirófano ahora?</h3>
            </div>
            <p className="sub">Se guardará como hito con la hora indicada. Puedes ajustarla si no coincide con la entrada real.</p>
            <TimeField value={entradaTime} onChange={setEntradaTime} label="Hora de entrada a quirófano" />
            <div className="grid2" style={{ marginTop: 8 }}>
              <button className="btn primary lg" onClick={confirmEntrada}>
                Registrar
              </button>
              <button className="btn lg" onClick={() => setEntradaPrompt(false)}>
                Más tarde
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
