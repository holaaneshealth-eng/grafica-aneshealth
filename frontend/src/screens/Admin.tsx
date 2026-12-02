import { useEffect, useState } from "react";
import { api, ApiError, type AdminUserRow, type AuditEntry, type ApiAnesthesiologistAdmin, type ApiInductionTemplate } from "../api";
import { hhmmss, dmy } from "../utils/time";
import { useStore } from "../store/store";
import { DRUGS, drugByName } from "../domain/drugs";

// Vías de administración ofrecidas al definir una plantilla de inducción.
const TEMPLATE_ROUTES = ["IV", "IM", "Subcutánea", "Intradural", "Epidural", "Perineural", "Inhalatoria", "Intranasal", "Oral", "Tópica"];

type RetentionPreview = Awaited<ReturnType<typeof api.retentionPreview>>;

interface Props {
  onClose: () => void;
  onToast: (m: string) => void;
}

export function Admin({ onClose, onToast }: Props) {
  const [tab, setTab] = useState<"users" | "anesth" | "templates" | "audit" | "retention" | "settings">("users");
  const loadSettings = useStore((s) => s.loadSettings);
  const [firstTest, setFirstTest] = useState("60");
  const [reeval, setReeval] = useState("100");
  const [savingSettings, setSavingSettings] = useState(false);
  async function loadSettingsForm() {
    try {
      const s = await api.getSettings();
      setFirstTest(String(s.laborFirstTestMin));
      setReeval(String(s.laborReevalMin));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Error");
    }
  }
  async function saveSettings() {
    setSavingSettings(true);
    try {
      await api.putSettings({ laborFirstTestMin: parseInt(firstTest, 10), laborReevalMin: parseInt(reeval, 10) });
      await loadSettings();
      onToast("Ajustes guardados");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Error");
    } finally {
      setSavingSettings(false);
    }
  }
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [retention, setRetention] = useState<RetentionPreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Alta de usuario
  const [nu, setNu] = useState({ username: "", displayName: "", role: "clinical", location: "", password: "" });

  // Anestesiólogos (firma personal)
  const [anesth, setAnesth] = useState<ApiAnesthesiologistAdmin[]>([]);
  const [na, setNa] = useState({ fullName: "", colegiado: "", title: "Dr./Dra." });
  const [pinNotice, setPinNotice] = useState<string | null>(null);

  async function loadAnesth() {
    try {
      setAnesth((await api.listAnesthesiologists()).anesthesiologists);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Error");
    }
  }
  const loadAnesthesiologists = useStore((s) => s.loadAnesthesiologists);
  async function createAnesth() {
    try {
      const r = await api.createAnesthesiologist({ fullName: na.fullName.trim(), colegiado: na.colegiado.trim(), title: na.title });
      setPinNotice(`PIN provisional de ${na.fullName.trim()}: ${r.pin}  —  comunícaselo; lo cambiará en su primera firma.`);
      onToast("Anestesiólogo creado");
      setNa({ fullName: "", colegiado: "", title: "Dr./Dra." });
      await loadAnesth();
      await loadAnesthesiologists();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Error");
    }
  }
  async function resetAnesthPin(a: ApiAnesthesiologistAdmin) {
    try {
      const r = await api.resetAnesthesiologistPin(a.id);
      setPinNotice(`Nuevo PIN provisional de ${a.fullName}: ${r.pin}  —  comunícaselo; lo cambiará en su primera firma.`);
      await loadAnesth();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Error");
    }
  }
  async function toggleAnesthActive(a: ApiAnesthesiologistAdmin) {
    try {
      await api.setAnesthesiologistActive(a.id, a.active !== 1);
      await loadAnesth();
      await loadAnesthesiologists();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Error");
    }
  }
  async function editAnesth(a: ApiAnesthesiologistAdmin) {
    const fullName = window.prompt("Nombre completo:", a.fullName) ?? a.fullName;
    const colegiado = window.prompt("Nº de colegiado:", a.colegiado) ?? a.colegiado;
    const title = window.prompt("Tratamiento (Dr. / Dra. / Dr./Dra.):", a.title) ?? a.title;
    try {
      await api.updateAnesthesiologist(a.id, { fullName: fullName.trim(), colegiado: colegiado.trim(), title: title.trim() });
      onToast("Anestesiólogo actualizado");
      await loadAnesth();
      await loadAnesthesiologists();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Error");
    }
  }

  async function loadUsers() {
    try {
      setUsers((await api.listUsers()).users);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Error");
    }
  }
  async function loadAudit() {
    try {
      setAudit((await api.audit(300)).entries);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Error");
    }
  }

  useEffect(() => {
    void loadUsers();
  }, []);
  async function loadRetention() {
    try {
      setRetention(await api.retentionPreview());
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Error");
    }
  }

  useEffect(() => {
    if (tab === "anesth") void loadAnesth();
    if (tab === "audit") void loadAudit();
    if (tab === "retention") void loadRetention();
    if (tab === "settings") void loadSettingsForm();
  }, [tab]);

  async function createUser() {
    try {
      await api.createUser({
        username: nu.username.trim(),
        displayName: nu.displayName.trim() || nu.username.trim(),
        role: nu.role,
        location: nu.location.trim() || undefined,
        password: nu.password,
      });
      onToast("Usuario creado");
      setNu({ username: "", displayName: "", role: "clinical", location: "", password: "" });
      await loadUsers();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Error");
    }
  }

  async function resetPw(u: AdminUserRow) {
    const pw = window.prompt(`Nueva contraseña para ${u.username} (mín. 10, may/min/núm):`);
    if (!pw) return;
    try {
      await api.resetPassword(u.id, pw);
      onToast("Contraseña restablecida");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Error");
    }
  }

  async function toggleActive(u: AdminUserRow) {
    try {
      await api.setUserActive(u.id, u.active !== 1);
      await loadUsers();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Error");
    }
  }

  return (
    <div>
      <div className="card">
        <div style={{ display: "flex", alignItems: "center" }}>
          <h2 style={{ flex: 1 }}>Administración</h2>
          <button className="btn ghost" onClick={onClose}>
            Cerrar
          </button>
        </div>
        <div className="seg" style={{ marginTop: 12 }}>
          <button className={tab === "users" ? "on" : ""} onClick={() => setTab("users")}>
            Usuarios
          </button>
          <button className={tab === "anesth" ? "on" : ""} onClick={() => setTab("anesth")}>
            Anestesiólogos
          </button>
          <button className={tab === "templates" ? "on" : ""} onClick={() => setTab("templates")}>
            Plantillas inducción
          </button>
          <button className={tab === "audit" ? "on" : ""} onClick={() => setTab("audit")}>
            Auditoría
          </button>
          <button className={tab === "retention" ? "on" : ""} onClick={() => setTab("retention")}>
            Autoborrado
          </button>
          <button className={tab === "settings" ? "on" : ""} onClick={() => setTab("settings")}>
            Ajustes
          </button>
        </div>
        {error && <div className="alert danger">{error}</div>}
      </div>

      {tab === "users" && (
        <>
          <div className="card">
            <h2 style={{ fontSize: 16 }}>Nuevo usuario</h2>
            <div className="row">
              <div className="field">
                <label>Usuario</label>
                <input type="text" value={nu.username} onChange={(e) => setNu({ ...nu, username: e.target.value })} />
              </div>
              <div className="field">
                <label>Nombre visible</label>
                <input type="text" value={nu.displayName} onChange={(e) => setNu({ ...nu, displayName: e.target.value })} />
              </div>
            </div>
            <div className="row">
              <div className="field">
                <label>Rol</label>
                <select value={nu.role} onChange={(e) => setNu({ ...nu, role: e.target.value })}>
                  <option value="clinical">Clínico</option>
                  <option value="admin">Administrador</option>
                </select>
              </div>
              <div className="field">
                <label>Ubicación</label>
                <input type="text" value={nu.location} onChange={(e) => setNu({ ...nu, location: e.target.value })} placeholder="Quirófano 11" />
              </div>
            </div>
            <div className="field">
              <label>Contraseña inicial</label>
              <input type="text" value={nu.password} onChange={(e) => setNu({ ...nu, password: e.target.value })} />
            </div>
            <button className="btn primary block" onClick={createUser} disabled={!nu.username || !nu.password}>
              Crear usuario
            </button>
          </div>

          <div className="card">
            <h2 style={{ fontSize: 16 }}>Usuarios ({users.length})</h2>
            <div className="pill-list">
              {users.map((u) => (
                <div className="pill" key={u.id}>
                  <span className="m">
                    <strong>{u.username}</strong> <span className="sm">({u.role}{u.location ? " - " + u.location : ""})</span>
                    <div className="sm">
                      {u.active === 1 ? "Activo" : "Desactivado"}
                      {u.must_change_password === 1 ? " - debe cambiar contraseña" : ""}
                      {u.last_login ? ` - último acceso ${dmy(u.last_login)}` : " - sin accesos"}
                    </div>
                  </span>
                  <button className="btn ghost" onClick={() => resetPw(u)}>
                    Contraseña
                  </button>
                  <button className={`btn ${u.active === 1 ? "danger" : ""}`} onClick={() => toggleActive(u)}>
                    {u.active === 1 ? "Desactivar" : "Activar"}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {tab === "anesth" && (
        <>
          {pinNotice && (
            <div className="card" style={{ borderColor: "var(--accent)" }}>
              <div className="alert">{pinNotice}</div>
              <button className="btn ghost" onClick={() => setPinNotice(null)}>Ocultar</button>
            </div>
          )}
          <div className="card">
            <h2 style={{ fontSize: 16 }}>Nuevo anestesiólogo</h2>
            <p className="sub">Al crearlo se genera un PIN provisional (que debe cambiar en su primera firma). Lista independiente de las cuentas de acceso.</p>
            <div className="row">
              <div className="field">
                <label>Nombre completo</label>
                <input type="text" value={na.fullName} onChange={(e) => setNa({ ...na, fullName: e.target.value })} placeholder="Ana García López" />
              </div>
              <div className="field">
                <label>Nº de colegiado</label>
                <input type="text" value={na.colegiado} onChange={(e) => setNa({ ...na, colegiado: e.target.value })} placeholder="282812345" />
              </div>
            </div>
            <div className="field">
              <label>Tratamiento</label>
              <select value={na.title} onChange={(e) => setNa({ ...na, title: e.target.value })}>
                <option value="Dr./Dra.">Dr./Dra.</option>
                <option value="Dr.">Dr.</option>
                <option value="Dra.">Dra.</option>
              </select>
            </div>
            <button className="btn primary block" onClick={() => void createAnesth()} disabled={!na.fullName.trim() || !na.colegiado.trim()}>
              Crear anestesiólogo
            </button>
          </div>

          <div className="card">
            <h2 style={{ fontSize: 16 }}>Anestesiólogos ({anesth.length})</h2>
            <div className="pill-list">
              {anesth.map((a) => (
                <div className="pill" key={a.id}>
                  <span className="m">
                    <strong>{a.title} {a.fullName}</strong> <span className="sm">· Nº col. {a.colegiado}</span>
                    <div className="sm">
                      {a.active === 1 ? "Activo" : "Desactivado"}
                      {a.mustChangePin === 1 ? " · PIN provisional (sin estrenar)" : " · PIN propio"}
                      {a.locked ? " · bloqueado 15 min" : ""}
                    </div>
                  </span>
                  <button className="btn ghost" onClick={() => void editAnesth(a)}>Editar</button>
                  <button className="btn ghost" onClick={() => void resetAnesthPin(a)}>PIN</button>
                  <button className={`btn ${a.active === 1 ? "danger" : ""}`} onClick={() => void toggleAnesthActive(a)}>
                    {a.active === 1 ? "Desactivar" : "Activar"}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {tab === "templates" && <InductionTemplatesTab onToast={onToast} onError={setError} />}

      {tab === "retention" && (
        <div className="card">
          <h2 style={{ fontSize: 16 }}>Autoborrado (RGPD)</h2>
          {!retention ? (
            <p className="sub">Cargando…</p>
          ) : (
            <>
              <div className={`alert ${retention.dryRun ? "" : "danger"}`}>
                {retention.dryRun ? (
                  <>
                    <strong>Modo simulación activado.</strong> No se borra ningún caso: esta lista solo muestra lo que se borraría.
                  </>
                ) : (
                  <>
                    <strong>Modo real activado.</strong> Los casos de esta lista se borran automáticamente.
                  </>
                )}
                <div className="sub" style={{ marginTop: 4 }}>
                  Se borran únicamente casos firmados y ya enviados por correo, tras {retention.retentionDays} días sin actividad.
                </div>
              </div>
              {!retention.ok && <div className="alert danger">No se pudo calcular la lista (no se borrará nada): {retention.error}</div>}
              <div className="section-title" style={{ margin: "10px 0 6px" }}>
                Casos que se borrarían ({retention.cases.length})
              </div>
              {retention.cases.length === 0 ? (
                <div className="empty">Ningún caso se borraría ahora mismo.</div>
              ) : (
                <div className="pill-list">
                  {retention.cases.map((c) => (
                    <div className="pill" key={c.ia}>
                      <span className="m">
                        <strong>{c.ia}</strong>
                        <div className="sm">
                          Estado: {c.status === "signed" ? "firmado" : c.status} · última actividad: {dmy(c.lastActivity)}
                        </div>
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <button className="btn block" style={{ marginTop: 10 }} onClick={() => void loadRetention()}>
                Actualizar
              </button>
            </>
          )}
        </div>
      )}

      {tab === "settings" && (
        <div className="card">
          <h2 style={{ fontSize: 16 }}>Recordatorios de analgesia de parto</h2>
          <p className="sub">Minutos desde la dosis de carga para el primer test de deambulación y la reevaluación.</p>
          <div className="row">
            <div className="field">
              <label>Primer test (min)</label>
              <input inputMode="numeric" type="text" value={firstTest} onChange={(e) => setFirstTest(e.target.value)} />
            </div>
            <div className="field">
              <label>Reevaluación (min)</label>
              <input inputMode="numeric" type="text" value={reeval} onChange={(e) => setReeval(e.target.value)} />
            </div>
          </div>
          <button className="btn primary block" onClick={() => void saveSettings()} disabled={savingSettings}>
            {savingSettings ? "Guardando…" : "Guardar ajustes"}
          </button>
        </div>
      )}

      {tab === "audit" && (
        <div className="card">
          <h2 style={{ fontSize: 16 }}>Registro de auditoría</h2>
          <p className="sub">Últimos eventos de seguridad y actividad.</p>
          <div className="pill-list">
            {audit.map((a) => (
              <div className="pill" key={a.id}>
                <span className="t">{hhmmss(a.at).slice(0, 8)}</span>
                <span className="m">
                  <strong style={{ color: a.success === 0 ? "var(--danger)" : undefined }}>{a.action}</strong>{" "}
                  <span className="sm">{a.username ?? "-"}</span>
                  <div className="sm">
                    {[a.target_type, a.target_id, a.detail].filter(Boolean).join(" / ")}
                    {a.ip ? ` - ${a.ip}` : ""}
                  </div>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ---- Plantillas de inducción (Admin → Ajustes) ----
interface EditDrugRow {
  drug: string;
  route: string;
  perKg: boolean;
  dose: string;
  unit: string;
}

function emptyRow(): EditDrugRow {
  return { drug: "", route: "IV", perKg: false, dose: "", unit: "mg" };
}

function InductionTemplatesTab({ onToast, onError }: { onToast: (m: string) => void; onError: (m: string | null) => void }) {
  const templates = useStore((s) => s.inductionTemplates);
  const loadTemplates = useStore((s) => s.loadInductionTemplates);
  const [editingId, setEditingId] = useState<string | null>(null); // null => creando nueva
  const [name, setName] = useState("");
  const [rows, setRows] = useState<EditDrugRow[]>([emptyRow()]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  function reset() {
    setEditingId(null);
    setName("");
    setRows([emptyRow()]);
  }

  function pickDrug(i: number, value: string) {
    setRows((rs) => {
      const next = rs.slice();
      const def = drugByName(value);
      next[i] = { ...next[i], drug: value, unit: def?.defaultUnit && def.defaultUnit !== "%" ? def.defaultUnit : next[i].unit, route: def?.defaultRoute ?? next[i].route };
      return next;
    });
  }
  function setRow(i: number, field: keyof EditDrugRow, value: string | boolean) {
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [field]: value } : r)));
  }
  function addRow() {
    setRows((rs) => [...rs, emptyRow()]);
  }
  function removeRow(i: number) {
    setRows((rs) => (rs.length > 1 ? rs.filter((_, j) => j !== i) : rs));
  }

  function editTemplate(t: ApiInductionTemplate) {
    setEditingId(t.id);
    setName(t.name);
    setRows(
      t.drugs.map((d) => ({
        drug: d.drug,
        route: d.route ?? "IV",
        perKg: !!d.perKg,
        dose: String(d.dose),
        unit: d.unit ?? "mg",
      })),
    );
    onError(null);
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function save() {
    const cleanName = name.trim();
    if (!cleanName) {
      onError("Indica un nombre para la plantilla.");
      return;
    }
    const drugs = rows
      .map((r) => ({
        drug: r.drug.trim(),
        route: r.route.trim() || "IV",
        perKg: r.perKg,
        dose: parseFloat(r.dose.replace(",", ".")),
        unit: r.unit.trim() || "mg",
      }))
      .filter((d) => d.drug && isFinite(d.dose) && d.dose > 0);
    if (drugs.length === 0) {
      onError("Añade al menos un fármaco con su dosis (fija o por kg).");
      return;
    }
    setSaving(true);
    onError(null);
    try {
      if (editingId) {
        await api.updateInductionTemplate(editingId, { name: cleanName, drugs });
        onToast("Plantilla actualizada");
      } else {
        await api.addInductionTemplate({ name: cleanName, drugs });
        onToast("Plantilla creada");
      }
      await loadTemplates();
      reset();
    } catch (e) {
      onError(e instanceof ApiError ? e.message : "Error");
    } finally {
      setSaving(false);
    }
  }

  async function remove(t: ApiInductionTemplate) {
    if (typeof window !== "undefined" && !window.confirm(`¿Eliminar la plantilla "${t.name}"?`)) return;
    try {
      await api.deleteInductionTemplate(t.id);
      onToast("Plantilla eliminada");
      if (editingId === t.id) reset();
      await loadTemplates();
    } catch (e) {
      onError(e instanceof ApiError ? e.message : "Error");
    }
  }

  return (
    <>
      <div className="card">
        <h2 style={{ fontSize: 16 }}>{editingId ? "Editar plantilla de inducción" : "Nueva plantilla de inducción"}</h2>
        <p className="sub">
          Define un nombre y los fármacos con su vía y la dosis fija (total) o por kg. Al administrar fármacos, el botón «Plantillas» cargará estos fármacos con la dosis
          calculada al peso del paciente (ajustable antes de registrar). No se asignan dosis por defecto: la que indiques aquí es la que se usa.
        </p>
        <div className="field">
          <label>Nombre</label>
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ej. Inducción general adulto" />
        </div>
        <datalist id="induction-drug-list">
          {DRUGS.filter((d) => !d.gas && !d.fluid).map((d) => (
            <option key={d.name} value={d.name} />
          ))}
        </datalist>
        <div className="section-title" style={{ margin: "8px 0 6px" }}>Fármacos</div>
        {rows.map((r, i) => (
          <div key={i} className="card" style={{ background: "var(--bg)", padding: 10, marginBottom: 8 }}>
            <div className="row">
              <div className="field" style={{ margin: 0, flex: 2 }}>
                <label>Fármaco</label>
                <input list="induction-drug-list" type="text" value={r.drug} onChange={(e) => pickDrug(i, e.target.value)} placeholder="Nombre del fármaco" />
              </div>
              <div className="field" style={{ margin: 0 }}>
                <label>Vía</label>
                <select value={r.route} onChange={(e) => setRow(i, "route", e.target.value)}>
                  {TEMPLATE_ROUTES.map((ro) => (
                    <option key={ro}>{ro}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="row" style={{ marginTop: 6 }}>
              <div className="field" style={{ margin: 0 }}>
                <label>Dosis</label>
                <input inputMode="decimal" type="text" value={r.dose} onChange={(e) => setRow(i, "dose", e.target.value)} placeholder={r.perKg ? "por kg" : "total"} />
              </div>
              <div className="field" style={{ margin: 0 }}>
                <label>Unidad</label>
                <input type="text" value={r.unit} onChange={(e) => setRow(i, "unit", e.target.value)} placeholder="mg" />
              </div>
              <div className="field" style={{ margin: 0, flex: "0 0 auto", display: "flex", alignItems: "flex-end" }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", marginBottom: 8 }}>
                  <input type="checkbox" checked={r.perKg} onChange={(e) => setRow(i, "perKg", e.target.checked)} />
                  por kg
                </label>
              </div>
              <div className="field" style={{ margin: 0, flex: "0 0 auto", display: "flex", alignItems: "flex-end" }}>
                <button className="btn ghost" style={{ marginBottom: 2 }} onClick={() => removeRow(i)} disabled={rows.length === 1} title="Quitar fármaco">
                  ✕
                </button>
              </div>
            </div>
            <div className="sm muted" style={{ marginTop: 4 }}>
              {r.drug && r.dose
                ? r.perKg
                  ? `${r.dose} ${r.unit}/kg · ${r.route}`
                  : `${r.dose} ${r.unit} · ${r.route}`
                : "Indica fármaco y dosis"}
            </div>
          </div>
        ))}
        <button className="btn ghost block" onClick={addRow} style={{ marginBottom: 10 }}>
          + Añadir fármaco
        </button>
        <div className="row">
          <button className="btn primary block" onClick={() => void save()} disabled={saving}>
            {saving ? "Guardando…" : editingId ? "Guardar cambios" : "Crear plantilla"}
          </button>
          {editingId && (
            <button className="btn block" onClick={reset} disabled={saving}>
              Cancelar edición
            </button>
          )}
        </div>
      </div>

      <div className="card">
        <h2 style={{ fontSize: 16 }}>Plantillas ({templates.length})</h2>
        {templates.length === 0 ? (
          <div className="empty">Aún no hay plantillas de inducción.</div>
        ) : (
          <div className="pill-list">
            {templates.map((t) => (
              <div className="pill" key={t.id}>
                <span className="m">
                  <strong>{t.name}</strong>
                  <div className="sm">
                    {t.drugs
                      .map((d) => `${d.drug} ${d.dose} ${d.unit ?? "mg"}${d.perKg ? "/kg" : ""}${d.route && d.route !== "IV" ? ` (${d.route})` : ""}`)
                      .join(" · ")}
                  </div>
                </span>
                <button className="btn ghost" onClick={() => editTemplate(t)}>
                  Editar
                </button>
                <button className="btn danger" onClick={() => void remove(t)}>
                  Eliminar
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
