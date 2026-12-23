// Factura de proveedor en la app de ingreso (/admin/ingreso).
//
// Recorrido: cómo llega la factura (XML o .zip de la factura electrónica,
// PDF, foto o a mano) → se lee (el XML sin IA y sin costo; el PDF o la foto
// con UNA llamada a la IA) → la persona decide a qué producto se suma cada
// línea (uno que ya existe, uno nuevo o "no es inventario") y cuántas
// unidades entran → confirma → la factura queda por pagar en Finanzas y las
// unidades entran al inventario con el costo SIN IVA, en una transacción.
//
// Las cuentas (costo por unidad, totales) usan las mismas funciones que el
// servidor (normalizarFactura.js): lo que se ve es lo que se guarda.
//
// El estado de la factura vive en useFactura(), que IngresoApp llama siempre:
// así sobrevive mientras la persona crea un producto nuevo desde una línea
// (la ficha de producto es la misma de siempre) y vuelve a la factura.

import React, { useEffect, useMemo, useRef, useState } from "react";
import { costoUnitario, totalesDe } from "../../../server/services/ingreso/normalizarFactura.js";
import Icon from "../registro/Icon.jsx";
import { Confirmar, Modal, useAvisos } from "../pwa/Avisos.jsx";
import { Calendario, Selector } from "../pwa/Selectores.jsx";
import { IlustracionFactura, Sello } from "../pwa/Ilustraciones.jsx";
import { reducirFoto } from "./imagen.js";
import { formatoPesos } from "./campos.js";
import {
  Barra, CheckDibujado, Cronometro, MAX_BYTES, MedidorFotos, Opcion,
  conPuntos, desplazamiento, enviarJson, llamar, pad2, unidades,
} from "./comun.jsx";
import k from "../pwa/pwa.module.css";
import s from "./ingreso.module.css";
import f from "./factura.module.css";

export const FACTURA = "dy-ingreso:factura";
export const PANTALLAS_FACTURA = ["facturaMetodo", "facturaLeyendo", "facturaRevision", "facturaLista"];

