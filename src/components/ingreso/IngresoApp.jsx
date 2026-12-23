// App de ingreso de productos (/admin/ingreso), instalable en el celular.
//
// Recorrido: qué entra (café o accesorio) → cómo llenar la ficha (foto,
// archivo, texto o dictado, a mano) → la IA lee y llena → la persona revisa y
// corrige → si ya existe algo parecido, se ofrece sumar unidades en vez de
// crear un duplicado → se confirma y se guarda.
//
// La IA hace UNA llamada por ficha (ver server/services/ingreso/lector.js).
// Nada se guarda sin que la persona lo revise y lo confirme.
//
// La factura de un proveedor (varios productos de una vez) tiene sus
// pantallas en Factura.jsx. Desde una de sus líneas se puede crear un
// producto nuevo con esta misma ficha: queda con 0 unidades y la factura le
// suma las suyas al registrarse.
//
// Toda respuesta de la pantalla es de la interfaz (avisos y modales de
// src/components/pwa/), nunca del navegador: ni alert(), ni confirm(), ni
// los globos de validación, ni los <select> o <datalist> nativos.

import React, { useCallback, useEffect, useRef, useState } from "react";
import { fetchWithSession, refreshSession } from "../../lib/api.js";
import { frasePendiente } from "../../../server/services/ingreso/normalizar.js";
import Icon from "../registro/Icon.jsx";
import { Avisos, Confirmar, Girando, Modal, useAvisos } from "../pwa/Avisos.jsx";
import { Selector } from "../pwa/Selectores.jsx";
import { GranoCargando, IlustracionBolsa, IlustracionFactura, IlustracionFicha, IlustracionGotero, Sello } from "../pwa/Ilustraciones.jsx";
import { costoUnitario } from "../../../server/services/ingreso/normalizarFactura.js";
import { reducirFoto } from "./imagen.js";
import { SECCIONES, aEnvio, aFormulario, formatoPesos, formularioVacio, margen } from "./campos.js";
import {
  Barra, CheckDibujado, Cronometro, ErrorApi, MAX_BYTES, MedidorFotos, Opcion,
  conPuntos, desplazamiento, enviarJson, llamar, pad2, unidades,
} from "./comun.jsx";
import { PANTALLAS_FACTURA, PantallaFactura, leerFacturaGuardada, useFactura } from "./Factura.jsx";
import k from "../pwa/pwa.module.css";
import s from "./ingreso.module.css";
import fx from "./factura.module.css";

const BORRADOR = "dy-ingreso:borrador";
// "Redactar con IA" reescribe los textos; los nombres solo los llena si están vacíos.
const TEXTOS_IA = ["description", "description_en", "meta_description"];
const NOMBRES_IA = ["name", "name_en"];
const TIPO = {
  cafe: { label: "Café", minus: "café", nuevo: "Nuevo café" },
  accesorio: { label: "Accesorio", minus: "accesorio", nuevo: "Nuevo accesorio" },
};
// Lo que la IA busca en la ficha (se muestra mientras lee).
const BUSCA = {
  cafe: ["Origen", "Finca", "Altitud", "Variedad", "Proceso", "Tueste", "Notas", "Peso"],
  accesorio: ["Tipo", "Marca", "Modelo", "Material", "Capacidad", "Medidas", "Peso"],
};
const OBLIGATORIOS = {
  name: { mensaje: "Escriba el nombre del producto.", corto: "el nombre" },
  price: { mensaje: "Escriba el precio de venta.", corto: "el precio de venta" },
};
function useSesion() {
  const [estado, setEstado] = useState("cargando");
  useEffect(() => {
    let vivo = true;
    fetchWithSession("/api/auth/me")
      .then((r) => {
        if (r.status === 401 || r.status === 403) throw new Error("auth");
        return r.ok ? r.json() : Promise.reject(new Error("red"));
      })
      .then((u) => {
        if (!vivo) return;
        if (u.role !== "admin") {
          window.location.href = "/";
          return;
        }
        setEstado({ nombre: u.first_name || u.name || "" });
      })
      .catch((err) => {
        if (!vivo) return;
        if (err.message === "auth") window.location.href = `/admin/login?redirect=${encodeURIComponent("/admin/ingreso")}`;
        else setEstado("error");
      });
    const alVolver = () => document.visibilityState === "visible" && refreshSession();
    document.addEventListener("visibilitychange", alVolver);
    return () => {
      vivo = false;
      document.removeEventListener("visibilitychange", alVolver);
    };
  }, []);
  return estado;
}

// Estado de la IA y de las fotos de hoy. `recargar` lo vuelve a pedir (al
// volver a elegir método, para que el número de fotos esté al día); si falla,
// se conserva lo último que se supo.
function useEstadoIa() {
  const [ia, setIa] = useState(null);
  const recargar = useCallback(() => {
    llamar("/estado").then(setIa).catch(() => setIa((antes) => antes ?? { ia: "sin_configurar" }));
  }, []);
  useEffect(recargar, [recargar]);
  return [ia, recargar];
}

/** Texto de las fotos con IA que quedan hoy (toda la empresa). */
function textoFotos(fotos) {
  if (fotos.restantes <= 0) {
    return `Ya se usaron las ${fotos.limite} fotos con IA de hoy. Puede escribir o dictar los datos, subir un PDF o llenar a mano.`;
  }
  return `Fotos con IA hoy: ${fotos.restantes === 1 ? "queda" : "quedan"} ${fotos.restantes} de ${fotos.limite}.`;
}

function leerBorrador() {
  try {
    const b = JSON.parse(sessionStorage.getItem(BORRADOR) ?? "null");
    return b?.pantalla === "revision" && b.tipo && b.form ? b : null;
  } catch {
    return null;
  }
}

const vacio = (v) => v == null || String(v).trim() === "";

/** Cuántos campos de la ficha llenó la IA (para el resumen de la revisión). */
function contarLlenos(tipo, valores) {
  const defs = (SECCIONES[tipo] ?? []).flatMap((sec) => sec.campos);
  return { llenos: defs.filter((d) => !vacio(valores[d.id])).length, total: defs.length };
}

/** Mismas reglas de siempre: nombre y precio. Devuelve { campo: mensaje }. */
function validar(form) {
  const e = {};
  if (vacio(form.name)) e.name = OBLIGATORIOS.name.mensaje;
  if (form.price === "" || form.price == null) e.price = OBLIGATORIOS.price.mensaje;
  return e;
}

// ── Piezas ───────────────────────────────────────────────────────────────

/** Franja con el estado de la IA y las fotos de hoy. */
function EstadoIa({ ia, fotos }) {
  if (!ia) {
    return (
      <p className={s.status} data-estado="cargando">
        <span className={s.statusDot} aria-hidden="true" /> Consultando la IA…
      </p>
    );
  }
  const lista = ia.ia === "disponible";
  return (
    <div className={s.statusWrap}>
      <p className={s.status} data-estado={lista ? (fotos?.restantes <= 0 ? "aviso" : "ok") : "aviso"}>
        <span className={s.statusDot} aria-hidden="true" />
        {lista
          ? fotos
            ? textoFotos(fotos)
            : "La IA está lista para leer fichas."
          : ia.ia === "agotada"
            ? "Se alcanzó el tope de gasto de IA de hoy. Puede llenar los productos a mano."
            : "La lectura con IA no está configurada. Puede llenar los productos a mano."}
      </p>
      {ia.simulada && <p className={s.status} data-estado="prueba"><Icon name="info" size={16} /> Modo de prueba: la IA responde con datos de ejemplo, sin costo.</p>}
    </div>
  );
}

