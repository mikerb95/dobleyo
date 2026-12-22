/**
 * Escape de datos para HTML armado con template strings (innerHTML).
 *
 * Regla 3.12 de AGENTS.md: todo dato que venga de la base o de una fuente
 * externa pasa por `esc()` antes de llegar a innerHTML. Para un `href` o `src`
 * con un valor externo se usa `safeUrl()`, que solo deja pasar http(s), y el
 * resultado también va por `esc()`.
 *
 * Módulo puro: lo importan los scripts de las páginas del panel.
 */

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Texto seguro para insertar como contenido o valor de atributo entre comillas. */
export function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

/** URL http(s) válida o "#": bloquea javascript:, data: y valores inválidos. */
export function safeUrl(value: unknown, base = "https://dobleyo.cafe"): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "#";
  try {
    const url = new URL(raw, base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : "#";
  } catch {
    return "#";
  }
}