const XML = ["application/xml", "text/xml"];
const ZIP = ["application/zip", "application/x-zip-compressed"];
const IMAGENES = ["image/jpeg", "image/png", "image/webp"];
const ACEPTA = [".xml", ".zip", ".pdf", ...XML, ...ZIP, "application/pdf", ...IMAGENES].join(",");
const BUSCA = ["Proveedor", "NIT", "Número", "Fecha", "Productos", "Cantidades", "Valores", "IVA"];
// Líneas que casi nunca son inventario: se proponen como "no es inventario".
const SERVICIO = /\b(fletes?|env[ií]os?|transportes?|domicilios?|mensajer[ií]a|seguros?|servicios?)\b/i;
const IVAS = [
  { value: "0", label: "0 % (exento o excluido)" },
  { value: "5", label: "5 %" },
  { value: "19", label: "19 %" },
];
// El aviso de "faltan datos" lleva id fijo: se reemplaza al reintentar y se cierra al quedar todo listo.
const AVISO_FALTAN = "factura-faltan";
const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** Número de un campo que puede venir como texto ("2,5"); null si está vacío. */
const num = (v) => {
  if (v === "" || v == null) return null;
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : null;
};
/** Pesos enteros para mostrar en un campo (el XML puede traer centavos). */
const entero = (v) => (num(v) == null ? "" : String(Math.round(num(v))));
const pesos = (v) => (num(v) == null ? "" : formatoPesos(Math.round(num(v))));
const cantidadTexto = (n) => Number(n).toLocaleString("es-CO", { maximumFractionDigits: 3 });
const hoyISO = () => new Date().toLocaleDateString("en-CA");
const normal = (t) => String(t ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const espera = (ms) => new Promise((r) => window.setTimeout(r, ms));

/** "15 dic 2026" */
export function fechaCorta(iso) {
  const [a, m, d] = String(iso ?? "").split("-").map(Number);
  return a && m && d ? `${d} ${MESES[m - 1]} ${a}` : "";
}

/** Tipo del archivo. El celular a veces no lo dice (pasa con XML y ZIP): se mira la extensión. */
export function tipoDeArchivo(archivo) {
  const ext = String(archivo?.name ?? "").toLowerCase().split(".").pop();
  const t = String(archivo?.type ?? "").toLowerCase();
  if (ext === "xml" || XML.includes(t)) return "application/xml";
  if (ext === "zip" || ZIP.includes(t)) return "application/zip";
  if (t === "application/pdf" || ext === "pdf") return "application/pdf";
  if (t.startsWith("image/")) return t;
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  return null;
}

function textoFotosFactura(fotos) {
  if (fotos.restantes <= 0) {
    return `Ya se usaron las ${fotos.limite} fotos con IA de hoy. Puede subir el PDF o el XML de la factura, o escribirla a mano.`;
  }
  return `Fotos con IA hoy: ${fotos.restantes === 1 ? "queda" : "quedan"} ${fotos.restantes} de ${fotos.limite}.`;
}

export function leerFacturaGuardada() {
  try {
    const b = JSON.parse(sessionStorage.getItem(FACTURA) ?? "null");
    return b?.factura?.lineas ? b : null;
  } catch {
    return null;
  }
}

/** De la respuesta de /leer a la factura en revisión, con lo que se sugiere por línea. */
function facturaDeLectura(r) {
  const lineas = r.factura.lineas.map((l) => {
    const sug = r.sugerencias?.[l.id] ?? { anterior: null, candidatos: [] };
    const base = { ...l, destino: null, productId: null, auto: null, sugeridos: sug.candidatos ?? [], abierta: l.dudosa };
    if (sug.anterior) return { ...base, destino: "producto", productId: sug.anterior, auto: "anterior" };
    if (SERVICIO.test(l.descripcion) && !base.sugeridos.length) return { ...base, destino: "otro", auto: "servicio" };
    return base;
  });
  return {
    ...r.factura,
    lineas,
    fuente: r.fuente,
    desdeCache: r.desdeCache,
    aviso: r.aviso ?? null,
    yaRegistrada: r.yaRegistrada ?? null,
    proveedorConocido: r.proveedor ?? null,
  };
}

const lineaVacia = (id) => ({
  id, descripcion: "", codigo: null, cantidad: "", valorUnitario: null, subtotal: "", ivaPorcentaje: 19,
  dudosa: false, unidades: null, destino: null, productId: null, auto: null, sugeridos: [], abierta: true,
});

/** Lo que falta en una línea para poder registrarla, o null. */
function faltaEnLinea(l, producto) {
  if (!String(l.descripcion ?? "").trim()) return "Falta la descripción de la línea.";
  if (!(num(l.cantidad) > 0)) return "Falta la cantidad facturada.";
  if (num(l.subtotal) == null) return "Falta el subtotal sin IVA.";
  if (num(l.ivaPorcentaje) == null) return "Falta el IVA de la línea.";
  if (!l.destino) return "Elija a qué producto se suma o márquela como “no es inventario”.";
  if (l.destino === "producto") {
    if (!producto) return "Elija el producto.";
    if (producto.presentaciones > 0) return "Ese producto se vende por presentaciones: elija otro o márquela como “no es inventario”.";
    const u = num(l.unidades);
    if (!(Number.isInteger(u) && u >= 1)) return "Escriba cuántas unidades entran a la tienda.";
  }
  return null;
}

const ENCABEZADO = [
  { id: "proveedor", corto: "el proveedor", mensaje: "Escriba el nombre del proveedor.", falta: (v) => !String(v ?? "").trim() },
  { id: "nit", corto: "el NIT", mensaje: "Escriba el NIT del proveedor.", falta: (v) => String(v ?? "").replace(/\D/g, "").length < 5 },
  { id: "numero", corto: "el número", mensaje: "Escriba el número de la factura.", falta: (v) => !String(v ?? "").trim() },
  { id: "fecha", corto: "la fecha", mensaje: "Elija la fecha de la factura.", falta: (v) => !v },
];

/** Lo que manda el celular al registrar. */
function cuerpoDe(fac) {
  return {
    proveedor: fac.proveedor,
    nit: fac.nit,
    numero: fac.numero,
    fecha: fac.fecha,
    vencimiento: fac.vencimiento || null,
    cufe: fac.cufe ?? null,
    total: num(fac.total),
    fuente: fac.fuente,
    lineas: fac.lineas.map((l) => ({
      descripcion: l.descripcion,
      codigo: l.codigo,
      cantidad: num(l.cantidad),
      subtotal: num(l.subtotal),
      ivaPorcentaje: num(l.ivaPorcentaje),
      destino: l.destino,
      productId: l.destino === "producto" ? l.productId : null,
      unidades: l.destino === "producto" ? num(l.unidades) : null,
    })),
  };
}

/** Unidades y costo por producto (varias líneas pueden sumar al mismo). */
function porProducto(lineas, productos) {
  const grupos = new Map();
  for (const l of lineas) {
    if (l.destino !== "producto" || !l.productId) continue;
    const g = grupos.get(l.productId) ?? { id: l.productId, unidades: 0, subtotal: 0, lineas: 0 };
    g.unidades += num(l.unidades) || 0;
    g.subtotal += num(l.subtotal) || 0;
    g.lineas += 1;
    grupos.set(l.productId, g);
  }
  return [...grupos.values()].map((g) => ({
    ...g,
    name: productos.find((p) => p.id === g.id)?.name ?? "Producto",
    costo: costoUnitario(g.subtotal, g.unidades),
  }));
}

// ── Estado ───────────────────────────────────────────────────────────────

/**
 * Estado y acciones de la factura. `persistir`: guardar el borrador en la
 * pestaña (en la revisión de la factura y mientras se crea un producto de ella).
 */
export function useFactura({ pantalla, persistir, ir, pila, setPantalla, fallo, avisar, iaLista, fotos }) {
  const inicial = useRef(typeof window !== "undefined" ? leerFacturaGuardada() : null);
  const [factura, setFactura] = useState(inicial.current?.factura ?? null);
  const [productos, setProductos] = useState(inicial.current?.productos ?? []);
  const [leyendo, setLeyendo] = useState(null); // { tipo: xml | pdf | foto, vista }
  const [listo, setListo] = useState(null);
  const [linea, setLinea] = useState(null); // línea del modal abierto (elegir o crear producto)
  const [enfocar, setEnfocar] = useState(null); // línea a la que se vuelve al regresar
  const siguiente = useRef(1);

  useEffect(() => {
    try {
      if (factura && persistir) sessionStorage.setItem(FACTURA, JSON.stringify({ factura, productos }));
      else if (pantalla === "facturaLista" || pantalla === "inicio") sessionStorage.removeItem(FACTURA);
    } catch { /* modo privado */ }
  }, [factura, productos, persistir, pantalla]);

  const cambiar = (campo, valor) =>
    setFactura((x) => ({ ...x, [campo]: valor, dudosos: (x.dudosos ?? []).filter((d) => d !== campo) }));
  const cambiarLinea = (id, cambios) =>
    setFactura((x) => ({ ...x, lineas: x.lineas.map((l) => (l.id === id ? { ...l, ...cambios } : l)) }));

  function empezar() {
    setFactura(null);
    setListo(null);
    ir("facturaMetodo");
  }

  async function leer(archivo) {
    if (!archivo) return;
    const tipo = tipoDeArchivo(archivo);
    const sinIa = tipo === "application/xml" || tipo === "application/zip";
    const esPdf = tipo === "application/pdf";
    const esFoto = Boolean(tipo?.startsWith("image/"));
    if (!sinIa && !esPdf && !esFoto) {
      avisar({ tono: "error", titulo: "Ese archivo no se puede leer", texto: "Use el XML de la factura electrónica, su .zip, un PDF o una foto." });
      return;
    }
    if (!sinIa && !iaLista) {
      avisar({ tono: "aviso", titulo: "La lectura con IA no está disponible", texto: "Suba el XML de la factura electrónica, que se lee sin IA, o escríbala a mano." });
      return;
    }
    if (esFoto && fotos?.restantes <= 0) {
      avisar({ tono: "aviso", titulo: "No quedan fotos con IA hoy", texto: textoFotosFactura(fotos) });
      return;
    }
    let cuerpo = archivo;
    try {
      if (esFoto) cuerpo = await reducirFoto(archivo);
    } catch (err) {
      avisar({ tono: "error", titulo: "No se pudo preparar la foto", texto: err.message });
      return;
    }
    if (cuerpo.size > MAX_BYTES) {
      avisar({ tono: "error", titulo: "El archivo pesa más de 4 MB", texto: "Suba solo las páginas de la factura o el XML de la factura electrónica." });
      return;
    }
    const vista = esFoto ? URL.createObjectURL(cuerpo) : null;
    setLeyendo({ tipo: sinIa ? "xml" : esPdf ? "pdf" : "foto", vista });
    ir("facturaLeyendo");
    try {
      const [r] = await Promise.all([
        llamar("/leer?tipo=factura", { method: "POST", headers: { "Content-Type": esFoto ? cuerpo.type : tipo }, body: cuerpo }),
        // El XML se lee al instante: la pantalla de lectura no parpadea.
        sinIa ? espera(650) : null,
      ]);
      if (!r.valido) {
        pila.current.pop();
        setPantalla("facturaMetodo");
        avisar({ tono: "aviso", titulo: "No se pudo leer como factura", texto: r.aviso });
        return;
      }
      setProductos(r.productos ?? []);
      setFactura(facturaDeLectura(r));
      setPantalla("facturaRevision");
    } catch (err) {
      pila.current.pop();
      setPantalla("facturaMetodo");
      fallo(err, "No se pudo leer la factura");
    } finally {
      if (vista) URL.revokeObjectURL(vista);
      setLeyendo((l) => (l ? { ...l, vista: null } : l));
    }
  }

  async function aMano() {
    setFactura({
      fuente: "mano", proveedor: "", nit: "", numero: "", fecha: hoyISO(), vencimiento: "", cufe: null, total: "",
      dudosos: [], yaRegistrada: null, proveedorConocido: null, lineas: [lineaVacia(`m${siguiente.current++}`)],
    });
    ir("facturaRevision");
    try {
      setProductos(await llamar("/factura/productos"));
    } catch (err) {
      fallo(err, "No se pudo cargar la lista de productos");
    }
  }

  function cambiarCantidad(id, valor) {
    setFactura((x) => ({
      ...x,
      lineas: x.lineas.map((l) => {
        if (l.id !== id) return l;
        const nueva = num(valor);
        // Si las unidades seguían a la cantidad facturada, la siguen.
        const seguia = l.unidades == null || num(l.unidades) === num(l.cantidad);
        const unidadesNuevas = seguia ? (Number.isInteger(nueva) && nueva > 0 ? nueva : null) : l.unidades;
        return { ...l, cantidad: valor, unidades: unidadesNuevas, dudosa: false };
      }),
    }));
  }

  function agregarLinea() {
    const id = `m${siguiente.current++}`;
    setFactura((x) => ({ ...x, lineas: [...x.lineas, lineaVacia(id)] }));
    setEnfocar(id);
  }

  function quitarLinea(id) {
    const antes = factura.lineas;
    const quitada = antes.find((l) => l.id === id);
    setFactura((x) => ({ ...x, lineas: x.lineas.filter((l) => l.id !== id) }));
    avisar({
      tono: "info",
      titulo: "Línea quitada",
      texto: quitada?.descripcion || undefined,
      accion: { label: "Deshacer", icono: "undo", onClick: () => setFactura((x) => ({ ...x, lineas: antes })) },
    });
  }

  function elegir(id, producto) {
    setProductos((ps) => (ps.some((p) => p.id === producto.id) ? ps : [...ps, producto]));
    setFactura((x) => ({
      ...x,
      lineas: x.lineas.map((l) => {
        if (l.id !== id) return l;
        const c = num(l.cantidad);
        const u = l.unidades ?? (Number.isInteger(c) && c > 0 ? c : null);
        return { ...l, destino: "producto", productId: producto.id, auto: null, unidades: u };
      }),
    }));
  }

  /** Producto creado (o elegido entre los parecidos) desde la ficha de producto. */
  function vincular(id, producto) {
    elegir(id, producto);
    setEnfocar(id);
  }

  function registrada(r) {
    const nuevos = porProducto(factura.lineas, productos)
      .filter((g) => productos.find((p) => p.id === g.id)?.nuevo)
      .map((g) => g.name);
    setListo({ ...r, nuevos });
    pila.current = [];
    setPantalla("facturaLista");
  }

  function descartar() {
    setFactura(null);
    setProductos([]);
    setListo(null);
    setLinea(null);
    try { sessionStorage.removeItem(FACTURA); } catch { /* modo privado */ }
  }

  return {
    factura, productos, leyendo, listo, linea, setLinea, enfocar, setEnfocar, restaurada: inicial.current != null,
    empezar, leer, aMano, cambiar, cambiarLinea, cambiarCantidad, agregarLinea, quitarLinea, elegir, vincular, registrada, descartar,
  };
}

// ── Piezas ───────────────────────────────────────────────────────────────

function CampoFactura({ id, label, valor, onChange, dudoso, error, kind = "text", ancho, hint, opcional }) {
  const fid = `fac-${id}`;
  const describedBy = [error ? `${fid}-e` : null, hint ? `${fid}-a` : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className={s.field} data-ancho={ancho} data-dudoso={dudoso || undefined} data-error={error ? "" : undefined}>
      <div className={s.fieldTop}>
        <label htmlFor={fid} className={s.fieldLabel}>
          {label}
          {!opcional && <span className={s.req} aria-hidden="true">*</span>}
        </label>
        {dudoso && <span className={s.badge}><span className={s.badgeDot} aria-hidden="true" />Revisar</span>}
      </div>
      <div className={s.control} data-kind={kind === "text" ? undefined : kind} data-prefijo={kind === "cop" ? "$" : undefined}>
        <input
          id={fid}
          type="text"
          autoComplete="off"
          inputMode={kind === "cop" ? "numeric" : kind === "dec" ? "decimal" : undefined}
          value={kind === "cop" ? conPuntos(entero(valor)) : valor ?? ""}
          aria-invalid={error ? true : undefined}
          aria-required={opcional ? undefined : true}
          aria-describedby={describedBy}
          onChange={(e) => {
            const v = e.target.value;
            onChange(kind === "cop" ? v.replace(/[^\d]/g, "") : kind === "dec" ? v.replace(/[^\d.,]/g, "") : v);
          }}
        />
      </div>
      {error && <p id={`${fid}-e`} className={s.fieldError}><Icon name="xCircle" size={16} />{error}</p>}
      {hint && <div className={s.fieldFoot}><small id={`${fid}-a`} className={s.fieldHint}>{hint}</small></div>}
    </div>
  );
}

function CampoFecha({ id, label, valor, onChange, max, vacio, error, dudoso, opcional, hint }) {
  const [abierto, setAbierto] = useState(false);
  const fid = `fac-${id}`;
  return (
    <div className={s.field} data-ancho="medio" data-dudoso={dudoso || undefined} data-error={error ? "" : undefined}>
      <div className={s.fieldTop}>
        <span id={`${fid}-l`} className={s.fieldLabel}>
          {label}
          {!opcional && <span className={s.req} aria-hidden="true">*</span>}
        </span>
        {dudoso && <span className={s.badge}><span className={s.badgeDot} aria-hidden="true" />Revisar</span>}
      </div>
      <button
        id={fid}
        type="button"
        className={k.selectBtn}
        data-vacio={!valor || undefined}
        data-invalido={error ? "" : undefined}
        data-dudoso={dudoso || undefined}
        aria-haspopup="dialog"
        aria-labelledby={`${fid}-l ${fid}-v`}
        aria-describedby={error ? `${fid}-e` : hint ? `${fid}-a` : undefined}
        aria-invalid={error ? true : undefined}
        onClick={() => setAbierto(true)}
      >
        <span id={`${fid}-v`} className={k.selectValue}>{valor ? fechaCorta(valor) : vacio}</span>
        <Icon name="calendar" size={20} className={k.selectChevron} />
      </button>
      {error && <p id={`${fid}-e`} className={s.fieldError}><Icon name="xCircle" size={16} />{error}</p>}
      {hint && !error && <div className={s.fieldFoot}><small id={`${fid}-a`} className={s.fieldHint}>{hint}</small></div>}
      <Calendario
        abierto={abierto}
        onCerrar={() => setAbierto(false)}
        value={valor}
        max={max}
        titulo={label}
        onElegir={(iso) => {
          onChange(iso);
          setAbierto(false);
        }}
      />
    </div>
  );
}

const metaDe = (p) =>
  [
    p.presentaciones > 0 ? "se vende por presentaciones" : `${p.stock} en inventario`,
    p.nuevo ? "recién creado" : null,
    p.isActive === false ? "oculto" : null,
  ].filter(Boolean).join(" · ");

const iconoDe = (p) => (p.category === "cafe" || p.origin || p.variety ? "bean" : "box");

function Linea({ l, n, productos, previas, enOtras, error, acciones }) {
  const producto = l.destino === "producto" ? productos.find((p) => p.id === l.productId) ?? null : null;
  const cantidad = num(l.cantidad);
  const subtotal = num(l.subtotal);
  const iva = num(l.ivaPorcentaje);
  const vu = cantidad > 0 && subtotal != null ? subtotal / cantidad : null;
  const u = num(l.unidades);
  const unidadesOk = Number.isInteger(u) && u >= 1;
  const costo = unidadesOk ? costoUnitario(subtotal, u) : null;
  const sugeridos = l.sugeridos.map((id) => productos.find((p) => p.id === id)).filter(Boolean);
  const setU = (v) => acciones.cambiarLinea(l.id, { unidades: v === "" || v == null ? null : Math.max(0, Math.round(Number(v))) });
  const estado = error ? "falta" : !l.destino ? "pendiente" : l.destino === "otro" ? "otro" : "ok";
  const errorId = `linea-${l.id}-e`;
  const opcionesIva = iva != null && !IVAS.some((o) => Number(o.value) === iva) ? [...IVAS, { value: String(iva), label: `${iva} %` }] : IVAS;
  const base = producto ? producto.stock + previas : 0;

  return (
    <article
      id={`linea-${l.id}`}
      className={f.line}
      data-estado={estado}
      data-dudosa={l.dudosa || undefined}
      aria-labelledby={`linea-${l.id}-t`}
      aria-describedby={error ? errorId : undefined}
    >
      <header className={f.lineHead}>
        <span className={f.lineNum} aria-hidden="true">{pad2(n)}</span>
        <div className={f.lineTitle}>
          <h3 id={`linea-${l.id}-t`}>{l.descripcion || `Línea ${n}`}</h3>
          <p>
            {[
              l.codigo,
              cantidad != null ? `${cantidadTexto(cantidad)} × ${vu != null ? formatoPesos(Math.round(vu)) : "sin valor"}` : "Sin cantidad",
              iva != null ? `IVA ${iva}\u00a0%` : null,
            ].filter(Boolean).join(" · ")}
          </p>
        </div>
        <div className={f.lineMoney}>
          <strong>{subtotal != null ? pesos(subtotal) : "Sin valor"}</strong>
          <small>sin IVA</small>
        </div>
      </header>

      {l.dudosa && (
        <p className={f.doubt}>
          <span className={s.badgeDot} aria-hidden="true" />
          <span>La lectura de esta línea quedó en duda. Compare con la factura.</span>
          {!l.abierta && (
            <button type="button" className={f.doubtBtn} onClick={() => acciones.cambiarLinea(l.id, { abierta: true })}>Revisar</button>
          )}
        </p>
      )}

      {l.destino === "producto" && producto && (
        <>
          <div className={f.pick}>
            <span className={f.pickIcon} aria-hidden="true"><Icon name={iconoDe(producto)} size={20} /></span>
            <div className={f.pickText}>
              <small>{l.auto === "anterior" ? "Igual que en la factura anterior" : "Se suma a"}</small>
              <strong>{producto.name}</strong>
              <span>{metaDe(producto)}</span>
            </div>
            <button type="button" className={k.btnSmall} onClick={() => acciones.buscar(l.id)}>Cambiar</button>
          </div>
          {producto.presentaciones > 0 ? (
            <p className={f.warn}>
              <Icon name="layers" size={18} />
              <span>
                {producto.name} se vende por presentaciones (250&nbsp;g, 500&nbsp;g…): sus unidades se suman a cada presentación en Productos
                del panel. Elija otro producto o marque la línea como “no es inventario”.
              </span>
            </p>
          ) : (
            <>
              <div className={f.units}>
                <label htmlFor={`u-${l.id}`} className={s.fieldLabel}>Unidades que entran a la tienda</label>
                <div className={f.stepper}>
                  <button type="button" className={s.stepBtn} onClick={() => setU(Math.max(0, (u || 0) - 1))} disabled={!(u > 0)} aria-label="Quitar una unidad">
                    <Icon name="minus" size={20} />
                  </button>
                  <input
                    id={`u-${l.id}`}
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="0"
                    value={l.unidades ?? ""}
                    aria-invalid={error && !unidadesOk ? true : undefined}
                    aria-describedby={`u-${l.id}-a`}
                    onChange={(e) => setU(e.target.value.replace(/[^\d]/g, ""))}
                  />
                  <button type="button" className={s.stepBtn} onClick={() => setU((u || 0) + 1)} aria-label="Agregar una unidad">
                    <Icon name="plus" size={20} />
                  </button>
                </div>
                <small id={`u-${l.id}-a`} className={s.fieldHint}>
                  {cantidad != null && u !== cantidad
                    ? `La factura dice ${cantidadTexto(cantidad)}. Si vienen en cajas o paquetes, escriba las unidades que se venden.`
                    : "Las de la factura. Si vienen en cajas o paquetes, escriba las unidades que se venden."}
                </small>
              </div>
              <div className={f.calc} aria-live="polite">
                <div>
                  <small>Costo por unidad sin IVA</small>
                  <strong>{costo != null ? formatoPesos(costo) : "…"}</strong>
                  {producto.cost != null && costo != null && producto.cost !== costo && <em>Antes {formatoPesos(producto.cost)}</em>}
                </div>
                <div>
                  <small>Inventario</small>
                  <strong className={f.calcJump}>
                    {base} <Icon name="arrowRight" size={16} /> <b>{unidadesOk ? base + u : "…"}</b>
                  </strong>
                </div>
              </div>
              {enOtras > 0 && (
                <p className={f.memo}>
                  <Icon name="info" size={16} />
                  Este producto está en {enOtras + 1} líneas: las unidades se suman y el costo queda como el promedio sin IVA.
                </p>
              )}
            </>
          )}
        </>
      )}

      {l.destino === "otro" && (
        <div className={f.other}>
          <span className={f.pickIcon} aria-hidden="true"><Icon name="receipt" size={20} /></span>
          <div className={f.pickText}>
            <small>{l.auto === "servicio" ? "Sugerido" : "Esta línea"}</small>
            <strong>No es inventario</strong>
            <span>Queda en la factura de compra, sin sumar unidades.</span>
          </div>
          <button type="button" className={k.btnSmall} onClick={() => acciones.cambiarLinea(l.id, { destino: null, auto: null })}>Cambiar</button>
        </div>
      )}

      {!l.destino && (
        <div className={f.decide}>
          <p className={f.decideTitle}>¿A qué producto se suma?</p>
          {sugeridos.length > 0 && (
            <ul className={f.options} aria-label="Productos parecidos">
              {sugeridos.map((p) => (
                <li key={p.id}>
                  <button type="button" className={f.option} disabled={p.presentaciones > 0} onClick={() => acciones.elegir(l.id, p)}>
                    <span className={f.pickIcon} aria-hidden="true"><Icon name={iconoDe(p)} size={18} /></span>
                    <span className={f.optionText}>
                      <strong>{p.name}</strong>
                      <small>{metaDe(p)}</small>
                    </span>
                    {p.presentaciones > 0 ? null : <span className={f.optionGo}>Es este</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className={f.choices}>
            <button type="button" className={f.choice} onClick={() => acciones.buscar(l.id)}>
              <Icon name="search" size={18} /> {sugeridos.length ? "Otro producto" : "Elegir producto"}
            </button>
            <button type="button" className={f.choice} onClick={() => acciones.nuevo(l.id)}>
              <Icon name="plus" size={18} /> Producto nuevo
            </button>
            <button type="button" className={f.choice} onClick={() => acciones.cambiarLinea(l.id, { destino: "otro", auto: null })}>
              <Icon name="receipt" size={18} /> No es inventario
            </button>
          </div>
        </div>
      )}

      {error && <p id={errorId} className={s.fieldError}><Icon name="xCircle" size={16} />{error}</p>}

      {l.abierta ? (
        <div className={f.edit}>
          <div className={s.fields}>
            <CampoFactura
              id={`${l.id}-descripcion`}
              label="Descripción"
              valor={l.descripcion}
              onChange={(v) => acciones.cambiarLinea(l.id, { descripcion: v, dudosa: false })}
            />
            <CampoFactura id={`${l.id}-cantidad`} label="Cantidad facturada" kind="dec" ancho="medio" valor={l.cantidad} onChange={(v) => acciones.cambiarCantidad(l.id, v)} />
            <CampoFactura
              id={`${l.id}-subtotal`}
              label="Subtotal sin IVA"
              kind="cop"
              ancho="medio"
              valor={l.subtotal}
              onChange={(v) => acciones.cambiarLinea(l.id, { subtotal: v, dudosa: false })}
            />
            <div className={s.field} data-ancho="medio">
              <div className={s.fieldTop}>
                <span id={`iva-${l.id}-l`} className={s.fieldLabel}>IVA<span className={s.req} aria-hidden="true">*</span></span>
              </div>
              <Selector
                id={`iva-${l.id}`}
                etiquetaId={`iva-${l.id}-l`}
                etiqueta="IVA de la línea"
                value={iva == null ? "" : String(iva)}
                opciones={opcionesIva}
                onChange={(v) => acciones.cambiarLinea(l.id, { ivaPorcentaje: v === "" ? null : Number(v), dudosa: false })}
              />
            </div>
          </div>
          <div className={f.editFoot}>
            {l.dudosa && (
              <button type="button" className={k.btnSmall} onClick={() => acciones.cambiarLinea(l.id, { dudosa: false })}>
                <Icon name="check" size={16} /> Está bien así
              </button>
            )}
            <button type="button" className={k.btnQuiet} onClick={() => acciones.cambiarLinea(l.id, { abierta: false })}>Cerrar</button>
            <button type="button" className={f.remove} onClick={() => acciones.quitarLinea(l.id)}>
              <Icon name="trash" size={16} /> Quitar línea
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className={f.editToggle} aria-expanded="false" onClick={() => acciones.cambiarLinea(l.id, { abierta: true })}>
          <Icon name="pencil" size={16} /> Corregir datos de la línea
        </button>
      )}
    </article>
  );
}

/** Hoja para elegir el producto de una línea, con buscador. */
function ElegirProducto({ abierto, onCerrar, productos, sugeridos, actual, onElegir, onNuevo }) {
  const [filtro, setFiltro] = useState("");
  useEffect(() => {
    if (!abierto) setFiltro("");
  }, [abierto]);
  const lista = useMemo(() => {
    const q = normal(filtro);
    const base = q ? productos.filter((p) => normal([p.name, p.brand, p.origin, p.variety].join(" ")).includes(q)) : productos;
    const primero = new Set(sugeridos);
    return [...base].sort((a, b) => Number(primero.has(b.id)) - Number(primero.has(a.id)));
  }, [filtro, productos, sugeridos]);

  return (
    <Modal abierto={abierto} onCerrar={onCerrar} titulo="¿A qué producto se suma?" variante="hoja" className={k.sheetList}>
      <div className={k.search}>
        <Icon name="search" size={18} />
        <input
          type="text"
          enterKeyHint="search"
          autoComplete="off"
          placeholder="Buscar producto"
          aria-label="Buscar producto"
          value={filtro}
          onChange={(e) => setFiltro(e.target.value)}
        />
        {filtro && (
          <button type="button" className={k.searchClear} onClick={() => setFiltro("")} aria-label="Borrar la búsqueda">
            <Icon name="close" size={16} />
          </button>
        )}
      </div>
      <ul className={f.pickList}>
        {lista.map((p, i) => (
          <li key={p.id}>
            <button
              type="button"
              className={f.pickItem}
              disabled={p.presentaciones > 0}
              aria-current={p.id === actual ? "true" : undefined}
              data-autofocus={i === 0 ? "" : undefined}
              onClick={() => onElegir(p)}
            >
              <span className={f.pickIcon} aria-hidden="true"><Icon name={iconoDe(p)} size={18} /></span>
              <span className={f.optionText}>
                <strong>{p.name}</strong>
                <small>{metaDe(p)}</small>
              </span>
              {sugeridos.includes(p.id) && <span className={f.tag}>Parecido</span>}
              {p.id === actual && <Icon name="check" size={18} className={f.pickCheck} />}
            </button>
          </li>
        ))}
        {lista.length === 0 && <li className={k.optionEmpty}>Nada coincide con “{filtro}”.</li>}
      </ul>
      <button type="button" className={f.pickNew} onClick={onNuevo}>
        <Icon name="plus" size={18} /> No está en la lista: crear producto nuevo
      </button>
    </Modal>
  );
}

/** Tarjeta de arriba de la revisión: cómo se leyó la factura. */
function ResumenFactura({ fac }) {
  const n = fac.lineas.length;
  if (fac.fuente === "mano") {
    return (
      <div className={s.summary} data-tono="mano">
        <span className={s.summaryIcon}><Icon name="pencil" size={22} /></span>
        <div className={s.summaryText}>
          <p className={s.summaryTitle}>Factura a mano</p>
          <p>Escriba los datos del proveedor y agregue una línea por producto, con su subtotal sin IVA.</p>
        </div>
      </div>
    );
  }
  const xml = fac.fuente === "xml";
  const dudosas = fac.lineas.filter((l) => l.dudosa).length + (fac.dudosos?.length ?? 0);
  return (
    <div className={`${s.summary} tex-host`} data-tono="ia">
      <span className="tex tex--grain-dark" aria-hidden="true" />
      <span className="tex tex--weave" aria-hidden="true" />
      <span className={s.summaryIcon}><Icon name={xml ? "receipt" : "spark"} size={22} /></span>
      <div className={s.summaryText}>
        <p className={s.summaryTitle}>
          {xml ? `Factura electrónica: ${n} ${n === 1 ? "línea" : "líneas"}` : `La IA leyó ${n} ${n === 1 ? "línea" : "líneas"}`}
        </p>
        <p>
          {xml
            ? "Los datos vienen exactos del XML, sin IA y sin costo. Decida a qué producto se suma cada línea."
            : dudosas
              ? `Revise ${dudosas === 1 ? "el dato marcado" : `los ${dudosas} datos marcados`} y decida a qué producto se suma cada línea.`
              : "Compare con la factura y decida a qué producto se suma cada línea."}
          {fac.recortada ? " La factura trae más de 80 líneas: se leyeron las primeras 80." : ""}
          {fac.aviso ? ` ${fac.aviso}` : ""}
        </p>
        {fac.desdeCache && <p className={s.summaryNote}><Icon name="refresh" size={14} /> Esta factura ya se había leído: no se volvió a cobrar.</p>}
      </div>
    </div>
  );
}

// ── Pantallas ────────────────────────────────────────────────────────────

/**
 * Pantallas de la factura. `modal`/`setModal` son los de IngresoApp (uno a
 * la vez en toda la app); los de aquí empiezan por "f".
 */
export function PantallaFactura({ pantalla, fac, ia, fotos, atras, pilaVacia, avisar, modal, setModal, onNuevoProducto, onInicio, modalSesion }) {
  const iaLista = ia?.ia === "disponible";
  const sinFotos = fotos != null && fotos.restantes <= 0;
  const inputFoto = useRef(null);
  const inputArchivo = useRef(null);
  const [arrastrando, setArrastrando] = useState(false);
  const [errores, setErrores] = useState({});
  const [guardando, setGuardando] = useState(false);
  const [errorModal, setErrorModal] = useState(null);
  const factura = fac.factura;
  const { setEnfocar } = fac;
  const { cerrar } = useAvisos();

  // Al volver de crear un producto (o al agregar una línea): a esa línea.
  // Va después del scroll arriba que hace IngresoApp al cambiar de pantalla.
  useEffect(() => {
    if (pantalla !== "facturaRevision" || !fac.enfocar) return undefined;
    const t = window.setTimeout(() => {
      document.getElementById(`linea-${fac.enfocar}`)?.scrollIntoView({ behavior: desplazamiento(), block: "center" });
      setEnfocar(null);
    }, 80);
    return () => window.clearTimeout(t);
  }, [pantalla, fac.enfocar, setEnfocar]);

  // Lo marcado se desmarca al corregirlo; resuelto todo, se va el aviso de "faltan datos".
  useEffect(() => {
    if (!factura || !Object.keys(errores).length) return;
    const n = { ...errores };
    for (const c of ENCABEZADO) if (n[c.id] && !c.falta(factura[c.id])) delete n[c.id];
    for (const l of factura.lineas) {
      if (n[l.id] && !faltaEnLinea(l, fac.productos.find((p) => p.id === l.productId))) delete n[l.id];
    }
    // Una línea quitada tampoco queda marcada.
    for (const id of Object.keys(n)) if (!ENCABEZADO.some((c) => c.id === id) && !factura.lineas.some((l) => l.id === id)) delete n[id];
    if (Object.keys(n).length === Object.keys(errores).length) return;
    setErrores(n);
    if (!Object.keys(n).length) cerrar(AVISO_FALTAN);
  }, [factura, fac.productos, errores, cerrar]);

  if (pantalla === "facturaMetodo") {
    const arrastre = {
      onDragOver: (e) => {
        e.preventDefault();
        setArrastrando(true);
      },
      onDragLeave: () => setArrastrando(false),
      onDrop: (e) => {
        e.preventDefault();
        setArrastrando(false);
        fac.leer(e.dataTransfer.files?.[0]);
      },
    };
    return (
      <div className={s.screen}>
        <Barra titulo="Factura de proveedor" subtitulo="Paso 1: la factura" onAtras={atras} />
        <main className={s.main}>
          <h1 className={s.question} tabIndex={-1}>¿Cómo tiene la factura?</h1>
          <p className={s.hint}>La factura electrónica (el XML o el .zip que llegó al correo) se lee sin IA y sin costo. Si es de papel, tómele una foto.</p>

          <button
            type="button"
            className={`${s.camera} ${f.upload} tex-host`}
            data-arrastrando={arrastrando || undefined}
            onClick={() => inputArchivo.current?.click()}
            {...arrastre}
          >
            <span className="tex tex--grain-dark" aria-hidden="true" />
            <span className="tex tex--weave" aria-hidden="true" />
            <span className={s.cameraArt} aria-hidden="true"><IlustracionFactura /></span>
            <span className={s.cameraText}>
              <span className={s.cameraLabel}><Icon name="upload" size={22} /> Subir la factura</span>
              <span className={s.cameraHint}>XML o .zip de la factura electrónica, PDF o imagen</span>
              <span className={f.free}><Icon name="check" size={14} /> El XML no gasta IA</span>
            </span>
            <span className={f.uploadDesk} aria-hidden="true">o arrástrela aquí</span>
          </button>

          <div className={s.rows}>
            <Opcion
              icon="camera"
              label="Tomar una foto"
              hint={!iaLista ? "La lectura con IA no está disponible ahora" : sinFotos ? `Ya se usaron las ${fotos.limite} fotos de hoy` : "Factura de papel. La IA la lee una vez"}
              disabled={!iaLista || sinFotos}
              onClick={() => inputFoto.current?.click()}
            />
            <Opcion icon="pencil" label="Escribirla a mano" hint="Sin IA: el proveedor y una línea por producto" onClick={fac.aMano} />
          </div>

          <input ref={inputFoto} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { fac.leer(e.target.files?.[0]); e.target.value = ""; }} />
          <input ref={inputArchivo} type="file" accept={ACEPTA} hidden onChange={(e) => { fac.leer(e.target.files?.[0]); e.target.value = ""; }} />

          {iaLista && fotos && (
            <div className={s.photos}>
              <p className={s.photosText}>{textoFotosFactura(fotos)}</p>
              <MedidorFotos fotos={fotos} />
            </div>
          )}
        </main>
        {modalSesion}
      </div>
    );
  }

  if (pantalla === "facturaLeyendo") {
    const xml = fac.leyendo?.tipo === "xml";
    return (
      <div className={s.screen}>
        <Barra titulo="Leyendo la factura" subtitulo={xml ? "Factura electrónica" : "Con IA"} />
        <main className={`${s.main} ${s.reading}`}>
          <div className={s.scan} aria-hidden="true">
            {fac.leyendo?.vista ? <img src={fac.leyendo.vista} alt="" className={s.scanImg} /> : <span className={s.scanArt}><IlustracionFactura /></span>}
            <span className={s.scanBeam} />
            <span className={s.scanCorners} />
          </div>
          <p className={s.readingTitle} role="status">
            {xml ? "Leyendo la factura electrónica. Sin IA y sin costo." : "La IA está leyendo la factura. Tarda unos segundos."}
          </p>
          <div className={s.lookFor} aria-hidden="true" style={{ "--n": BUSCA.length }}>
            <span className={s.lookForLabel}>Busca</span>
            {BUSCA.map((b, i) => <span key={b} className={s.lookChip} style={{ "--i": i }}>{b}</span>)}
          </div>
          <p className={s.readingFoot} aria-hidden="true"><Cronometro /> · {xml ? "Datos exactos del XML" : "Una sola lectura por factura"}</p>
        </main>
      </div>
    );
  }

  if (pantalla === "facturaLista" && fac.listo) {
    const r = fac.listo;
    const hoy = new Date().toLocaleDateString("es-CO", { day: "2-digit", month: "short", year: "numeric" }).replace(/\./g, "").toUpperCase();
    const total = r.productos.reduce((t, p) => t + p.unidades, 0);
    return (
      <div className={s.screen}>
        <Barra titulo="Factura registrada" />
        <main className={`${s.main} ${s.done}`}>
          <div className={`${s.ticket} tex-host`}>
            <span className="tex tex--grain" aria-hidden="true" />
            <Sello className={s.ticketStamp} centro="REGISTRADA" pie={hoy} />
            <CheckDibujado />
            <h1 className={s.doneTitle} tabIndex={-1}>Factura registrada</h1>
            <p className={s.doneName}>{r.proveedor.nombre}</p>
            <dl className={s.recap}>
              <div><dt>En Finanzas</dt><dd>{r.numero}</dd></div>
              <div><dt>Total</dt><dd>{pesos(r.total)}</dd></div>
              <div><dt>Vence</dt><dd>{fechaCorta(r.vencimiento)}</dd></div>
            </dl>
            {r.productos.length > 0 && (
              <ul className={f.doneList} aria-label="Inventario">
                {r.productos.map((p) => (
                  <li key={p.id}>
                    <span className={f.doneListName}>{p.name}</span>
                    <span className={f.doneJump}>
                      {p.antes} <Icon name="arrowRight" size={14} /> <strong>{p.despues}</strong>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className={s.doneText}>
              {r.productos.length
                ? `Entraron ${unidades(total)} a ${r.productos.length === 1 ? "un producto" : `${r.productos.length} productos`}, con el costo sin IVA. `
                : "Ninguna línea sumó al inventario. "}
              La factura {r.numeroProveedor} quedó por pagar en Finanzas{r.proveedor.nuevo ? " y el proveedor quedó creado" : ""}.
            </p>
          </div>
          {r.nuevos.length > 0 && (
            <ol className={s.next} aria-label="Lo que sigue">
              <li><span>1</span>{r.nuevos.length === 1 ? `Ponerle la foto a ${r.nuevos[0]} en Productos del panel.` : `Ponerles la foto a los ${r.nuevos.length} productos nuevos en Productos del panel.`}</li>
              <li><span>2</span>Activar{r.nuevos.length === 1 ? "lo" : "los"} para que se vea{r.nuevos.length === 1 ? "" : "n"} en la tienda.</li>
            </ol>
          )}
        </main>
        <footer className={s.foot}>
          <div className={`${s.footInner} ${s.footStack}`}>
            <button type="button" className={k.btnPrimary} onClick={fac.empezar}><Icon name="receipt" size={20} /> Ingresar otra factura</button>
            <a className={k.btnGhost} href="/admin/finanzas">Ver en Finanzas</a>
          </div>
        </footer>
      </div>
    );
  }

  if (!factura) return null;

  // ── Revisión ──
  const productos = fac.productos;
  const productoDe = (l) => (l.destino === "producto" ? productos.find((p) => p.id === l.productId) ?? null : null);
  const lineaModal = factura.lineas.find((l) => l.id === fac.linea) ?? null;
  const calc = totalesDe(factura.lineas.map((l) => ({ subtotal: num(l.subtotal), ivaPorcentaje: num(l.ivaPorcentaje) })));
  const totalFactura = num(factura.total);
  const diferencia = totalFactura != null ? Math.round(totalFactura - calc.total) : null;
  const cuadra = diferencia == null || Math.abs(diferencia) <= Math.max(100, (totalFactura || 0) * 0.005);
  const faltanEnc = ENCABEZADO.filter((c) => c.falta(factura[c.id]));
  const pendientes = factura.lineas.filter((l) => faltaEnLinea(l, productoDe(l)));
  const sinDecidir = factura.lineas.filter((l) => !l.destino).length;
  const grupos = porProducto(factura.lineas, productos);
  const otras = factura.lineas.filter((l) => l.destino === "otro").length;
  const vence = factura.vencimiento || factura.fecha;

  const acciones = {
    cambiarLinea: fac.cambiarLinea,
    cambiarCantidad: fac.cambiarCantidad,
    quitarLinea: fac.quitarLinea,
    elegir: fac.elegir,
    buscar: (id) => { fac.setLinea(id); setModal("fProducto"); },
    nuevo: (id) => { fac.setLinea(id); setModal("fNuevo"); },
  };

  function intentar() {
    const e = {};
    for (const c of faltanEnc) e[c.id] = c.mensaje;
    for (const l of pendientes) e[l.id] = faltaEnLinea(l, productoDe(l));
    setErrores(e);
    const claves = Object.keys(e);
    if (claves.length) {
      const lineasMal = pendientes.length;
      avisar({
        id: AVISO_FALTAN,
        tono: "error",
        titulo: claves.length === 1 ? "Falta un dato para registrar" : `Faltan ${claves.length} datos para registrar`,
        texto: lineasMal && faltanEnc.length
          ? `Complete ${faltanEnc.map((c) => c.corto).join(", ")} y ${lineasMal === 1 ? "una línea" : `${lineasMal} líneas`}. Están marcados.`
          : lineasMal
            ? `${lineasMal === 1 ? "Una línea necesita" : `${lineasMal} líneas necesitan`} su decisión o un dato. Están marcadas.`
            : `Complete ${faltanEnc.map((c) => c.corto).join(", ")}. Está marcado arriba.`,
      });
      const primero = faltanEnc.length ? document.getElementById(`fac-${faltanEnc[0].id}`) : document.getElementById(`linea-${pendientes[0].id}`);
      primero?.scrollIntoView({ behavior: desplazamiento(), block: "center" });
      if (faltanEnc.length) primero?.focus({ preventScroll: true });
      return;
    }
    cerrar(AVISO_FALTAN);
    setErrorModal(null);
    setModal("fRegistrar");
  }

  async function registrar() {
    setGuardando(true);
    setErrorModal(null);
    try {
      const r = await enviarJson("/factura", cuerpoDe(factura));
      setModal(null);
      fac.registrada(r);
    } catch (err) {
      if (err?.sesion) setModal("sesion");
      else setErrorModal(err.message);
    } finally {
      setGuardando(false);
    }
  }

  const volver = pilaVacia ? () => setModal("fDescartar") : atras;
  const estadoPie = factura.yaRegistrada
    ? "Esta factura ya está registrada"
    : faltanEnc.length
      ? `Falta ${faltanEnc.map((c) => c.corto).join(", ")}`
      : sinDecidir
        ? (sinDecidir === 1 ? "Queda 1 línea por decidir" : `Quedan ${sinDecidir} líneas por decidir`)
        : pendientes.length
          ? `${pendientes.length === 1 ? "1 línea necesita" : `${pendientes.length} líneas necesitan`} un dato`
          : null;

  return (
    <div className={s.screen}>
      <Barra
        titulo="Revisar la factura"
        subtitulo={factura.fuente === "xml" ? <><Icon name="receipt" size={12} /> Factura electrónica</> : factura.fuente === "mano" ? "A mano" : <><Icon name="spark" size={12} /> Leída por la IA</>}
        onAtras={volver}
      />
      <main className={`${s.main} ${s.review}`}>
        <ResumenFactura fac={factura} />

        {factura.yaRegistrada && (
          <div className={s.summary} data-tono="error" role="alert">
            <span className={s.summaryIcon}><Icon name="alert" size={22} /></span>
            <div className={s.summaryText}>
              <p className={s.summaryTitle}>Esta factura ya está registrada</p>
              <p>
                Se guardó como {factura.yaRegistrada.numero}
                {factura.yaRegistrada.fecha ? ` (factura del ${fechaCorta(factura.yaRegistrada.fecha)})` : ""}. Registrarla otra vez sumaría dos
                veces las mismas unidades, así que no se puede.
              </p>
              <div className={s.summaryActions}>
                <a className={k.btnSmall} href="/admin/finanzas">Ver en Finanzas</a>
                <button type="button" className={k.btnQuiet} onClick={pilaVacia ? () => setModal("fDescartar") : atras}>Leer otra factura</button>
              </div>
            </div>
          </div>
        )}

        <section id="fac-enc" className={s.section} aria-labelledby="fac-enc-t">
          <header className={s.sectionHead}>
            <span className={s.sectionNum} aria-hidden="true">01</span>
            <h2 id="fac-enc-t" className={s.sectionTitle}>Proveedor y factura</h2>
          </header>
          <div className={s.fields}>
            <CampoFactura id="proveedor" label="Proveedor" valor={factura.proveedor} dudoso={factura.dudosos?.includes("proveedor")} error={errores.proveedor} onChange={(v) => fac.cambiar("proveedor", v)} />
            <CampoFactura id="nit" label="NIT" ancho="medio" valor={factura.nit} dudoso={factura.dudosos?.includes("nit")} error={errores.nit} onChange={(v) => fac.cambiar("nit", v)} hint="Con o sin dígito de verificación." />
            <CampoFactura id="numero" label="Número" ancho="medio" valor={factura.numero} dudoso={factura.dudosos?.includes("numero")} error={errores.numero} onChange={(v) => fac.cambiar("numero", v)} hint="Con su prefijo, como FE-1042." />
            <CampoFecha id="fecha" label="Fecha" valor={factura.fecha} max={hoyISO()} vacio="Elegir" dudoso={factura.dudosos?.includes("fecha")} error={errores.fecha} onChange={(v) => fac.cambiar("fecha", v)} />
            <CampoFecha id="vencimiento" label="Vence" valor={factura.vencimiento} vacio="De contado" opcional dudoso={factura.dudosos?.includes("vencimiento")} onChange={(v) => fac.cambiar("vencimiento", v)} hint={factura.vencimiento ? null : "Sin fecha: vence el mismo día."} />
            <CampoFactura id="total" label="Total a pagar" kind="cop" valor={factura.total} opcional dudoso={factura.dudosos?.includes("total")} onChange={(v) => fac.cambiar("total", v)} hint="Con IVA, como dice la factura. Es lo que queda por pagar." />
          </div>
          <p className={f.supplier} data-conocido={factura.proveedorConocido ? "" : undefined}>
            <Icon name={factura.proveedorConocido ? "okCircle" : "info"} size={16} />
            {factura.proveedorConocido
              ? `Proveedor ya registrado: ${factura.proveedorConocido.nombre}${factura.proveedorConocido.nombre.endsWith(".") ? "" : "."}`
              : "Si el NIT no está registrado, el proveedor se crea al registrar la factura."}
          </p>
        </section>

        <section className={f.lines} aria-labelledby="fac-lin-t">
          <header className={f.linesHead}>
            <span className={s.sectionNum} aria-hidden="true">02</span>
            <h2 id="fac-lin-t" className={s.sectionTitle}>Productos de la factura</h2>
            <span className={f.linesCount}>{factura.lineas.length - sinDecidir}/{factura.lineas.length} decididas</span>
          </header>
          {factura.lineas.map((l, i) => {
            const previas = l.destino === "producto"
              ? factura.lineas.slice(0, i).filter((x) => x.destino === "producto" && x.productId === l.productId).reduce((t, x) => t + (num(x.unidades) || 0), 0)
              : 0;
            const enOtras = l.destino === "producto" ? factura.lineas.filter((x) => x !== l && x.destino === "producto" && x.productId === l.productId).length : 0;
            return <Linea key={l.id} l={l} n={i + 1} productos={productos} previas={previas} enOtras={enOtras} error={errores[l.id]} acciones={acciones} />;
          })}
          <button type="button" className={f.addLine} onClick={fac.agregarLinea}>
            <Icon name="plus" size={18} /> Agregar una línea
          </button>
        </section>

        <section className={f.totals} aria-labelledby="fac-tot-t">
          <header className={s.sectionHead}>
            <span className={s.sectionNum} aria-hidden="true">03</span>
            <h2 id="fac-tot-t" className={s.sectionTitle}>Totales</h2>
          </header>
          <dl className={f.totalsList}>
            <div><dt>Subtotal de las líneas</dt><dd>{pesos(calc.subtotal)}</dd></div>
            <div><dt>IVA</dt><dd>{pesos(calc.iva)}</dd></div>
            <div data-fuerte=""><dt>Total de las líneas</dt><dd>{pesos(calc.total)}</dd></div>
            {totalFactura != null && <div><dt>Total de la factura</dt><dd>{pesos(totalFactura)}</dd></div>}
          </dl>
          {totalFactura != null && (cuadra ? (
            <p className={s.noteOk}><Icon name="okCircle" size={18} /> Las líneas cuadran con el total de la factura.</p>
          ) : (
            <p className={f.warn}>
              <Icon name="alert" size={18} />
              <span>
                Difieren en {pesos(Math.abs(diferencia))}. Revise cantidades, subtotales o el IVA. También puede deberse a descuentos,
                retenciones o cargos fuera de las líneas. Por pagar queda el total de la factura.
              </span>
            </p>
          ))}
          <p className={f.memo}><Icon name="info" size={16} /> El costo de cada producto se guarda sin IVA.</p>
        </section>
      </main>
      <footer className={s.foot}>
        <div className={s.footInner}>
          <p className={s.footStatus} data-listo={!estadoPie || undefined}>
            {estadoPie ?? <><Icon name="okCircle" size={16} /> Listo para registrar</>}
          </p>
          <button type="button" className={k.btnPrimary} disabled={Boolean(factura.yaRegistrada)} onClick={intentar}>
            <Icon name="receipt" size={20} /> Registrar factura
          </button>
        </div>
      </footer>

      <ElegirProducto
        abierto={modal === "fProducto"}
        onCerrar={() => setModal(null)}
        productos={productos}
        sugeridos={lineaModal?.sugeridos ?? []}
        actual={lineaModal?.productId}
        onElegir={(p) => {
          fac.elegir(lineaModal.id, p);
          setModal(null);
        }}
        onNuevo={() => setModal("fNuevo")}
      />

      <Modal
        abierto={modal === "fNuevo"}
        onCerrar={() => setModal(null)}
        titulo="Producto nuevo"
        descripcion="Se abre la ficha con el nombre y el costo de esta línea. Usted pone el precio de venta. Queda oculto en la tienda hasta ponerle la foto."
        icono="plus"
        tono="info"
      >
        {lineaModal && <p className={f.modalLine}><Icon name="receipt" size={16} /> {lineaModal.descripcion}</p>}
        <div className={s.rows}>
          <Opcion icon="bean" label="Café" hint="Bolsa de café para la tienda" onClick={() => { setModal(null); onNuevoProducto(lineaModal, "cafe"); }} />
          <Opcion icon="box" label="Accesorio" hint="Filtros, molinos, prensas y demás" onClick={() => { setModal(null); onNuevoProducto(lineaModal, "accesorio"); }} />
        </div>
      </Modal>

      <Confirmar
        abierto={modal === "fRegistrar"}
        onCerrar={() => setModal(null)}
        titulo="¿Registrar esta factura?"
        icono="receipt"
        tono="oscuro"
        ocupado={guardando}
        error={errorModal}
        confirmar={{ label: "Registrar factura", icono: "check", ocupado: "Registrando…", onClick: registrar }}
        volver="Seguir revisando"
      >
        <dl className={s.recap} data-en="modal">
          <div className={s.recapWide}>
            <dt>Proveedor</dt>
            <dd>{factura.proveedor}</dd>
            <p className={f.recapSub}>Factura {factura.numero}</p>
          </div>
          <div><dt>Total</dt><dd>{pesos(totalFactura ?? calc.total)}</dd></div>
          <div><dt>Vence</dt><dd>{fechaCorta(vence)}</dd></div>
          <div><dt>Líneas</dt><dd>{factura.lineas.length}</dd></div>
        </dl>
        {grupos.length > 0 && (
          <ul className={f.sumList} aria-label="Lo que entra al inventario">
            {grupos.map((g) => (
              <li key={g.id}>
                <span>{g.name}</span>
                <strong>+{g.unidades}</strong>
                <small>{formatoPesos(g.costo)} c/u</small>
              </li>
            ))}
          </ul>
        )}
        {otras > 0 && <p className={f.sumOther}>{otras === 1 ? "1 línea" : `${otras} líneas`} sin inventario (fletes, servicios y demás).</p>}
        <p className={s.recapNote}>
          <Icon name="info" size={18} />
          <span>El costo de cada producto se guarda sin IVA. La factura queda por pagar en Finanzas.</span>
        </p>
      </Confirmar>

      <Confirmar
        abierto={modal === "fDescartar"}
        onCerrar={() => setModal(null)}
        titulo="¿Descartar esta factura?"
        descripcion="Se borra lo que lleva en la revisión. No se registra nada en Finanzas ni en el inventario. Los productos nuevos que ya creó siguen ocultos en Productos."
        peligro
        icono="alert"
        confirmar={{
          label: "Descartar factura",
          onClick: () => {
            setModal(null);
            onInicio();
            avisar({ tono: "info", titulo: "Factura descartada" });
          },
        }}
        volver="Seguir revisando"
      />
      {modalSesion}
    </div>
  );
}