function Campo({ def, valor, dudoso, error, extra, resaltado, ocupado, bloqueado, onChange }) {
  const id = `f-${def.id}`;
  const etiquetaId = `${id}-l`;
  const ayudaId = `${id}-a`;
  const errorId = `${id}-e`;
  const [foco, setFoco] = useState(false);
  const [revisado, setRevisado] = useState(false);
  const fueDudoso = useRef(dudoso);

  // Campo que la IA dejó en duda y la persona corrigió: "Revisado" un momento.
  useEffect(() => {
    if (fueDudoso.current && !dudoso) {
      setRevisado(true);
      const t = window.setTimeout(() => setRevisado(false), 1800);
      fueDudoso.current = dudoso;
      return () => window.clearTimeout(t);
    }
    fueDudoso.current = dudoso;
    return undefined;
  }, [dudoso]);

  const describedBy = [error ? errorId : null, def.hint || extra || bloqueado ? ayudaId : null].filter(Boolean).join(" ") || undefined;
  const comun = {
    id,
    name: def.id,
    // Dato que viene de otra parte (la factura): se ve, no se edita aquí.
    readOnly: bloqueado ? true : undefined,
    value: valor ?? "",
    "aria-invalid": error ? true : undefined,
    "aria-required": def.required || undefined,
    "aria-describedby": describedBy,
    onFocus: () => setFoco(true),
    onBlur: () => setFoco(false),
    onChange: (e) => onChange(def.id, e.target.value),
  };

  let control;
  switch (def.kind) {
    case "area":
      control = <textarea {...comun} rows={def.id === "meta_description" ? 3 : 4} maxLength={def.max} />;
      break;
    case "select":
      control = (
        <Selector
          id={id}
          etiquetaId={etiquetaId}
          etiqueta={def.label}
          value={valor ?? ""}
          opciones={def.options}
          onChange={(v) => onChange(def.id, v)}
          describedBy={describedBy}
          invalido={!!error}
          dudoso={dudoso}
        />
      );
      break;
    case "cop":
      control = (
        <input
          {...comun}
          value={conPuntos(valor)}
          inputMode="numeric"
          autoComplete="off"
          onChange={(e) => onChange(def.id, e.target.value.replace(/[^\d]/g, ""))}
        />
      );
      break;
    case "int":
      control = <input {...comun} inputMode="numeric" autoComplete="off" onChange={(e) => onChange(def.id, e.target.value.replace(/[^\d]/g, ""))} />;
      break;
    case "dec":
      control = <input {...comun} inputMode="decimal" autoComplete="off" />;
      break;
    default:
      control = <input {...comun} type="text" autoComplete="off" />;
  }

  // Sugerencias propias (antes un <datalist> del navegador).
  const texto = String(valor ?? "").trim().toLowerCase();
  const sugerencias = def.list
    ? def.list.filter((v) => v.toLowerCase() !== texto && (!texto || v.toLowerCase().includes(texto))).slice(0, 6)
    : [];
  const verSugerencias = sugerencias.length > 0 && (foco || !texto);

  const largo = String(valor ?? "").length;
  return (
    <div
      className={s.field}
      data-ancho={def.ancho}
      data-dudoso={dudoso || undefined}
      data-error={error ? "" : undefined}
      data-resaltado={resaltado || undefined}
      data-ocupado={ocupado || undefined}
      data-bloqueado={bloqueado ? "" : undefined}
    >
      <div className={s.fieldTop}>
        <label htmlFor={id} id={etiquetaId} className={s.fieldLabel}>
          {def.label}
          {def.required && <span className={s.req} aria-hidden="true">*</span>}
        </label>
        {dudoso && <span className={s.badge}><span className={s.badgeDot} aria-hidden="true" />Revisar</span>}
        {!dudoso && revisado && <span className={s.badgeOk}><Icon name="check" size={14} />Revisado</span>}
      </div>
      <div
        className={s.control}
        data-kind={def.kind}
        data-unit={def.unit || undefined}
        data-prefijo={def.kind === "cop" ? "$" : undefined}
      >
        {control}
      </div>
      {verSugerencias && (
        <div className={s.suggest} aria-label={`Sugerencias para ${def.label}`} role="group">
          {sugerencias.map((v) => (
            <button
              key={v}
              type="button"
              className={s.chip}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => onChange(def.id, v)}
            >
              {v}
            </button>
          ))}
        </div>
      )}
      {error && (
        <p id={errorId} className={s.fieldError}>
          <Icon name="xCircle" size={16} />
          {error}
        </p>
      )}
      {(def.hint || extra || def.max || bloqueado) && (
        <div className={s.fieldFoot}>
          <small id={ayudaId} className={s.fieldHint}>
            {bloqueado || (extra ? <>Al guardar se agrega al final: <em>{extra}</em></> : def.hint)}
          </small>
          {def.max && (
            <small className={s.counter} data-cerca={largo > def.max * 0.9 || undefined}>
              {largo}/{def.max}
            </small>
          )}
        </div>
      )}
    </div>
  );
}

function ListaParecidos({ lista, onSumar }) {
  return (
    <ul className={s.similarList}>
      {lista.map((p) => (
        <li key={p.id} className={s.similarItem}>
          <span className={s.similarIcon} aria-hidden="true"><Icon name={p.origin || p.variety ? "bean" : "box"} size={20} /></span>
          <div className={s.similarText}>
            <strong>{p.name}</strong>
            <small>
              {[
                p.origin || p.brand,
                p.variety,
                p.presentaciones ? "se vende por presentaciones" : `${p.stock} en inventario`,
                p.isActive ? null : "oculto",
              ].filter(Boolean).join(" · ")}
            </small>
          </div>
          <button type="button" className={k.btnSmall} onClick={() => onSumar(p)}>Es este</button>
        </li>
      ))}
    </ul>
  );
}

function Parecidos({ lista, onSumar, onDescartar }) {
  return (
    <section className={`${s.similar} tex-host`} aria-labelledby="parecidos-t">
      <span className="tex tex--grain" aria-hidden="true" />
      <span className="tex tex--stitch-top" aria-hidden="true" />
      <div className={s.similarHead}>
        <span className={s.similarBadge}><Icon name="store" size={22} /></span>
        <div>
          <h2 id="parecidos-t" className={s.similarTitle}>¿Ya existe en la tienda?</h2>
          <p className={s.similarHint}>Encontramos productos parecidos. Si es uno de ellos, solo sume las unidades y no cree un duplicado.</p>
        </div>
      </div>
      <ListaParecidos lista={lista} onSumar={onSumar} />
      <button type="button" className={k.btnQuiet} onClick={onDescartar}>Ninguno, es un producto nuevo</button>
    </section>
  );
}

/** Tarjeta de arriba de la revisión: qué hizo la IA y qué falta mirar. */
function ResumenLectura({ lectura, dudosos, onIrADudoso, onOtraFicha, onAMano }) {
  if (!lectura) {
    return (
      <div className={s.summary} data-tono="mano">
        <span className={s.summaryIcon}><Icon name="pencil" size={22} /></span>
        <div className={s.summaryText}>
          <p className={s.summaryTitle}>Ficha a mano</p>
          <p>Complete lo que sepa del producto. El nombre y el precio son obligatorios; lo demás ayuda a venderlo.</p>
        </div>
      </div>
    );
  }
  if (!lectura.valido) {
    return (
      <div className={s.summary} data-tono="error" role="alert">
        <span className={s.summaryIcon}><Icon name="alert" size={22} /></span>
        <div className={s.summaryText}>
          <p className={s.summaryTitle}>No se pudo leer la ficha</p>
          <p>{lectura.aviso} Puede intentar con otra foto o llenar el formulario a mano.</p>
          <div className={s.summaryActions}>
            <button type="button" className={k.btnSmall} onClick={onOtraFicha}><Icon name="camera" size={16} /> Intentar con otra</button>
            <button type="button" className={k.btnQuiet} onClick={onAMano}>Llenar a mano</button>
          </div>
        </div>
      </div>
    );
  }
  const n = dudosos.length;
  return (
    <div className={`${s.summary} tex-host`} data-tono="ia">
      <span className="tex tex--grain-dark" aria-hidden="true" />
      <span className="tex tex--weave" aria-hidden="true" />
      <span className={s.summaryIcon}><Icon name="spark" size={22} /></span>
      <div className={s.summaryText}>
        <p className={s.summaryTitle}>
          {lectura.llenos != null ? `La IA llenó ${lectura.llenos} de ${lectura.total} datos` : "La IA llenó lo que encontró"}
        </p>
        <p>
          {n
            ? `Revise ${n === 1 ? "el campo marcado" : `los ${n} campos marcados`} y complete precio y unidades.`
            : "Revise todo y complete precio y unidades."}
          {lectura.aviso ? ` ${lectura.aviso}` : ""}
        </p>
        {lectura.desdeCache && <p className={s.summaryNote}><Icon name="refresh" size={14} /> Esta ficha ya se había leído: no se volvió a cobrar.</p>}
        {n > 0 && (
          <button type="button" className={s.summaryBtn} onClick={onIrADudoso}>
            {n === 1 ? "Ir al campo marcado" : "Ir al primero"} <Icon name="arrowRight" size={16} />
          </button>
        )}
      </div>
    </div>
  );
}

