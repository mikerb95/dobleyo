/**
 * Material Management: piezas comunes de las páginas del panel
 * (Existencias, Movimientos, Traslados y Pérdidas y averías).
 *
 * El vocabulario (motivos, tipos, estados) viene de server/utils/materials.js,
 * el mismo módulo que usa el servidor. Todo dato que se pinta con innerHTML
 * pasa por esc() (AGENTS.md 3.12).
 */
import { esc } from "../../lib/html";
import { parseDbDate } from "../../lib/auditLabels.js";
import {
  MOVEMENT_KIND_LABEL,
  MOVEMENT_KIND_STATUS,
  STOCK_STATE_LABEL,
  MATERIAL_LABEL,
  bulkReasonLabel,
} from "../../../server/utils/materials.js";

export { esc };

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const TZ = "America/Bogota";

export const MSG_OFFLINE = "No hay conexión con el servidor. Revise la red e intente de nuevo.";
export const MSG_SESSION = "Su sesión venció. Recargue la página para entrar de nuevo.";
export const MSG_FORBIDDEN = "Su usuario no tiene permiso para esta acción.";

/**
 * Llamada a la API con la sesión del panel; lanza ApiError con un mensaje en
 * español para mostrar tal cual. Un 401 ya pasó por auth-refresh.js (renueva
 * la sesión y repite una vez), así que aquí significa que la sesión venció.
 */
export async function api<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      ...options,
    });
  } catch {
    throw new ApiError(MSG_OFFLINE, 0);
  }
  if (res.status === 401) throw new ApiError(MSG_SESSION, 401);
  if (res.status === 403) throw new ApiError(MSG_FORBIDDEN, 403);
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.success === false) {
    const msg = json.error || json.errors?.[0]?.msg || "No se pudo completar la solicitud.";
    throw new ApiError(typeof msg === "string" ? msg : "No se pudo completar la solicitud.", res.status);
  }
  return json as T;
}

/** Mensaje de un error para mostrarlo al usuario. */
export const errorText = (err: unknown) => (err instanceof Error && err.message ? err.message : "Error inesperado.");

/**
 * Guarda contra respuestas fuera de orden: cada llamada a la función que
 * devuelve abre un turno, y solo el último turno pinta. Al escribir rápido en
 * un buscador, una respuesta vieja que llega tarde no pisa la nueva.
 */
export function latestOnly() {
  let turn = 0;
  return () => {
    const mine = ++turn;
    return () => mine === turn;
  };
}

/** Marca una tabla como cargando (se atenúa) o lista. */
export function setBusy(el: Element | null, on: boolean) {
  if (!el) return;
  if (on) el.setAttribute("aria-busy", "true");
  else el.removeAttribute("aria-busy");
}

/**
 * Botón "Actualizar": se bloquea con "Actualizando…" mientras carga y deja en
 * stampEl la hora de la última actualización, o el aviso de que falló.
 */
export async function refreshWith(btn: HTMLButtonElement, stampEl: HTMLElement, fn: () => Promise<boolean>) {
  if (btn.disabled) return;
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Actualizando…";
  try {
    const ok = await fn();
    stampEl.textContent = ok
      ? `Actualizado a las ${new Intl.DateTimeFormat("es-CO", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(new Date())}`
      : "No se pudo actualizar todo";
    stampEl.classList.toggle("mm-stamp--error", !ok);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

/** Arma ?a=1&b=2 sin los valores vacíos. */
export function qs(params: Record<string, unknown>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

const kgFmt = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 });
const intFmt = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 });

export const fmtKg = (n: unknown) => `${kgFmt.format(Number(n) || 0)} kg`;
export const fmtUnits = (n: unknown) => {
  const v = Number(n) || 0;
  return `${intFmt.format(v)} ${Math.abs(v) === 1 ? "unidad" : "unidades"}`;
};
export const fmtQty = (n: unknown, unit: string) => (unit === "kg" ? fmtKg(n) : fmtUnits(n));
export const fmtNum = (n: unknown, unit: string) =>
  unit === "kg" ? kgFmt.format(Number(n) || 0) : intFmt.format(Number(n) || 0);

