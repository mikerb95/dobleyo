// Selectores propios de las apps de celular, en lugar de los nativos del
// navegador: <Selector> reemplaza a <select> (hoja con buscador cuando la
// lista es larga) y <Calendario> a <input type="date">. Teclado: flechas,
// Inicio, Fin, Enter y Esc.

import React, { useEffect, useMemo, useRef, useState } from "react";
import Icon from "../registro/Icon.jsx";
import { Modal } from "./Avisos.jsx";
import s from "./pwa.module.css";

const normal = (t) => String(t ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/**
 * Campo de selección. El botón lleva el nombre del campo y el valor elegido
 * (aria-labelledby), así el lector de pantalla dice "Departamento, Huila".
 */
export function Selector({ id, etiquetaId, etiqueta, value, opciones, vacio = "Sin dato", onChange, describedBy, invalido, dudoso }) {
  const [abierto, setAbierto] = useState(false);
  const [filtro, setFiltro] = useState("");
  const lista = useRef(null);
  const buscador = useRef(null);
  const actual = opciones.find((o) => o.value === value) ?? null;
  const conBusqueda = opciones.length > 8;
  const visibles = useMemo(
    () => (filtro ? opciones.filter((o) => normal(o.label).includes(normal(filtro))) : opciones),
    [filtro, opciones]
  );

  useEffect(() => {
    if (!abierto) {
      setFiltro("");
      return undefined;
    }
    // Foco en la opción elegida (en el celular no se abre el teclado).
    const rAF = requestAnimationFrame(() => {
      const sel = lista.current?.querySelector('[aria-selected="true"]') ?? lista.current?.querySelector('[role="option"]');
      sel?.focus({ preventScroll: true });
      sel?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(rAF);
  }, [abierto]);

  function elegir(v) {
    onChange(v);
    setAbierto(false);
  }

  function teclas(e) {
    const botones = [...(lista.current?.querySelectorAll('[role="option"]') ?? [])];
    const i = botones.indexOf(document.activeElement);
    const ir = (n) => {
      e.preventDefault();
      botones[Math.max(0, Math.min(botones.length - 1, n))]?.focus();
    };
    if (e.key === "ArrowDown") ir(i + 1);
    else if (e.key === "ArrowUp") {
      if (i <= 0 && conBusqueda) {
        e.preventDefault();
        buscador.current?.focus();
      } else ir(i - 1);
    } else if (e.key === "Home") ir(0);
    else if (e.key === "End") ir(botones.length - 1);
  }

  const valorId = `${id}-valor`;

  return (
    <>
      <button
        id={id}
        type="button"
        className={s.selectBtn}
        data-vacio={!actual || undefined}
        data-invalido={invalido || undefined}
        data-dudoso={dudoso || undefined}
        aria-haspopup="listbox"
        aria-expanded={abierto}
        aria-labelledby={etiquetaId ? `${etiquetaId} ${valorId}` : undefined}
        aria-describedby={describedBy}
        aria-invalid={invalido || undefined}
        onClick={() => setAbierto(true)}
      >
        <span id={valorId} className={s.selectValue}>{actual ? actual.label : vacio}</span>
        <Icon name="chevronDown" size={20} className={s.selectChevron} />
      </button>

      <Modal abierto={abierto} onCerrar={() => setAbierto(false)} titulo={etiqueta} variante="hoja" className={s.sheetList}>
        {conBusqueda && (
          <div className={s.search}>
            <Icon name="search" size={18} />
            <input
              ref={buscador}
              type="text"
              enterKeyHint="search"
              autoComplete="off"
              placeholder="Buscar"
              aria-label={`Buscar en ${etiqueta}`}
              value={filtro}
              onChange={(e) => setFiltro(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  lista.current?.querySelector('[role="option"]')?.focus();
                } else if (e.key === "Enter" && visibles.length === 1) {
                  e.preventDefault();
                  elegir(visibles[0].value);
                }
              }}
            />
            {filtro && (
              <button type="button" className={s.searchClear} onClick={() => { setFiltro(""); buscador.current?.focus(); }} aria-label="Borrar la búsqueda">
                <Icon name="close" size={16} />
              </button>
            )}
          </div>
        )}
        <div ref={lista} role="listbox" aria-label={etiqueta} className={s.optionList} onKeyDown={teclas}>
          {!filtro && (
            <OpcionLista label={vacio} elegida={!actual} apagada onClick={() => elegir("")} />
          )}
          {visibles.map((o) => (
            <OpcionLista key={o.value} label={o.label} elegida={o.value === value} onClick={() => elegir(o.value)} />
          ))}
          {visibles.length === 0 && <p className={s.optionEmpty}>Nada coincide con “{filtro}”.</p>}
        </div>
      </Modal>
    </>
  );
}

function OpcionLista({ label, elegida, apagada, onClick }) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={elegida}
      className={s.optionItem}
      data-apagada={apagada || undefined}
      tabIndex={elegida ? 0 : -1}
      data-autofocus={elegida ? "" : undefined}
      onClick={onClick}
    >
      <span>{label}</span>
      <span className={s.optionMark} aria-hidden="true">{elegida && <Icon name="check" size={18} />}</span>
    </button>
  );
}