/** Chips de secciones bajo la barra: saltan a cada una y marcan dónde va. */
function NavSecciones({ secciones, form, dudosos, errores }) {
  const [activa, setActiva] = useState(0);
  useEffect(() => {
    const els = secciones.map((_, i) => document.getElementById(`sec-${i}`)).filter(Boolean);
    if (!els.length || typeof IntersectionObserver === "undefined") return undefined;
    const io = new IntersectionObserver(
      (entradas) => {
        const visibles = entradas.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visibles[0]) setActiva(Number(visibles[0].target.dataset.i));
      },
      { rootMargin: "-130px 0px -55% 0px" }
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [secciones]);

  return (
    <nav className={s.secNav} aria-label="Secciones de la ficha">
      <div className={s.secNavRow}>
        {secciones.map((sec, i) => {
          const llenos = sec.campos.filter((d) => !vacio(form[d.id])).length;
          const marca = sec.campos.some((d) => errores[d.id]) ? "error" : sec.campos.some((d) => dudosos.includes(d.id)) ? "dudoso" : null;
          return (
            <button
              key={sec.titulo}
              type="button"
              className={s.secChip}
              data-activa={i === activa || undefined}
              aria-current={i === activa ? "true" : undefined}
              onClick={() => {
                setActiva(i);
                document.getElementById(`sec-${i}`)?.scrollIntoView({ behavior: desplazamiento(), block: "start" });
              }}
            >
              {marca && <span className={s.secDot} data-marca={marca} aria-hidden="true" />}
              {sec.titulo}
              <span className={s.secCount}>{llenos}/{sec.campos.length}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

// ── App ──────────────────────────────────────────────────────────────────

export default function IngresoApp() {
  return (
    <Avisos>
      <Ingreso />
    </Avisos>
  );
}

function Ingreso() {
  const { avisar } = useAvisos();
  const sesion = useSesion();
  const [ia, recargarIa] = useEstadoIa();
  const iaLista = ia?.ia === "disponible";
  const fotos = ia?.fotos ?? null;
  const sinFotos = fotos != null && fotos.restantes <= 0;

  const inicial = useRef(typeof window !== "undefined" ? leerBorrador() : null);
  const facturaGuardada = useRef(typeof window !== "undefined" ? leerFacturaGuardada() : null);
  const [pantalla, setPantalla] = useState(inicial.current ? "revision" : facturaGuardada.current ? "facturaRevision" : "inicio");
  // Producto nuevo que se crea desde una línea de la factura: { lineaId, unidades, descripcion }.
  // Sin la factura guardada no tiene a dónde volver: queda como un producto cualquiera.
  const [desdeFactura, setDesdeFactura] = useState(facturaGuardada.current ? inicial.current?.desdeFactura ?? null : null);
  const [tipo, setTipo] = useState(inicial.current?.tipo ?? null);
  const [form, setForm] = useState(inicial.current?.form ?? {});
  const [dudosos, setDudosos] = useState(inicial.current?.dudosos ?? []);
  const [lectura, setLectura] = useState(inicial.current?.lectura ?? null); // { fuente, aviso, valido, desdeCache, llenos, total }
  const [parecidos, setParecidos] = useState([]);
  const [parecidosVistos, setParecidosVistos] = useState(false);
  const [reabastecer, setReabastecer] = useState(null);
  const [texto, setTexto] = useState("");
  const [vista, setVista] = useState(null); // URL de la foto mientras se lee
  const [leyendoDe, setLeyendoDe] = useState(null); // { tipo: foto | pdf | texto, texto? }
  const [errores, setErrores] = useState({});
  const [ocupado, setOcupado] = useState(false);
  const [redactando, setRedactando] = useState(false);
  const [resaltados, setResaltados] = useState([]);
  const [listo, setListo] = useState(null);
  const [modal, setModal] = useState(null); // crear | parecidos | descartar | sesion
  const [creando, setCreando] = useState(false);
  const [errorModal, setErrorModal] = useState(null);
  const [arrastrando, setArrastrando] = useState(false);
  const pila = useRef([]);
  const inputFoto = useRef(null);
  const inputArchivo = useRef(null);
  const avisoBorrador = useRef(false);

  // Borrador de la revisión: sobrevive a una recarga o a un corte de señal.
  useEffect(() => {
    try {
      if (pantalla === "revision") sessionStorage.setItem(BORRADOR, JSON.stringify({ pantalla, tipo, form, dudosos, lectura, desdeFactura }));
      else if (pantalla === "listo" || pantalla === "inicio") sessionStorage.removeItem(BORRADOR);
    } catch { /* modo privado */ }
  }, [pantalla, tipo, form, dudosos, lectura, desdeFactura]);

  // De vuelta en la factura (producto creado, elegido o la persona volvió):
  // el producto que venía de una línea ya no tiene borrador.
  useEffect(() => {
    if (!desdeFactura || pantalla !== "facturaRevision") return;
    setDesdeFactura(null);
    try { sessionStorage.removeItem(BORRADOR); } catch { /* modo privado */ }
  }, [pantalla, desdeFactura]);

  // Cada vez que se vuelve a elegir método, el número de fotos de hoy al día.
  useEffect(() => {
    if (pantalla === "metodo" || pantalla === "facturaMetodo") recargarIa();
  }, [pantalla, recargarIa]);

  // Al cambiar de pantalla: arriba, sin errores de campo, y el foco en el
  // título para que el lector de pantalla anuncie dónde quedó la persona.
  const primeraPantalla = useRef(true);
  useEffect(() => {
    setErrores({});
    window.scrollTo({ top: 0 });
    if (primeraPantalla.current) {
      primeraPantalla.current = false;
      return undefined;
    }
    const id = requestAnimationFrame(() => {
      const titulo = document.querySelector("main h1") ?? document.querySelector("[data-titulo]");
      titulo?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, [pantalla]);

  // Se retomó un borrador tras recargar: se avisa y se ofrece descartarlo.
  useEffect(() => {
    if (typeof sesion !== "object" || avisoBorrador.current) return;
    if (inicial.current) {
      avisoBorrador.current = true;
      avisar({
        tono: "info",
        titulo: "Retomamos su borrador",
        texto: "Quedó tal como lo dejó antes de salir.",
        accion: { label: "Descartar", onClick: () => setModal("descartar") },
      });
    } else if (facturaGuardada.current) {
      avisoBorrador.current = true;
      avisar({
        tono: "info",
        titulo: "Retomamos la factura",
        texto: "Quedó tal como la dejó antes de salir.",
        accion: { label: "Descartar", onClick: () => setModal("fDescartar") },
      });
    }
  }, [sesion, avisar]);

  const ir = useCallback((siguiente) => {
    pila.current.push(pantalla);
    window.history.pushState({ ingreso: siguiente }, "");
    setPantalla(siguiente);
  }, [pantalla]);

  // Botón atrás del celular.
  useEffect(() => {
    const alVolver = () => {
      const previa = pila.current.pop();
      if (previa) setPantalla(previa);
    };
    window.addEventListener("popstate", alVolver);
    return () => window.removeEventListener("popstate", alVolver);
  }, []);

  const atras = () => window.history.back();

  /** Error de la API: la sesión vencida abre su modal; el resto, un aviso. */
  const fallo = useCallback((err, titulo) => {
    if (err?.sesion) {
      setModal("sesion");
      return;
    }
    avisar({ tono: "error", titulo, texto: err?.message });
  }, [avisar]);

  const fac = useFactura({
    pantalla,
    persistir: pantalla === "facturaRevision" || (pantalla === "revision" && Boolean(desdeFactura)),
    ir,
    pila,
    setPantalla,
    fallo,
    avisar,
    iaLista,
    fotos,
  });

  /** Crea un producto con la ficha de siempre, desde una línea de la factura. */
  function nuevoDesdeFactura(linea, t) {
    const n = Number(linea.unidades) || null;
    const costo = costoUnitario(Number(linea.subtotal), n ?? Number(String(linea.cantidad).replace(",", ".")));
    setTipo(t);
    setForm({ ...formularioVacio(t), name: linea.descripcion, cost: costo != null ? String(costo) : "", stock_quantity: "0" });
    setDudosos([]);
    setLectura(null);
    setParecidos([]);
    setParecidosVistos(false);
    setDesdeFactura({ lineaId: linea.id, unidades: n, descripcion: linea.descripcion });
    ir("revision");
  }

  /** De la ficha del producto, de vuelta a la factura. */
  function volverAFactura() {
    if (pila.current[pila.current.length - 1] === "facturaRevision") window.history.back();
    else {
      pila.current = [];
      setPantalla("facturaRevision");
    }
  }

  function reiniciar() {
    pila.current = [];
    setDesdeFactura(null);
    fac.descartar();
    setTipo(null);
    setForm({});
    setDudosos([]);
    setLectura(null);
    setParecidos([]);
    setParecidosVistos(false);
    setReabastecer(null);
    setTexto("");
    setListo(null);
    setModal(null);
    setPantalla("inicio");
  }

  function elegirTipo(t) {
    setTipo(t);
    setForm(formularioVacio(t));
    setDudosos([]);
    setLectura(null);
    setParecidos([]);
    setParecidosVistos(false);
    ir("metodo");
  }

  function cambiar(campo, valor) {
    setForm((f) => ({ ...f, [campo]: valor }));
    setDudosos((d) => (d.includes(campo) ? d.filter((x) => x !== campo) : d));
    setErrores((e) => {
      if (!e[campo]) return e;
      const n = { ...e };
      delete n[campo];
      return n;
    });
  }

  async function buscarParecidos(borrador) {
    try {
      const lista = await enviarJson("/parecidos", { borrador: { ...borrador, category: tipo } });
      setParecidos(lista);
      return lista;
    } catch {
      setParecidos([]);
      return [];
    }
  }

  function aplicarLectura(r) {
    // Otra ficha, otra búsqueda de parecidos: no arrastrar la del producto anterior.
    setParecidos([]);
    setParecidosVistos(false);
    const conteo = r.valido && r.borrador ? contarLlenos(tipo, aFormulario(r.borrador)) : {};
    setLectura({ fuente: r.fuente, aviso: r.aviso, valido: r.valido, desdeCache: r.desdeCache, ...conteo });
    if (r.valido && r.borrador) {
      setForm((f) => ({ ...f, ...aFormulario(r.borrador), category: tipo }));
      setDudosos(r.dudosos ?? []);
      buscarParecidos(r.borrador);
    }
    setPantalla("revision");
  }

  async function leerArchivo(archivo) {
    if (!archivo) return;
    const esPdf = archivo.type === "application/pdf";
    if (!esPdf && !archivo.type.startsWith("image/")) {
      avisar({ tono: "error", titulo: "Ese archivo no se puede leer", texto: "Use una foto o un PDF de la ficha." });
      return;
    }
    if (!esPdf && sinFotos) {
      avisar({ tono: "aviso", titulo: "No quedan fotos con IA hoy", texto: textoFotos(fotos) });
      return;
    }
    let cuerpo = archivo;
    try {
      if (!esPdf) cuerpo = await reducirFoto(archivo);
    } catch (err) {
      avisar({ tono: "error", titulo: "No se pudo preparar la foto", texto: err.message });
      return;
    }
    if (cuerpo.size > MAX_BYTES) {
      avisar({ tono: "error", titulo: "El archivo pesa más de 4 MB", texto: "Suba solo la página de la ficha o tómele una foto." });
      return;
    }
    setVista(esPdf ? null : URL.createObjectURL(cuerpo));
    setLeyendoDe({ tipo: esPdf ? "pdf" : "foto" });
    ir("leyendo");
    try {
      const r = await llamar(`/leer?tipo=${tipo}`, { method: "POST", headers: { "Content-Type": cuerpo.type }, body: cuerpo });
      aplicarLectura(r);
    } catch (err) {
      pila.current.pop();
      setPantalla("metodo");
      fallo(err, "No se pudo leer la ficha");
    } finally {
      setVista((v) => { if (v) URL.revokeObjectURL(v); return null; });
    }
  }

  async function leerTexto() {
    setLeyendoDe({ tipo: "texto", texto });
    ir("leyendo");
    try {
      const r = await enviarJson(`/leer?tipo=${tipo}`, { texto });
      aplicarLectura(r);
    } catch (err) {
      pila.current.pop();
      setPantalla("texto");
      fallo(err, "No se pudo leer el texto");
    }
  }

  async function redactar() {
    const antes = Object.fromEntries([...TEXTOS_IA, ...NOMBRES_IA].map((c) => [c, form[c] ?? ""]));
    setRedactando(true);
    try {
      const r = await enviarJson(`/leer?tipo=${tipo}`, { campos: aEnvio(form) });
      if (!r.valido || !r.borrador) throw new ErrorApi(r.aviso || "La IA no pudo redactar con esos datos.");
      // Solo los textos: los datos técnicos los dejó así la persona, y el
      // nombre que ya escribió no se toca.
      setForm((f) => {
        const n = { ...f };
        for (const c of TEXTOS_IA) if (r.borrador[c]) n[c] = r.borrador[c];
        for (const c of NOMBRES_IA) if (r.borrador[c] && vacio(f[c])) n[c] = r.borrador[c];
        return n;
      });
      const cambiados = [
        ...TEXTOS_IA.filter((c) => r.borrador[c]),
        ...NOMBRES_IA.filter((c) => r.borrador[c] && vacio(form[c])),
      ];
      setResaltados(cambiados);
      window.setTimeout(() => setResaltados([]), 1900);
      avisar({
        tono: "ok",
        titulo: "Textos redactados",
        texto: "Revíselos antes de guardar.",
        accion: { label: "Deshacer", icono: "undo", onClick: () => setForm((f) => ({ ...f, ...antes })) },
      });
    } catch (err) {
      fallo(err, "No se pudo redactar");
    } finally {
      setRedactando(false);
    }
  }

  function irAlCampo(campo) {
    const el = document.getElementById(`f-${campo}`);
    if (!el) return;
    el.scrollIntoView({ behavior: desplazamiento(), block: "center" });
    el.focus({ preventScroll: true });
  }

  async function guardar() {
    const e = validar(form);
    setErrores(e);
    const faltan = Object.keys(e);
    if (faltan.length) {
      const cortos = faltan.map((c) => OBLIGATORIOS[c].corto);
      avisar({
        tono: "error",
        titulo: faltan.length === 1 ? `Falta ${cortos[0]}` : `Faltan ${faltan.length} datos para guardar`,
        texto: faltan.length === 1 ? "Está marcado en el formulario." : `Complete ${cortos.join(" y ")}. Están marcados en el formulario.`,
      });
      irAlCampo(faltan[0]);
      return;
    }
    setOcupado(true);
    try {
      if (!parecidosVistos) {
        const lista = await buscarParecidos(aEnvio(form));
        if (lista.length) {
          setErrorModal(null);
          setModal("parecidos");
          return;
        }
      }
      setErrorModal(null);
      setModal("crear");
    } finally {
      setOcupado(false);
    }
  }

  async function crear() {
    setCreando(true);
    setErrorModal(null);
    try {
      const r = await enviarJson("/productos", aEnvio(form));
      setModal(null);
      if (desdeFactura) {
        fac.vincular(desdeFactura.lineaId, { id: r.id, name: r.name, category: tipo, stock: 0, presentaciones: 0, isActive: r.isActive, cost: null, nuevo: true });
        volverAFactura();
        avisar({ tono: "ok", titulo: "Producto creado", texto: `${r.name} queda oculto hasta ponerle la foto. Sus unidades entran al registrar la factura.` });
        return;
      }
      setListo({ tipo: "creado", ...r, precio: form.price, unidades: form.stock_quantity || 0, categoria: tipo });
      pila.current = [];
      setPantalla("listo");
    } catch (err) {
      if (err?.sesion) setModal("sesion");
      else setErrorModal(err.message);
    } finally {
      setCreando(false);
    }
  }

  function elegirParecido(p) {
    setModal(null);
    if (desdeFactura) {
      fac.vincular(desdeFactura.lineaId, p);
      volverAFactura();
      avisar({ tono: "ok", titulo: "Línea asignada", texto: `Se suma a ${p.name}. No se creó un producto nuevo.` });
      return;
    }
    setReabastecer({ producto: p, cantidad: form.stock_quantity || "", costo: form.cost || "" });
    ir("reabastecer");
  }

  async function confirmarReabastecer() {
    setOcupado(true);
    try {
      const r = await enviarJson("/reabastecer", {
        productId: reabastecer.producto.id,
        cantidad: Number(reabastecer.cantidad),
        costo: reabastecer.costo === "" ? null : Number(reabastecer.costo),
      });
      setListo({ tipo: "sumado", ...r });
      pila.current = [];
      setPantalla("listo");
    } catch (err) {
      fallo(err, "No se pudieron sumar las unidades");
    } finally {
      setOcupado(false);
    }
  }

  // Modal de sesión vencida: común a todas las pantallas.
  const modalSesion = (
    <Modal
      abierto={modal === "sesion"}
      onCerrar={() => setModal(null)}
      titulo="Su sesión se cerró"
      descripcion="Vuelva a ingresar con su cuenta. Lo que lleva escrito se conserva en esta ventana."
      icono="lock"
      tono="aviso"
      pie={
        <>
          <a className={k.btnPrimary} href={`/admin/login?redirect=${encodeURIComponent("/admin/ingreso")}`} data-autofocus="">Ingresar de nuevo</a>
          <button type="button" className={k.btnGhost} onClick={() => setModal(null)}>Ahora no</button>
        </>
      }
    />
  );

  // ── Pantallas ──────────────────────────────────────────────────────────

  if (sesion === "cargando") {
    return (
      <div className={s.boot}>
        <GranoCargando etiqueta="Abriendo Ingreso" />
        <p className={s.bootText} aria-hidden="true">Abriendo Ingreso…</p>
      </div>
    );
  }
  if (sesion === "error") {
    return (
      <div className={s.boot}>
        <div className={s.bootCard} role="alert">
          <span className={s.bootIcon}><Icon name="wifiOff" size={28} /></span>
          <h1 className={s.bootTitle}>No se pudo conectar con el servidor</h1>
          <p>Revise su internet y vuelva a intentar.</p>
          <button type="button" className={k.btnPrimary} onClick={() => window.location.reload()}>
            <Icon name="refresh" size={20} /> Intentar de nuevo
          </button>
        </div>
      </div>
    );
  }

  if (pantalla === "inicio") {
    return (
      <div className={s.screen}>
        <header className={s.homeTop}>
          <a className={k.brand} href="/admin" aria-label="DobleYo, ir al panel">
            <img className={k.brandLogo} src="/assets/branding/logo.png" alt="" width="38" height="38" />
            <span className={k.brandText} aria-hidden="true"><strong>DobleYo</strong><small>Ingreso</small></span>
          </a>
          <a className={k.iconBtn} href="/admin/inventario" aria-label="Ir al inventario del panel"><Icon name="grid" size={22} /></a>
        </header>
        <main className={s.main}>
          <div className={s.intro}>
            <p className={k.eyebrow}><Icon name="spark" size={16} /> Ingreso con IA</p>
            <h1 className={s.display} tabIndex={-1}>¿Qué va a ingresar a la tienda?</h1>
            <p className={s.lead}>Tómele una foto a la ficha técnica o al empaque y la IA llena el formulario. Usted revisa antes de guardar.</p>
          </div>
          <div className={s.kinds}>
            <button type="button" className={s.kind} onClick={() => elegirTipo("cafe")} style={{ "--i": 0 }}>
              <span className={s.kindArt}><IlustracionBolsa /></span>
              <span className={s.kindText}>
                <span className={s.kindLabel}>Café</span>
                <span className={s.kindHint}>Bolsa, ficha técnica o empaque</span>
              </span>
              <span className={s.kindGo} aria-hidden="true"><Icon name="arrowRight" size={20} /></span>
            </button>
            <button type="button" className={s.kind} onClick={() => elegirTipo("accesorio")} style={{ "--i": 1 }}>
              <span className={s.kindArt}><IlustracionGotero /></span>
              <span className={s.kindText}>
                <span className={s.kindLabel}>Accesorio</span>
                <span className={s.kindHint}>Caja, ficha o foto del producto</span>
              </span>
              <span className={s.kindGo} aria-hidden="true"><Icon name="arrowRight" size={20} /></span>
            </button>
            <button type="button" className={`${s.kind} ${fx.kindWide}`} onClick={fac.empezar} style={{ "--i": 2 }}>
              <span className={`${s.kindArt} ${fx.kindWideArt}`}><IlustracionFactura /></span>
              <span className={s.kindText}>
                <span className={s.kindLabel}>Factura de proveedor</span>
                <span className={s.kindHint}>Varios productos de una vez. El XML de la factura electrónica se lee sin IA.</span>
              </span>
              <span className={s.kindGo} aria-hidden="true"><Icon name="arrowRight" size={20} /></span>
            </button>
          </div>
          <EstadoIa ia={ia} fotos={fotos} />
          <section className={s.howto} aria-labelledby="como-t">
            <h2 id="como-t" className={s.howtoTitle}>Así funciona</h2>
            <ol>
              <li><span>01</span><p><strong>Foto, PDF o texto.</strong> Lo que tenga a mano de la ficha.</p></li>
              <li><span>02</span><p><strong>La IA llena la ficha.</strong> Una sola lectura, en segundos.</p></li>
              <li><span>03</span><p><strong>Usted revisa.</strong> Lo dudoso queda marcado para corregirlo.</p></li>
              <li><span>04</span><p><strong>Queda oculto.</strong> Se publica al ponerle la foto en Productos.</p></li>
            </ol>
          </section>
        </main>
        {modalSesion}
      </div>
    );
  }

  if (PANTALLAS_FACTURA.includes(pantalla)) {
    return (
      <PantallaFactura
        pantalla={pantalla}
        fac={fac}
        ia={ia}
        fotos={fotos}
        atras={atras}
        pilaVacia={!pila.current.length}
        avisar={avisar}
        modal={modal}
        setModal={setModal}
        onNuevoProducto={nuevoDesdeFactura}
        onInicio={reiniciar}
        modalSesion={modalSesion}
      />
    );
  }

  if (pantalla === "metodo") {
    const hintFoto = sinFotos
      ? `Ya se usaron las ${fotos.limite} fotos de hoy`
      : tipo === "cafe" ? "De la ficha técnica o de la bolsa" : "De la caja o del producto";
    const arrastre = {
      onDragOver: (e) => {
        if (!iaLista) return;
        e.preventDefault();
        setArrastrando(true);
      },
      onDragLeave: () => setArrastrando(false),
      onDrop: (e) => {
        e.preventDefault();
        setArrastrando(false);
        if (iaLista) leerArchivo(e.dataTransfer.files?.[0]);
      },
    };
    return (
      <div className={s.screen}>
        <Barra titulo={TIPO[tipo]?.nuevo} subtitulo="Paso 1: la ficha" onAtras={atras} />
        <main className={s.main}>
          <h1 className={s.question} tabIndex={-1}>¿Cómo quiere llenar la ficha?</h1>
          <p className={s.hint}>La IA lee una sola vez y usted revisa todo antes de guardar.</p>

          <button
            type="button"
            className={`${s.camera} tex-host`}
            disabled={!iaLista || sinFotos}
            onClick={() => inputFoto.current?.click()}
          >
            <span className="tex tex--grain-dark" aria-hidden="true" />
            <span className="tex tex--weave" aria-hidden="true" />
            <span className={s.cameraArt} aria-hidden="true">
              <span className={s.viewfinder} />
              {tipo === "cafe" ? <IlustracionBolsa /> : <IlustracionGotero />}
            </span>
            <span className={s.cameraText}>
              <span className={s.cameraLabel}><Icon name="camera" size={22} /> Tomar una foto</span>
              <span className={s.cameraHint}>{hintFoto}</span>
            </span>
          </button>

          <button
            type="button"
            className={s.drop}
            data-arrastrando={arrastrando || undefined}
            disabled={!iaLista}
            onClick={() => inputArchivo.current?.click()}
            {...arrastre}
          >
            <span className={s.dropIcon}><Icon name="upload" size={24} /></span>
            <span className={s.rowText}>
              <span className={s.rowLabel}>Subir la ficha</span>
              <span className={s.rowHint}>{sinFotos ? "Solo PDF: las fotos de hoy ya se usaron" : "PDF o imagen que ya tiene en el celular"}</span>
            </span>
            <span className={s.dropDesk} aria-hidden="true">o arrástrela aquí</span>
          </button>

          <div className={s.rows}>
            <Opcion icon="mic" label="Escribir o dictar" hint="Cuente lo que sabe del producto" disabled={!iaLista} onClick={() => ir("texto")} />
            <Opcion icon="pencil" label="Llenar a mano" hint="Sin IA" onClick={() => { setLectura(null); ir("revision"); }} />
          </div>

          <input ref={inputFoto} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { leerArchivo(e.target.files?.[0]); e.target.value = ""; }} />
          <input ref={inputArchivo} type="file" accept={sinFotos ? "application/pdf" : "image/jpeg,image/png,image/webp,application/pdf"} hidden onChange={(e) => { leerArchivo(e.target.files?.[0]); e.target.value = ""; }} />

          {!iaLista && ia && (
            <p className={s.status} data-estado="aviso"><span className={s.statusDot} aria-hidden="true" />La lectura con IA no está disponible ahora; puede llenar a mano.</p>
          )}
          {iaLista && fotos && (
            <div className={s.photos}>
              <p className={s.photosText}>{textoFotos(fotos)}</p>
              <MedidorFotos fotos={fotos} />
            </div>
          )}
        </main>
        {modalSesion}
      </div>
    );
  }

  if (pantalla === "texto") {
    const corto = texto.trim().length < 10;
    return (
      <div className={s.screen}>
        <Barra titulo={TIPO[tipo]?.nuevo} subtitulo="Paso 1: la ficha" onAtras={atras} />
        <main className={s.main}>
          <h1 className={s.question} tabIndex={-1}>Cuéntenos del producto</h1>
          <p className={s.hint}>Escriba o dicte lo que sepa, en el orden que quiera. La IA ordena los datos.</p>
          <figure className={s.example}>
            <figcaption>Por ejemplo</figcaption>
            <blockquote>
              {tipo === "cafe"
                ? "Geisha de la finca El Mirador en Pitalito, Huila, a 1.800 metros, lavado, tueste medio, notas a jazmín y durazno, bolsa de 250 g."
                : "Molino manual Timemore C3, cuerpo de aluminio, muelas de acero, 25 g de capacidad."}
            </blockquote>
          </figure>
          <Dictado
            texto={texto}
            setTexto={setTexto}
            onError={(titulo, detalle) => avisar({ tono: "aviso", titulo, texto: detalle })}
          />
        </main>
        <footer className={s.foot}>
          <div className={s.footInner}>
            {corto && <p className={s.footStatus}>Escriba al menos una frase para empezar.</p>}
            <button type="button" className={k.btnPrimary} disabled={corto} onClick={leerTexto}>
              <Icon name="spark" size={20} /> Llenar el formulario
            </button>
          </div>
        </footer>
        {modalSesion}
      </div>
    );
  }

  if (pantalla === "leyendo") {
    const busca = BUSCA[tipo] ?? [];
    return (
      <div className={s.screen}>
        <Barra titulo="Leyendo la ficha" subtitulo={TIPO[tipo]?.nuevo} />
        <main className={`${s.main} ${s.reading}`}>
          <div className={s.scan} aria-hidden="true">
            {vista ? (
              <img src={vista} alt="" className={s.scanImg} />
            ) : leyendoDe?.tipo === "texto" ? (
              <div className={s.scanDoc}><p>{leyendoDe.texto}</p></div>
            ) : (
              <span className={s.scanArt}><IlustracionFicha /></span>
            )}
            <span className={s.scanBeam} />
            <span className={s.scanCorners} />
          </div>
          <p className={s.readingTitle} role="status">La IA está leyendo la ficha. Tarda unos segundos.</p>
          <div className={s.lookFor} aria-hidden="true" style={{ "--n": busca.length }}>
            <span className={s.lookForLabel}>Busca</span>
            {busca.map((b, i) => <span key={b} className={s.lookChip} style={{ "--i": i }}>{b}</span>)}
          </div>
          <p className={s.readingFoot} aria-hidden="true"><Cronometro /> · Una sola lectura por ficha</p>
        </main>
      </div>
    );
  }

  if (pantalla === "reabastecer" && reabastecer) {
    const p = reabastecer.producto;
    const cant = Number(reabastecer.cantidad);
    if (p.presentaciones > 0) {
      return (
        <div className={s.screen}>
          <Barra titulo="Sumar unidades" subtitulo={p.name} onAtras={atras} />
          <main className={s.main}>
            <span className={s.bigIcon}><Icon name="layers" size={30} /></span>
            <h1 className={s.question} tabIndex={-1}>{p.name} se vende por presentaciones</h1>
            <p className={s.hint}>
              Tiene {p.presentaciones === 1 ? "1 presentación activa" : `${p.presentaciones} presentaciones activas`} (por
              ejemplo 250&nbsp;g o 500&nbsp;g) y la tienda vende cada una por separado. Las unidades se suman a cada presentación
              desde Productos en el panel.
            </p>
            <p className={s.noteOk}><Icon name="okCircle" size={18} /> No se creó ningún producto nuevo.</p>
            <div className={s.acciones}>
              <a className={k.btnPrimary} href="/admin/productos">Abrir Productos en el panel</a>
              <button type="button" className={k.btnGhost} onClick={atras}>Volver</button>
            </div>
          </main>
          {modalSesion}
        </div>
      );
    }
    const setCant = (v) => setReabastecer((r) => ({ ...r, cantidad: v === "" ? "" : String(Math.max(0, Number(v))) }));
    return (
      <div className={s.screen}>
        <Barra titulo="Sumar unidades" subtitulo={p.name} onAtras={atras} />
        <main className={s.main}>
          <h1 className={s.question} tabIndex={-1}>¿Cuántas unidades entran?</h1>
          <p className={s.hint}>Se suman al producto que ya está en la tienda. No se crea uno nuevo.</p>

          <div className={`${s.product} tex-host`}>
            <span className="tex tex--grain" aria-hidden="true" />
            <span className={s.productIcon} aria-hidden="true"><Icon name={p.origin || p.variety ? "bean" : "box"} size={24} /></span>
            <div className={s.productText}>
              <strong>{p.name}</strong>
              <small>{[p.origin || p.brand, p.variety, p.isActive ? "a la venta" : "oculto"].filter(Boolean).join(" · ")}</small>
            </div>
            <div className={s.productStock}>
              <span>{p.stock}</span>
              <small>hoy</small>
            </div>
          </div>

          <div className={s.field}>
            <div className={s.fieldTop}>
              <label className={s.fieldLabel} htmlFor="r-cant">Unidades que ingresan</label>
            </div>
            <div className={s.stepper}>
              <button type="button" className={s.stepBtn} onClick={() => setCant(Math.max(0, (cant || 0) - 1))} disabled={!(cant > 0)} aria-label="Quitar una unidad">
                <Icon name="minus" />
              </button>
              <input
                id="r-cant"
                inputMode="numeric"
                autoComplete="off"
                placeholder="0"
                value={reabastecer.cantidad}
                onChange={(e) => setReabastecer((r) => ({ ...r, cantidad: e.target.value.replace(/[^\d]/g, "") }))}
              />
              <button type="button" className={s.stepBtn} onClick={() => setCant((cant || 0) + 1)} aria-label="Agregar una unidad">
                <Icon name="plus" />
              </button>
            </div>
            <div className={s.suggest} role="group" aria-label="Sumar rápido">
              {[6, 12, 24].map((n) => (
                <button key={n} type="button" className={s.chip} onClick={() => setCant((cant || 0) + n)}>+{n}</button>
              ))}
            </div>
          </div>

          <div className={s.projection} aria-live="polite" data-activa={cant > 0 || undefined}>
            <div><small>Hoy</small><strong>{p.stock}</strong></div>
            <span className={s.projectionArrow} aria-hidden="true"><Icon name="arrowRight" size={22} /></span>
            <div><small>Quedarán</small><strong>{cant > 0 ? p.stock + cant : "…"}</strong></div>
          </div>

          <div className={s.field}>
            <div className={s.fieldTop}>
              <label className={s.fieldLabel} htmlFor="r-costo">Costo por unidad <span className={s.optional}>(opcional)</span></label>
            </div>
            <div className={s.control} data-kind="cop" data-prefijo="$">
              <input
                id="r-costo"
                inputMode="numeric"
                autoComplete="off"
                aria-describedby="r-costo-a"
                value={conPuntos(reabastecer.costo)}
                onChange={(e) => setReabastecer((r) => ({ ...r, costo: e.target.value.replace(/[^\d]/g, "") }))}
              />
            </div>
            <div className={s.fieldFoot}><small id="r-costo-a" className={s.fieldHint}>Si lo deja vacío, se conserva el costo actual.</small></div>
          </div>
        </main>
        <footer className={s.foot}>
          <div className={s.footInner}>
            <button type="button" className={k.btnPrimary} disabled={ocupado || !(cant > 0)} aria-busy={ocupado || undefined} onClick={confirmarReabastecer}>
              {ocupado ? <><Girando /> Guardando…</> : cant > 0 ? <><Icon name="plus" size={20} /> {`Sumar ${unidades(cant)}`}</> : "Escriba cuántas unidades entran"}
            </button>
          </div>
        </footer>
        {modalSesion}
      </div>
    );
  }

  if (pantalla === "listo" && listo) {
    const creado = listo.tipo === "creado";
    const hoy = new Date().toLocaleDateString("es-CO", { day: "2-digit", month: "short", year: "numeric" }).replace(/\./g, "").toUpperCase();
    return (
      <div className={s.screen}>
        <Barra titulo={creado ? "Producto creado" : "Unidades sumadas"} />
        <main className={`${s.main} ${s.done}`}>
          <div className={`${s.ticket} tex-host`}>
            <span className="tex tex--grain" aria-hidden="true" />
            <Sello className={s.ticketStamp} centro={creado ? "INGRESADO" : "SUMADO"} pie={hoy} />
            <CheckDibujado />
            <h1 className={s.doneTitle} tabIndex={-1}>{creado ? "Producto creado" : "Unidades sumadas"}</h1>
            <p className={s.doneName}>{listo.name}</p>
            {creado ? (
              <dl className={s.recap}>
                <div><dt>Precio</dt><dd>{formatoPesos(listo.precio)}</dd></div>
                <div><dt>Unidades</dt><dd>{listo.unidades}</dd></div>
                <div>
                  <dt>Tienda</dt>
                  <dd data-estado={listo.isActive ? "ok" : "oculto"}>
                    <Icon name={listo.isActive ? "store" : "eyeOff"} size={16} /> {listo.isActive ? "A la venta" : "Oculto"}
                  </dd>
                </div>
              </dl>
            ) : (
              <div className={s.stockJump}>
                <span>{listo.antes}</span>
                <Icon name="arrowRight" size={22} />
                <strong>{listo.despues}</strong>
              </div>
            )}
            <p className={s.doneText}>
              {creado
                ? listo.isActive
                  ? `${listo.name} quedó en el inventario y ya se ve en la tienda.`
                  : `${listo.name} quedó en el inventario, oculto en la tienda. Para publicarlo, póngale la foto y actívelo en Productos del panel.`
                : `El stock de ${listo.name} pasó de ${listo.antes} a ${listo.despues}.`}
            </p>
          </div>
          {creado && !listo.isActive && (
            <ol className={s.next} aria-label="Lo que sigue">
              <li><span>1</span>Ponerle la foto en Productos del panel.</li>
              <li><span>2</span>Activarlo para que se vea en la tienda.</li>
            </ol>
          )}
        </main>
        <footer className={s.foot}>
          <div className={`${s.footInner} ${s.footStack}`}>
            <button type="button" className={k.btnPrimary} onClick={reiniciar}><Icon name="plus" size={20} /> Ingresar otro producto</button>
            {creado
              ? <a className={k.btnGhost} href="/admin/productos">Ponerle la foto en Productos</a>
              : <a className={k.btnGhost} href="/admin/inventario">Ver el inventario</a>}
          </div>
        </footer>
      </div>
    );
  }

  // Revisión (por defecto)
  const secciones = SECCIONES[tipo] ?? [];
  const m = margen(form.price, form.cost);
  const faltan = Object.keys(validar(form));
  const ganancia = m != null ? Number(form.price) - Number(form.cost) : null;
  const volver = desdeFactura ? volverAFactura : pila.current.length ? atras : () => setModal("descartar");
  const nFactura = desdeFactura?.unidades;

  return (
    <div className={s.screen}>
      <Barra
        titulo={desdeFactura ? `${TIPO[tipo]?.nuevo ?? "Producto nuevo"} de la factura` : `Revisar ${TIPO[tipo]?.minus ?? ""}`}
        subtitulo={desdeFactura ? <><Icon name="receipt" size={12} /> Vuelve a la factura al crearlo</> : lectura?.valido ? <><Icon name="spark" size={12} /> Llenado por la IA</> : "Paso 2: revisar y guardar"}
        onAtras={volver}
        extra={<NavSecciones secciones={secciones} form={form} dudosos={dudosos} errores={errores} />}
      />
      <main className={`${s.main} ${s.review}`}>
        {desdeFactura ? (
          <div className={s.summary} data-tono="mano">
            <span className={s.summaryIcon}><Icon name="receipt" size={22} /></span>
            <div className={s.summaryText}>
              <p className={s.summaryTitle}>Producto nuevo de la factura</p>
              <p>
                Viene de la línea “{desdeFactura.descripcion}”. Ponga el precio de venta y lo que sepa del producto.
                {nFactura ? ` Las ${unidades(nFactura)} entran al registrar la factura.` : " Sus unidades entran al registrar la factura."}
              </p>
            </div>
          </div>
        ) : (
          <ResumenLectura
            lectura={lectura}
            dudosos={dudosos}
            onIrADudoso={() => dudosos[0] && irAlCampo(dudosos[0])}
            onOtraFicha={pila.current.length ? atras : () => setModal("descartar")}
            onAMano={() => setLectura(null)}
          />
        )}
        {parecidos.length > 0 && !parecidosVistos && (
          <Parecidos lista={parecidos} onSumar={elegirParecido} onDescartar={() => setParecidosVistos(true)} />
        )}

        {secciones.map((sec, i) => (
          <section key={sec.titulo} id={`sec-${i}`} data-i={i} className={s.section} aria-labelledby={`sec-${i}-t`}>
            <header className={s.sectionHead}>
              <span className={s.sectionNum} aria-hidden="true">{pad2(i + 1)}</span>
              <h2 id={`sec-${i}-t`} className={s.sectionTitle}>{sec.titulo}</h2>
              {sec.ia && iaLista && (
                <button type="button" className={s.aiBtn} onClick={redactar} disabled={redactando} aria-busy={redactando || undefined}>
                  <Icon name="spark" size={16} className={s.aiSpark} /> {redactando ? "Redactando…" : "Redactar con IA"}
                </button>
              )}
            </header>
            <div className={s.fields}>
              {sec.campos.filter((def) => !(desdeFactura && def.id === "stock_quantity")).map((def) => (
                <Campo
                  key={def.id}
                  def={def}
                  valor={form[def.id]}
                  dudoso={dudosos.includes(def.id)}
                  error={errores[def.id]}
                  resaltado={resaltados.includes(def.id)}
                  ocupado={redactando && sec.ia && [...TEXTOS_IA, ...NOMBRES_IA].includes(def.id)}
                  bloqueado={desdeFactura && def.id === "cost" ? "Sale de la factura, sin IVA. Se guarda al registrarla." : null}
                  extra={def.id === "description" ? frasePendiente({ ...form, category: tipo }) : null}
                  onChange={cambiar}
                />
              ))}
            </div>
            {sec.titulo === "Venta e inventario" && m != null && (
              <div className={s.margin} data-bajo={m < 30 || undefined}>
                <div className={s.marginTop}>
                  <span>Margen: {m} %</span>
                  <small>{m < 30 ? "Bajo para una tienda" : `Gana ${formatoPesos(ganancia)} por unidad`}</small>
                </div>
                <span className={s.marginBar} aria-hidden="true">
                  <span style={{ width: `${Math.max(0, Math.min(100, m))}%` }} />
                </span>
              </div>
            )}
          </section>
        ))}
      </main>
      <footer className={s.foot}>
        <div className={s.footInner}>
          <p className={s.footStatus} data-listo={!faltan.length || undefined}>
            {faltan.length
              ? `Falta ${faltan.map((c) => OBLIGATORIOS[c].corto).join(" y ")}`
              : <><Icon name="okCircle" size={16} /> Listo para guardar</>}
          </p>
          <button type="button" className={k.btnPrimary} disabled={ocupado} aria-busy={ocupado || undefined} onClick={guardar}>
            {ocupado ? <><Girando /> Revisando…</> : desdeFactura ? "Crear y volver a la factura" : "Guardar producto"}
          </button>
        </div>
      </footer>

      <Confirmar
        abierto={modal === "crear"}
        onCerrar={() => setModal(null)}
        titulo="¿Crear este producto?"
        icono="store"
        tono="oscuro"
        ocupado={creando}
        error={errorModal}
        confirmar={{ label: desdeFactura ? "Crear y volver" : "Crear producto", icono: "check", ocupado: "Creando…", onClick: crear }}
        volver="Seguir revisando"
      >
        <dl className={s.recap} data-en="modal">
          <div className={s.recapWide}><dt>Producto</dt><dd>{form.name}</dd></div>
          <div><dt>Precio</dt><dd>{formatoPesos(form.price)}</dd></div>
          <div><dt>Unidades</dt><dd>{desdeFactura ? "Con la factura" : form.stock_quantity || 0}</dd></div>
          {m != null && <div><dt>Margen</dt><dd>{m} %</dd></div>}
        </dl>
        <p className={s.recapNote}>
          <Icon name="eyeOff" size={18} />
          <span>Queda oculto en la tienda hasta que le ponga la foto en Productos del panel.</span>
        </p>
      </Confirmar>

      <Modal
        abierto={modal === "parecidos"}
        onCerrar={creando ? undefined : () => setModal(null)}
        titulo="Antes de crear: ¿ya existe?"
        descripcion="Encontramos productos parecidos en la tienda. Si es uno de ellos, sume las unidades y no cree un duplicado."
        icono="store"
        tono="aviso"
        pie={
          <>
            <button type="button" className={k.btnPrimary} onClick={() => { setParecidosVistos(true); crear(); }} disabled={creando} aria-busy={creando || undefined}>
              {creando ? <><Girando /> Creando…</> : "Ninguno: crear el producto nuevo"}
            </button>
            <button type="button" className={k.btnGhost} onClick={() => setModal(null)} disabled={creando}>Seguir revisando</button>
          </>
        }
      >
        {errorModal && (
          <p className={k.modalError} role="alert"><Icon name="xCircle" size={18} /><span>{errorModal}</span></p>
        )}
        <ListaParecidos lista={parecidos} onSumar={elegirParecido} />
      </Modal>

      <Confirmar
        abierto={modal === "descartar"}
        onCerrar={() => setModal(null)}
        titulo="¿Descartar este borrador?"
        descripcion={`Se borran los datos que lleva en la revisión${form.name ? ` de ${form.name}` : ""}. No se puede deshacer.`}
        peligro
        icono="alert"
        confirmar={{
          label: "Descartar borrador",
          onClick: () => {
            setModal(null);
            // El producto que venía de una línea: se vuelve a la factura, que sigue intacta.
            if (desdeFactura) volverAFactura();
            else reiniciar();
            avisar({ tono: "info", titulo: "Borrador descartado" });
          },
        }}
        volver="Seguir revisando"
      />
      {modalSesion}
    </div>
  );
}

// ── Dictado ──────────────────────────────────────────────────────────────

const ERRORES_DICTADO = {
  "not-allowed": ["El celular no dio permiso al micrófono", "Actívelo en los permisos del navegador o escriba los datos."],
  "service-not-allowed": ["El dictado no está disponible", "Este navegador no permite dictar aquí. Escriba los datos."],
  "no-speech": ["No se escuchó nada", "Acerque el celular y vuelva a tocar Dictar."],
  "audio-capture": ["No se encontró un micrófono", "Revise que el celular tenga micrófono disponible."],
  network: ["El dictado necesita internet", "Revise la señal o escriba los datos."],
};

/** Caja de texto con dictado por voz del navegador (gratis, sin IA). */
function Dictado({ texto, setTexto, onError }) {
  const [escuchando, setEscuchando] = useState(false);
  const rec = useRef(null);
  const Reconocimiento = typeof window !== "undefined" ? window.SpeechRecognition || window.webkitSpeechRecognition : null;

  useEffect(() => () => rec.current?.abort?.(), []);

  function alternar() {
    if (escuchando) {
      rec.current?.stop();
      return;
    }
    const r = new Reconocimiento();
    r.lang = "es-CO";
    r.continuous = true;
    r.interimResults = false;
    r.onresult = (e) => {
      const dicho = Array.from(e.results).slice(e.resultIndex).map((x) => x[0].transcript).join(" ").trim();
      if (dicho) setTexto((t) => (t ? `${t.trim()} ${dicho}` : dicho));
    };
    r.onend = () => setEscuchando(false);
    r.onerror = (e) => {
      setEscuchando(false);
      if (e.error === "aborted") return;
      const [titulo, detalle] = ERRORES_DICTADO[e.error] ?? ["El dictado se detuvo", "Vuelva a intentar o escriba los datos."];
      onError(titulo, detalle);
    };
    rec.current = r;
    try {
      r.start();
      setEscuchando(true);
    } catch {
      onError("No se pudo iniciar el dictado", "Vuelva a intentar en un momento.");
    }
  }

  return (
    <div className={s.sheet} data-escuchando={escuchando || undefined}>
      <textarea
        className={s.sheetText}
        rows={7}
        maxLength={4000}
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
        placeholder={Reconocimiento ? "Escriba aquí o toque Dictar" : "Escriba aquí"}
        aria-label="Datos del producto"
      />
      <div className={s.sheetBar}>
        {Reconocimiento ? (
          <button type="button" className={s.micBtn} data-on={escuchando || undefined} onClick={alternar} aria-pressed={escuchando}>
            <span className={s.micIcon}><Icon name="mic" size={20} /></span>
            {escuchando ? (
              <>
                <span className={s.wave} aria-hidden="true"><i /><i /><i /><i /></span>
                Escuchando… toque para parar
              </>
            ) : "Dictar"}
          </button>
        ) : <span />}
        <small className={s.counter} data-cerca={texto.length > 3600 || undefined}>{texto.length}/4000</small>
      </div>
    </div>
  );
}
