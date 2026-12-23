// Piezas compartidas por las pantallas de la app de ingreso (fichas y
// facturas): llamadas a la API, barra superior, filas de opciones, medidor
// de fotos y detalles de la pantalla de "listo".

import React, { useEffect, useState } from "react";
import { fetchWithSession } from "../../lib/api.js";
import Icon from "../registro/Icon.jsx";
import k from "../pwa/pwa.module.css";
import s from "./ingreso.module.css";

export const MAX_BYTES = 4 * 1024 * 1024;

export const pad2 = (n) => String(n).padStart(2, "0");
// El scrollIntoView con "smooth" no respeta la preferencia de movimiento
// reducido (la opción del script le gana al CSS): se decide aquí.
export const desplazamiento = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";

export class ErrorApi extends Error {
  constructor(message, { sesion = false } = {}) {
    super(message);
    this.sesion = sesion;
  }
}

export async function llamar(path, init = {}) {
  let res;
  try {
    res = await fetchWithSession(`/api/ingreso${path}`, { ...init, headers: { Accept: "application/json", ...init.headers } });
  } catch {
    throw new ErrorApi("No hay conexión con el servidor. Revise su internet e intente de nuevo.");
  }
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  if (res.status === 401) throw new ErrorApi("Su sesión se cerró. Vuelva a ingresar; lo que lleva escrito se conserva en esta ventana.", { sesion: true });
  if (!res.ok || json?.success !== true) throw new ErrorApi(json?.error || `El servidor respondió con un error (${res.status}).`);
  return json.data;
}

export const enviarJson = (path, body) =>
  llamar(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const unidades = (n) => `${n} ${Number(n) === 1 ? "unidad" : "unidades"}`;
export const conPuntos = (digitos) => (digitos === "" || digitos == null ? "" : Number(String(digitos).replace(/[^\d]/g, "")).toLocaleString("es-CO"));

export function Barra({ titulo, subtitulo, onAtras, extra }) {
  return (
    <header className={k.top}>
      <div className={k.topRow}>
        {onAtras ? (
          <button type="button" className={k.iconBtn} onClick={onAtras} aria-label="Atrás">
            <Icon name="back" />
          </button>
        ) : (
          <span className={k.iconSpacer} />
        )}
        <div className={k.topTitle} data-titulo tabIndex={-1}>
          <span>{titulo}</span>
          {subtitulo && <small>{subtitulo}</small>}
        </div>
        <a className={k.iconBtn} href="/admin/inventario" aria-label="Ir al inventario del panel">
          <Icon name="grid" size={22} />
        </a>
      </div>
      {extra}
    </header>
  );
}

export function Opcion({ icon, label, hint, onClick, disabled }) {
  return (
    <button type="button" className={s.row} onClick={onClick} disabled={disabled}>
      <span className={s.rowIcon}><Icon name={icon} /></span>
      <span className={s.rowText}>
        <span className={s.rowLabel}>{label}</span>
        {hint && <span className={s.rowHint}>{hint}</span>}
      </span>
      <Icon name="chevron" size={20} className={s.rowChevron} />
    </button>
  );
}

/** Fotos con IA de hoy: una marca por foto, las usadas apagadas. */
export function MedidorFotos({ fotos }) {
  if (!fotos || fotos.limite > 60) return null;
  return (
    <div className={s.meter} aria-hidden="true">
      {Array.from({ length: fotos.limite }, (_, i) => (
        <span key={i} data-usada={i >= fotos.restantes || undefined} />
      ))}
    </div>
  );
}

export function Cronometro() {
  const [seg, setSeg] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setSeg((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, []);
  return <span className={s.elapsed}>{seg} s</span>;
}

/** Marca de verificación que se dibuja al entrar. */
export function CheckDibujado() {
  return (
    <svg className={s.check} viewBox="0 0 52 52" aria-hidden="true" focusable="false">
      <circle cx="26" cy="26" r="23" />
      <path d="M15 27l7.5 7.5L38 18.5" />
    </svg>
  );
}