// ── Calendario ─────────────────────────────────────────────────────────────

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const DIAS = ["L", "M", "M", "J", "V", "S", "D"];
const DIAS_LARGOS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];

const pad = (n) => String(n).padStart(2, "0");
const aISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function deISO(iso) {
  const [y, m, d] = String(iso).split("-").map(Number);
  return y && m && d ? new Date(y, m - 1, d) : null;
}
const sumarDias = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** "3 de diciembre de 2026" */
export function fechaLarga(iso) {
  const d = deISO(iso);
  return d ? `${d.getDate()} de ${MESES[d.getMonth()]} de ${d.getFullYear()}` : "";
}

/**
 * Calendario en una hoja. `max` (ISO) apaga los días posteriores: en el
 * registro no se anotan fechas futuras.
 */
export function Calendario({ abierto, onCerrar, value, max, onElegir, titulo = "Elegir la fecha" }) {
  const tope = max ? deISO(max) : null;
  const inicial = deISO(value) ?? tope ?? new Date();
  const [foco, setFoco] = useState(inicial);
  const grilla = useRef(null);

  useEffect(() => {
    if (abierto) setFoco(deISO(value) ?? tope ?? new Date());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abierto]);

  // El foco del teclado sigue al día enfocado.
  useEffect(() => {
    if (!abierto) return undefined;
    const rAF = requestAnimationFrame(() => grilla.current?.querySelector('[tabindex="0"]')?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(rAF);
  }, [abierto, foco]);

  const año = foco.getFullYear();
  const mes = foco.getMonth();
  const primero = new Date(año, mes, 1);
  const desfase = (primero.getDay() + 6) % 7; // semana desde el lunes
  const diasMes = new Date(año, mes + 1, 0).getDate();
  const celdas = [...Array(desfase).fill(null), ...Array.from({ length: diasMes }, (_, i) => new Date(año, mes, i + 1))];
  while (celdas.length % 7) celdas.push(null);

  const hoyISO = aISO(new Date());
  const pasado = (d) => tope && d > tope;
  const puedeSiguiente = !tope || new Date(año, mes + 1, 1) <= tope;

  function mover(e, n) {
    e.preventDefault();
    const d = sumarDias(foco, n);
    if (!pasado(d)) setFoco(d);
  }
  function teclas(e) {
    if (e.key === "ArrowRight") mover(e, 1);
    else if (e.key === "ArrowLeft") mover(e, -1);
    else if (e.key === "ArrowDown") mover(e, 7);
    else if (e.key === "ArrowUp") mover(e, -7);
  }
  function cambiarMes(n) {
    const d = new Date(año, mes + n, Math.min(foco.getDate(), new Date(año, mes + n + 1, 0).getDate()));
    setFoco(pasado(d) ? tope : d);
  }

  return (
    <Modal abierto={abierto} onCerrar={onCerrar} titulo={titulo} variante="hoja" className={s.sheetCal}>
      <div className={s.calHead}>
        <button type="button" className={s.calNav} onClick={() => cambiarMes(-1)} aria-label="Mes anterior">
          <Icon name="back" size={20} />
        </button>
        <p className={s.calMonth} aria-live="polite">
          {MESES[mes]} <span>{año}</span>
        </p>
        <button type="button" className={s.calNav} onClick={() => cambiarMes(1)} disabled={!puedeSiguiente} aria-label="Mes siguiente">
          <Icon name="chevron" size={20} />
        </button>
      </div>
      <div className={s.calWeek} aria-hidden="true">
        {DIAS.map((d, i) => <span key={i}>{d}</span>)}
      </div>
      <div ref={grilla} className={s.calGrid} role="grid" aria-label={`${MESES[mes]} de ${año}`} onKeyDown={teclas}>
        {celdas.map((d, i) => {
          if (!d) return <span key={`v${i}`} className={s.calEmpty} />;
          const iso = aISO(d);
          const elegido = iso === value;
          const enfocado = aISO(foco) === iso;
          return (
            <button
              key={iso}
              type="button"
              className={s.calDay}
              data-elegido={elegido || undefined}
              data-hoy={iso === hoyISO || undefined}
              disabled={pasado(d)}
              tabIndex={enfocado ? 0 : -1}
              data-autofocus={enfocado ? "" : undefined}
              aria-pressed={elegido}
              aria-current={iso === hoyISO ? "date" : undefined}
              aria-label={`${DIAS_LARGOS[(d.getDay() + 6) % 7]} ${fechaLarga(iso)}`}
              onFocus={() => !enfocado && setFoco(d)}
              onClick={() => onElegir(iso)}
            >
              {d.getDate()}
            </button>
          );
        })}
      </div>
    </Modal>
  );
}
