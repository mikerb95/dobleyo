// Avisos y modales propios de las apps de celular del panel (Ingreso y
// Registro). Nada de alert(), confirm() ni globos del navegador: toda
// respuesta de la pantalla pasa por aquí.
//
//   <Avisos> envuelve la app y da useAvisos(): avisar({ tono, titulo, texto,
//   accion: { label, onClick }, duracion }) y cerrar(id).
//   tono: ok | error | aviso | info | red. duracion 0: no se cierra solo.
//
//   <Modal> es un <dialog> modal con estilos propios: hoja que sube desde
//   abajo en el celular (variante "hoja") o tarjeta centrada en pantallas
//   anchas. Esc y el toque fuera llaman a onCerrar (si no hay onCerrar, no se
//   puede cerrar: por ejemplo, mientras guarda).
//   <Confirmar> es un Modal con la acción principal y la de volver.

import React, { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import Icon from "../registro/Icon.jsx";
import s from "./pwa.module.css";

const ICONO = { ok: "okCircle", error: "xCircle", aviso: "alert", info: "info", red: "wifiOff" };

const Contexto = createContext(null);

export function useAvisos() {
  const ctx = useContext(Contexto);
  if (!ctx) throw new Error("useAvisos() necesita <Avisos> más arriba.");
  return ctx;
}

export function Avisos({ children }) {
  const [lista, setLista] = useState([]);

  const cerrar = useCallback((id) => {
    setLista((l) => l.map((t) => (t.id === id ? { ...t, saliendo: true } : t)));
    window.setTimeout(() => setLista((l) => l.filter((t) => t.id !== id || !t.saliendo)), 260);
  }, []);

  const avisar = useCallback((aviso) => {
    const id = aviso.id ?? `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const duracion = aviso.duracion ?? (aviso.tono === "error" ? 9000 : aviso.accion ? 7000 : 4800);
    setLista((l) =>
      [...l.filter((t) => t.id !== id), { tono: "info", ...aviso, id, duracion, saliendo: false, n: Date.now() }].slice(-3)
    );
    return id;
  }, []);

  // En bodega o en la finca la señal va y viene: se avisa en la interfaz.
  useEffect(() => {
    const sinRed = () =>
      avisar({ id: "red", tono: "red", titulo: "Sin conexión", texto: "Lo que lleva se conserva en este celular. Guarde cuando vuelva la señal.", duracion: 0 });
    const conRed = () => avisar({ id: "red", tono: "ok", titulo: "Conexión recuperada", duracion: 3200 });
    window.addEventListener("offline", sinRed);
    window.addEventListener("online", conRed);
    return () => {
      window.removeEventListener("offline", sinRed);
      window.removeEventListener("online", conRed);
    };
  }, [avisar]);

  const valor = useMemo(() => ({ avisar, cerrar }), [avisar, cerrar]);

  return (
    <Contexto.Provider value={valor}>
      {children}
      <div className={s.toasts}>
        {lista.map((t) => (
          <Toast key={`${t.id}:${t.n}`} {...t} onCerrar={() => cerrar(t.id)} />
        ))}
      </div>
    </Contexto.Provider>
  );
}

function Toast({ tono, titulo, texto, accion, duracion, saliendo, onCerrar }) {
  const [pausa, setPausa] = useState(false);
  const urgente = tono === "error" || tono === "red";

  // El cierre va con un temporizador, no con el fin de la animación de la
  // barra: con movimiento reducido, styles.css acorta toda animación a 0,01 ms
  // con !important y el aviso se cerraría apenas sale. Pausado (dedo o foco
  // encima) guarda lo que le queda.
  const cerrarRef = useRef(onCerrar);
  cerrarRef.current = onCerrar;
  const restante = useRef(duracion);
  useEffect(() => {
    if (!(duracion > 0) || saliendo || pausa) return undefined;
    const inicio = Date.now();
    const t = window.setTimeout(() => cerrarRef.current(), restante.current);
    return () => {
      window.clearTimeout(t);
      restante.current = Math.max(0, restante.current - (Date.now() - inicio));
    };
  }, [duracion, saliendo, pausa]);
  return (
    <div
      className={s.toast}
      data-tono={tono}
      data-saliendo={saliendo || undefined}
      role={urgente ? "alert" : "status"}
      aria-atomic="true"
      onPointerEnter={() => setPausa(true)}
      onPointerLeave={() => setPausa(false)}
      onFocus={() => setPausa(true)}
      onBlur={() => setPausa(false)}
    >
      <span className={s.toastIcon}><Icon name={ICONO[tono] ?? "info"} size={20} /></span>
      <div className={s.toastBody}>
        <p className={s.toastTitle}>{titulo}</p>
        {texto && <p className={s.toastText}>{texto}</p>}
      </div>
      {accion && (
        <button
          type="button"
          className={s.toastAction}
          onClick={() => {
            accion.onClick();
            onCerrar();
          }}
        >
          {accion.icono && <Icon name={accion.icono} size={16} />}
          {accion.label}
        </button>
      )}
      <button type="button" className={s.toastClose} onClick={onCerrar} aria-label="Cerrar aviso">
        <Icon name="close" size={16} />
      </button>
      {duracion > 0 && !saliendo && (
        <span
          className={s.toastTimer}
          style={{ animationDuration: `${duracion}ms`, animationPlayState: pausa ? "paused" : "running" }}
          aria-hidden="true"
        />
      )}
    </div>
  );
}

// ── Modal ──────────────────────────────────────────────────────────────────

let modalesAbiertos = 0;
const FOCO = 'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({
  abierto,
  onCerrar,
  titulo,
  descripcion,
  icono,
  tono = "info",
  variante = "dialogo",
  children,
  pie,
  className,
}) {
  const ref = useRef(null);
  const id = useId();
  const [montado, setMontado] = useState(abierto);
  const [saliendo, setSaliendo] = useState(false);

  // Salida animada: se cierra el <dialog> cuando termina la animación.
  useEffect(() => {
    if (abierto) {
      setMontado(true);
      setSaliendo(false);
      return undefined;
    }
    if (!montado) return undefined;
    setSaliendo(true);
    const t = window.setTimeout(() => {
      setMontado(false);
      setSaliendo(false);
    }, 240);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abierto]);

  useEffect(() => {
    const d = ref.current;
    if (!montado || !d) return undefined;
    if (!d.open) d.showModal();
    modalesAbiertos += 1;
    document.documentElement.dataset.modal = "";
    const rAF = requestAnimationFrame(() => {
      const foco =
        d.querySelector("[data-autofocus]") ?? d.querySelector(`.${s.modalBody}`)?.querySelector(FOCO) ?? d.querySelector(FOCO);
      foco?.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(rAF);
      if (d.open) d.close();
      modalesAbiertos = Math.max(0, modalesAbiertos - 1);
      if (!modalesAbiertos) delete document.documentElement.dataset.modal;
    };
  }, [montado]);

  if (!montado) return null;

  return (
    <dialog
      ref={ref}
      className={s.modal}
      data-variante={variante}
      data-saliendo={saliendo || undefined}
      aria-labelledby={`${id}t`}
      aria-describedby={descripcion ? `${id}d` : undefined}
      onCancel={(e) => {
        e.preventDefault();
        onCerrar?.();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onCerrar?.();
      }}
    >
      <div className={`${s.modalPanel} ${className ?? ""} tex-host`}>
        <span className={`tex ${s.modalGrain}`} aria-hidden="true" />
        {variante === "hoja" && <span className={s.grabber} aria-hidden="true" />}
        <header className={s.modalHead} data-con-icono={icono ? "" : undefined}>
          {icono && (
            <span className={s.modalIcon} data-tono={tono}>
              <Icon name={icono} size={24} />
            </span>
          )}
          <div className={s.modalHeadText}>
            <h2 id={`${id}t`} className={s.modalTitle}>{titulo}</h2>
            {descripcion && <p id={`${id}d`} className={s.modalDesc}>{descripcion}</p>}
          </div>
          {onCerrar && (
            <button type="button" className={s.modalClose} onClick={onCerrar} aria-label="Cerrar">
              <Icon name="close" size={20} />
            </button>
          )}
        </header>
        {children && <div className={s.modalBody}>{children}</div>}
        {pie && <footer className={s.modalFoot}>{pie}</footer>}
      </div>
    </dialog>
  );
}

/** Spinner para dentro de un botón ocupado. */
export function Girando() {
  return <span className={s.btnSpin} aria-hidden="true" />;
}

export function Confirmar({
  abierto,
  onCerrar,
  titulo,
  descripcion,
  icono = "alert",
  tono = "aviso",
  children,
  confirmar,
  volver = "Volver",
  ocupado = false,
  peligro = false,
  error,
}) {
  return (
    <Modal
      abierto={abierto}
      onCerrar={ocupado ? undefined : onCerrar}
      titulo={titulo}
      descripcion={descripcion}
      icono={icono}
      tono={peligro ? "error" : tono}
      pie={
        <>
          <button
            type="button"
            className={peligro ? s.btnDanger : s.btnPrimary}
            onClick={confirmar.onClick}
            disabled={ocupado}
            aria-busy={ocupado || undefined}
            data-autofocus={peligro ? undefined : ""}
          >
            {ocupado ? (
              <>
                <Girando /> {confirmar.ocupado ?? "Un momento…"}
              </>
            ) : (
              <>
                {confirmar.icono && <Icon name={confirmar.icono} size={20} />}
                {confirmar.label}
              </>
            )}
          </button>
          <button type="button" className={s.btnGhost} onClick={onCerrar} disabled={ocupado} data-autofocus={peligro ? "" : undefined}>
            {volver}
          </button>
        </>
      }
    >
      {error && (
        <p className={s.modalError} role="alert">
          <Icon name="xCircle" size={18} />
          <span>{error}</span>
        </p>
      )}
      {children}
    </Modal>
  );
}

export { s as estilosPwa };
