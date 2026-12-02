// Tema de la interfaz: oscuro (por defecto) o claro. Se recuerda por dispositivo en
// localStorage; si no se puede leer/escribir, se cae a oscuro SIN provocar errores.
// El PDF/hoja impresa NO depende del tema (se genera siempre en blanco).
export type Theme = "light" | "dark";

const KEY = "aneshealth-theme";

/** Lee el tema guardado; cualquier fallo o valor desconocido -> oscuro. */
export function getStoredTheme(): Theme {
  try {
    return localStorage.getItem(KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

/** Aplica el tema al documento (atributo data-theme en <html>). El oscuro es el valor
 *  por defecto de :root, así que para oscuro se retira el atributo. */
export function applyTheme(t: Theme): void {
  try {
    const el = document.documentElement;
    if (t === "light") el.setAttribute("data-theme", "light");
    else el.removeAttribute("data-theme");
  } catch {
    /* sin DOM (p. ej. tests): se ignora */
  }
}

/** Persiste el tema; si el almacenamiento no está disponible, no pasa nada. */
export function storeTheme(t: Theme): void {
  try {
    localStorage.setItem(KEY, t);
  } catch {
    /* almacenamiento no disponible */
  }
}