const dateTimeFmt = new Intl.DateTimeFormat("es-CO", {
  timeZone: TZ,
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const dateFmt = new Intl.DateTimeFormat("es-CO", {
  timeZone: TZ,
  day: "2-digit",
  month: "short",
  year: "numeric",
});

/** Fecha UTC de la base mostrada en hora de Colombia. */
export function fmtDateTime(db: string | null | undefined): string {
  const d = parseDbDate(db);
  return Number.isNaN(d.getTime()) ? "-" : dateTimeFmt.format(d);
}
export function fmtDate(db: string | null | undefined): string {
  const d = parseDbDate(db);
  return Number.isNaN(d.getTime()) ? "-" : dateFmt.format(d);
}

/** Hoy en Colombia como YYYY-MM-DD (para los filtros de fecha). */
export function todayBogota(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
}

export const stateLabel = (s: string) => (STOCK_STATE_LABEL as Record<string, string>)[s] ?? s;
export const materialLabel = (m: string) => (MATERIAL_LABEL as Record<string, string>)[m] ?? m;

/** Punto + texto del tipo de movimiento (`.status` del panel). */
export function kindBadge(kind: string): string {
  const label = (MOVEMENT_KIND_LABEL as Record<string, string>)[kind] ?? kind ?? "-";
  const cls = (MOVEMENT_KIND_STATUS as Record<string, string>)[kind] ?? "info";
  return `<span class="status status--${cls}">${esc(label)}</span>`;
}

export interface MovementRow {
  uid: string;
  material: "bulk" | "product" | "supply";
  at: string;
  kind: string;
  item: string;
  detail: string | null;
  qty: number;
  unit: "kg" | "u";
  from_code: string | null;
  to_code: string | null;
  reason_code: string | null;
  reason: string | null;
  notes: string | null;
  user_name: string | null;
}

/** Motivo legible de un movimiento de cualquiera de los tres libros. */
export function movementReason(m: MovementRow): string {
  if (m.material === "bulk") return bulkReasonLabel(m.reason_code) ?? "-";
  return m.reason || "-";
}

/**
 * Motivo y nota en una celda (HTML escapado). La nota se omite cuando solo
 * repite el motivo, como en el inventario inicial.
 */
export function movementReasonCell(m: MovementRow): string {
  const reason = movementReason(m);
  const note = (m.notes ?? "").trim();
  const same = note.toLocaleLowerCase("es-CO") === reason.toLocaleLowerCase("es-CO");
  return `${esc(reason)}${note && !same ? `<span class="mm-sub">${esc(note)}</span>` : ""}`;
}

/** Lo que identifica el material movido: lote y estado, o producto y presentación. */
export function movementItem(m: MovementRow): string {
  const main = m.material === "bulk" ? `<span class="mono">${esc(m.item)}</span>` : esc(m.item);
  const detail = m.material === "bulk" ? stateLabel(m.detail ?? "") : m.detail;
  return `${main}${detail ? `<span class="mm-sub">${esc(detail)}</span>` : ""}`;
}

/** Origen y destino de un movimiento de bodega ("GREEN-A-01 → GREEN-B-01"). */
export function movementPlaces(m: MovementRow): string {
  if (m.material !== "bulk") return "-";
  const from = m.from_code ? `<span class="mono">${esc(m.from_code)}</span>` : "";
  const to = m.to_code ? `<span class="mono">${esc(m.to_code)}</span>` : "";
  if (from && to) return `${from} <span aria-hidden="true">→</span><span class="sr-only"> a </span> ${to}`;
  return from || to || "-";
}

/** Cantidad con signo: + entra, − sale; los traslados van sin signo. */
export function movementQty(m: MovementRow): string {
  const n = Number(m.qty) || 0;
  const sign = m.kind === "traslado" ? "" : n > 0 ? "+" : n < 0 ? "−" : "";
  return `${sign}${fmtNum(Math.abs(n), m.unit)} ${m.unit === "kg" ? "kg" : "u"}`;
}
