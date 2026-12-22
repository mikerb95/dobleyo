// App de ingreso de productos (/admin/ingreso), instalable en el celular.
//
// Recorrido: qué entra (café o accesorio) → cómo llenar la ficha (foto,
// archivo, texto o dictado, a mano) → la IA lee y llena → la persona revisa y
// corrige → si ya existe algo parecido, se ofrece sumar unidades en vez de
// crear un duplicado → se guarda.
//
// La IA hace UNA llamada por ficha (ver server/services/ingreso/lector.js).
// Nada se guarda sin que la persona lo revise y toque "Guardar".

import React, { useCallback, useEffect, useRef, useState } from "react";
import { fetchWithSession, refreshSession } from "../../lib/api.js";
import { frasePendiente } from "../../../server/services/ingreso/normalizar.js";
import Icon from "../registro/Icon.jsx";
import { reducirFoto } from "./imagen.js";
import { SECCIONES, aEnvio, aFormulario, formatoPesos, formularioVacio, margen } from "./campos.js";
import s from "./ingreso.module.css";

const BORRADOR = "dy-ingreso:borrador";
const MAX_BYTES = 4 * 1024 * 1024;
// "Redactar con IA" reescribe los textos; los nombres solo los llena si están vacíos.
const TEXTOS_IA = ["description", "description_en", "meta_description"];
const NOMBRES_IA = ["name", "name_en"];
const TIPO_LABEL = { cafe: "Café", accesorio: "Accesorio" };

class ErrorApi extends Error {}

async function llamar(path, init = {}) {
  let res;
  try {
    res = await fetchWithSession(`/api/ingreso${path}`, { ...init, headers: { Accept: "application/json", ...init.headers } });
  } catch {
    throw new ErrorApi("No hay conexión con el servidor. Revise su internet e intente de nuevo.");
  }
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  if (res.status === 401) throw new ErrorApi("Su sesión se cerró. Vuelva a ingresar; lo que lleva escrito se conserva en esta ventana.");
  if (!res.ok || json?.success !== true) throw new ErrorApi(json?.error || `El servidor respondió con un error (${res.status}).`);
  return json.data;
}

const enviarJson = (path, body) =>
  llamar(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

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

// ── Piezas ───────────────────────────────────────────────────────────────

function Barra({ titulo, subtitulo, onAtras }) {
  return (
    <header className={s.top}>
      <div className={s.topRow}>
        {onAtras ? (
          <button type="button" className={s.iconBtn} onClick={onAtras} aria-label="Atrás">
            <Icon name="back" />
          </button>
        ) : (
          <a className={s.iconBtn} href="/admin/inventario" aria-label="Ir al inventario del panel">
            <Icon name="grid" />
          </a>
        )}
        <div className={s.topTitle} data-titulo tabIndex={-1}>
          <span>{titulo}</span>
          {subtitulo && <small>{subtitulo}</small>}
        </div>
        <span className={s.iconSpacer} />
      </div>
    </header>
  );
}

function Opcion({ icon, label, hint, onClick, disabled }) {
  return (
    <button type="button" className={s.option} onClick={onClick} disabled={disabled}>
      <span className={s.optionIcon}><Icon name={icon} /></span>
      <span className={s.optionText}>
        <span className={s.optionLabel}>{label}</span>
        {hint && <span className={s.optionHint}>{hint}</span>}
      </span>
      <Icon name="chevron" size={20} className={s.chevron} />
    </button>
  );
}

function Aviso({ tono = "info", children }) {
  return (
    <div className={s.notice} data-tono={tono} role={tono === "error" ? "alert" : "status"}>
      <Icon name={tono === "info" ? "spark" : "alert"} size={20} />
      <div>{children}</div>
    </div>
  );
}

function Campo({ def, valor, dudoso, extra, onChange }) {
  const id = `f-${def.id}`;
  const comun = { id, name: def.id, value: valor ?? "", onChange: (e) => onChange(def.id, e.target.value) };
  let control;
  switch (def.kind) {
    case "area":
      control = <textarea {...comun} rows={def.id === "meta_description" ? 3 : 4} maxLength={def.max} />;
      break;
    case "select":
      control = (
        <select {...comun}>
          <option value="">Sin dato</option>
          {def.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
      break;
    case "int":
    case "cop":
      control = <input {...comun} inputMode="numeric" autoComplete="off" onChange={(e) => onChange(def.id, e.target.value.replace(/[^\d]/g, ""))} />;
      break;
    case "dec":
      control = <input {...comun} inputMode="decimal" autoComplete="off" />;
      break;
    default:
      control = (
        <>
          <input {...comun} type="text" autoComplete="off" list={def.list ? `${id}-l` : undefined} />
          {def.list && <datalist id={`${id}-l`}>{def.list.map((v) => <option key={v} value={v} />)}</datalist>}
        </>
      );
  }
  return (
    <div className={s.field} data-dudoso={dudoso || undefined}>
      <label htmlFor={id} className={s.fieldLabel}>
        {def.label}
        {def.required && <span className={s.req}> *</span>}
        {dudoso && <span className={s.badge}>Revisar</span>}
      </label>
      <div className={s.control} data-unit={def.unit || (def.kind === "cop" ? "COP" : undefined)}>
        {control}
      </div>
      {def.kind === "cop" && valor !== "" && valor != null && <small className={s.fieldHint}>{formatoPesos(valor)}</small>}
      {def.hint && def.kind !== "cop" && <small className={s.fieldHint}>{def.hint}</small>}
      {def.kind === "cop" && def.hint && (valor === "" || valor == null) && <small className={s.fieldHint}>{def.hint}</small>}
      {extra && <small className={s.fieldHint}>Al guardar se agrega al final: {extra}</small>}
      {def.max && <small className={s.counter}>{String(valor ?? "").length}/{def.max}</small>}
    </div>
  );
}

function Parecidos({ lista, onSumar, onDescartar }) {
  return (
    <section className={s.similar} aria-labelledby="parecidos-t">
      <h2 id="parecidos-t" className={s.similarTitle}>¿Ya existe en la tienda?</h2>
      <p className={s.similarHint}>Encontramos productos parecidos. Si es uno de ellos, solo sume las unidades y no cree un duplicado.</p>
      <ul className={s.similarList}>
        {lista.map((p) => (
          <li key={p.id} className={s.similarItem}>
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
            <button type="button" className={s.btnSmall} onClick={() => onSumar(p)}>Es este</button>
          </li>
        ))}
      </ul>
      <button type="button" className={s.linkBtn} onClick={onDescartar}>Ninguno, es un producto nuevo</button>
    </section>
  );
}

// ── App ──────────────────────────────────────────────────────────────────

export default function IngresoApp() {
  const sesion = useSesion();
  const [ia, recargarIa] = useEstadoIa();
  const iaLista = ia?.ia === "disponible";
  const fotos = ia?.fotos ?? null;
  const sinFotos = fotos != null && fotos.restantes <= 0;

  const inicial = useRef(typeof window !== "undefined" ? leerBorrador() : null);
  const [pantalla, setPantalla] = useState(inicial.current ? "revision" : "inicio");
  const [tipo, setTipo] = useState(inicial.current?.tipo ?? null);
  const [form, setForm] = useState(inicial.current?.form ?? {});
  const [dudosos, setDudosos] = useState(inicial.current?.dudosos ?? []);
  const [lectura, setLectura] = useState(inicial.current?.lectura ?? null); // { fuente, aviso, valido, desdeCache }
  const [parecidos, setParecidos] = useState([]);
  const [parecidosVistos, setParecidosVistos] = useState(false);
  const [reabastecer, setReabastecer] = useState(null);
  const [texto, setTexto] = useState("");
  const [vista, setVista] = useState(null); // URL de la foto mientras se lee
  const [error, setError] = useState(null);
  const [ocupado, setOcupado] = useState(false);
  const [redactando, setRedactando] = useState(false);
  const [listo, setListo] = useState(null);
  const pila = useRef([]);
  const inputFoto = useRef(null);
  const inputArchivo = useRef(null);
  const mainRef = useRef(null);

  // Borrador de la revisión: sobrevive a una recarga o a un corte de señal.
  useEffect(() => {
    try {
      if (pantalla === "revision") sessionStorage.setItem(BORRADOR, JSON.stringify({ pantalla, tipo, form, dudosos, lectura }));
      else if (pantalla === "listo" || pantalla === "inicio") sessionStorage.removeItem(BORRADOR);
    } catch { /* modo privado */ }
  }, [pantalla, tipo, form, dudosos, lectura]);

  // Cada vez que se vuelve a elegir método, el número de fotos de hoy al día.
  useEffect(() => {
    if (pantalla === "metodo") recargarIa();
  }, [pantalla, recargarIa]);

  // Al cambiar de pantalla: arriba, sin el error anterior, y el foco en el
  // título para que el lector de pantalla anuncie dónde quedó la persona.
  const primeraPantalla = useRef(true);
  useEffect(() => {
    setError(null);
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

  function reiniciar() {
    pila.current = [];
    setTipo(null);
    setForm({});
    setDudosos([]);
    setLectura(null);
    setParecidos([]);
    setParecidosVistos(false);
    setReabastecer(null);
    setTexto("");
    setListo(null);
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
    setLectura({ fuente: r.fuente, aviso: r.aviso, valido: r.valido, desdeCache: r.desdeCache });
    if (r.valido && r.borrador) {
      setForm((f) => ({ ...f, ...aFormulario(r.borrador), category: tipo }));
      setDudosos(r.dudosos ?? []);
      buscarParecidos(r.borrador);
    }
    setPantalla("revision");
  }

  async function leerArchivo(archivo) {
    if (!archivo) return;
    setError(null);
    const esPdf = archivo.type === "application/pdf";
    if (!esPdf && !archivo.type.startsWith("image/")) {
      setError("Ese archivo no se puede leer. Use una foto o un PDF.");
      return;
    }
    if (!esPdf && sinFotos) {
      setError(textoFotos(fotos));
      return;
    }
    let cuerpo = archivo;
    try {
      if (!esPdf) cuerpo = await reducirFoto(archivo);
    } catch (err) {
      setError(err.message);
      return;
    }
    if (cuerpo.size > MAX_BYTES) {
      setError("El archivo pesa más de 4 MB. Suba solo la página de la ficha o tómele una foto.");
      return;
    }
    setVista(esPdf ? null : URL.createObjectURL(cuerpo));
    ir("leyendo");
    try {
      const r = await llamar(`/leer?tipo=${tipo}`, { method: "POST", headers: { "Content-Type": cuerpo.type }, body: cuerpo });
      aplicarLectura(r);
    } catch (err) {
      pila.current.pop();
      setPantalla("metodo");
      setTimeout(() => setError(err.message), 0);
    } finally {
      setVista((v) => { if (v) URL.revokeObjectURL(v); return null; });
    }
  }

  async function leerTexto() {
    setOcupado(true);
    setError(null);
    try {
      const r = await enviarJson(`/leer?tipo=${tipo}`, { texto });
      aplicarLectura(r);
    } catch (err) {
      setError(err.message);
    } finally {
      setOcupado(false);
    }
  }

  async function redactar() {
    setRedactando(true);
    setError(null);
    try {
      const r = await enviarJson(`/leer?tipo=${tipo}`, { campos: aEnvio(form) });
      if (!r.valido || !r.borrador) throw new ErrorApi(r.aviso || "La IA no pudo redactar con esos datos.");
      // Solo los textos: los datos técnicos los dejó así la persona, y el
      // nombre que ya escribió no se toca.
      setForm((f) => {
        const n = { ...f };
        for (const k of TEXTOS_IA) if (r.borrador[k]) n[k] = r.borrador[k];
        for (const k of NOMBRES_IA) if (r.borrador[k] && !String(f[k] ?? "").trim()) n[k] = r.borrador[k];
        return n;
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setRedactando(false);
    }
  }

  async function guardar() {
    setError(null);
    if (!String(form.name ?? "").trim()) return setError("Escriba el nombre del producto.");
    if (form.price === "" || form.price == null) return setError("Escriba el precio de venta.");
    setOcupado(true);
    try {
      if (!parecidosVistos) {
        const lista = await buscarParecidos(aEnvio(form));
        if (lista.length) {
          mainRef.current?.scrollIntoView({ behavior: "smooth" });
          setError("Antes de crear el producto, revise si ya existe en la tienda (arriba).");
          return;
        }
      }
      const r = await enviarJson("/productos", aEnvio(form));
      setListo({ tipo: "creado", ...r });
      pila.current = [];
      setPantalla("listo");
    } catch (err) {
      setError(err.message);
    } finally {
      setOcupado(false);
    }
  }

  function elegirParecido(p) {
    setReabastecer({ producto: p, cantidad: form.stock_quantity || "", costo: form.cost || "" });
    ir("reabastecer");
  }

  async function confirmarReabastecer() {
    setOcupado(true);
    setError(null);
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
      setError(err.message);
    } finally {
      setOcupado(false);
    }
  }

  // ── Pantallas ──────────────────────────────────────────────────────────

  if (sesion === "cargando") {
    return <div className={s.screen}><div className={s.center}><span className={s.spinner} role="status" aria-label="Cargando" /></div></div>;
  }
  if (sesion === "error") {
    return (
      <div className={s.screen}>
        <main className={s.main}>
          <Aviso tono="error">No se pudo conectar con el servidor. Revise su internet y recargue la página.</Aviso>
        </main>
      </div>
    );
  }

  if (pantalla === "inicio") {
    return (
      <div className={s.screen}>
        <header className={s.homeTop}>
          <span className={s.brand}>DobleYo <small>Ingreso</small></span>
          <a className={s.iconBtn} href="/admin/inventario" aria-label="Ir al inventario del panel"><Icon name="grid" /></a>
        </header>
        <main className={s.main}>
          <h1 className={s.question} tabIndex={-1}>¿Qué va a ingresar a la tienda?</h1>
          <p className={s.hint}>Tómele una foto a la ficha técnica o al empaque y la IA llena el formulario. Usted revisa antes de guardar.</p>
          <div className={s.options}>
            <Opcion icon="bean" label="Café" hint="Bolsa, ficha técnica o empaque" onClick={() => elegirTipo("cafe")} />
            <Opcion icon="box" label="Accesorio" hint="Caja, ficha o foto del producto" onClick={() => elegirTipo("accesorio")} />
          </div>
          {ia && !iaLista && (
            <p className={s.footNote}>
              {ia.ia === "agotada"
                ? "Se alcanzó el tope de gasto de IA de hoy. Puede llenar los productos a mano."
                : "La lectura con IA no está configurada. Puede llenar los productos a mano."}
            </p>
          )}
          {ia?.simulada && <p className={s.footNote}>Modo de prueba: la IA responde con datos de ejemplo, sin costo.</p>}
        </main>
      </div>
    );
  }

  if (pantalla === "metodo") {
    return (
      <div className={s.screen}>
        <Barra titulo={`Nuevo: ${TIPO_LABEL[tipo]}`} onAtras={atras} />
        <main className={s.main}>
          <h1 className={s.question} tabIndex={-1}>¿Cómo quiere llenar la ficha?</h1>
          {error && <Aviso tono="error">{error}</Aviso>}
          <div className={s.options}>
            <Opcion
              icon="camera"
              label="Tomar una foto"
              hint={sinFotos ? `Ya se usaron las ${fotos.limite} fotos de hoy` : tipo === "cafe" ? "De la ficha técnica o de la bolsa" : "De la caja o del producto"}
              disabled={!iaLista || sinFotos}
              onClick={() => inputFoto.current?.click()}
            />
            <Opcion
              icon="file"
              label="Subir la ficha"
              hint={sinFotos ? "Solo PDF: las fotos de hoy ya se usaron" : "PDF o imagen que ya tiene en el celular"}
              disabled={!iaLista}
              onClick={() => inputArchivo.current?.click()}
            />
            <Opcion icon="mic" label="Escribir o dictar" hint="Cuente lo que sabe del producto" disabled={!iaLista} onClick={() => ir("texto")} />
            <Opcion icon="pencil" label="Llenar a mano" hint="Sin IA" onClick={() => { setLectura(null); ir("revision"); }} />
          </div>
          <input ref={inputFoto} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { leerArchivo(e.target.files?.[0]); e.target.value = ""; }} />
          <input ref={inputArchivo} type="file" accept={sinFotos ? "application/pdf" : "image/jpeg,image/png,image/webp,application/pdf"} hidden onChange={(e) => { leerArchivo(e.target.files?.[0]); e.target.value = ""; }} />
          {!iaLista && ia && <p className={s.footNote}>La lectura con IA no está disponible ahora; puede llenar a mano.</p>}
          {iaLista && fotos && <p className={s.footNote}>{textoFotos(fotos)}</p>}
        </main>
      </div>
    );
  }

  if (pantalla === "texto") {
    return (
      <div className={s.screen}>
        <Barra titulo={`Nuevo: ${TIPO_LABEL[tipo]}`} onAtras={atras} />
        <main className={s.main}>
          <h1 className={s.question} tabIndex={-1}>Cuéntenos del producto</h1>
          <p className={s.hint}>
            {tipo === "cafe"
              ? "Ej.: Geisha de la finca El Mirador en Pitalito, Huila, a 1.800 metros, lavado, tueste medio, notas a jazmín y durazno, bolsa de 250 g."
              : "Ej.: Molino manual Timemore C3, cuerpo de aluminio, muelas de acero, 25 g de capacidad."}
          </p>
          {error && <Aviso tono="error">{error}</Aviso>}
          <Dictado texto={texto} setTexto={setTexto} />
        </main>
        <footer className={s.foot}>
          <button type="button" className={s.btnPrimary} disabled={ocupado || texto.trim().length < 10} onClick={leerTexto}>
            {ocupado ? "Leyendo..." : "Llenar el formulario"}
          </button>
        </footer>
      </div>
    );
  }

  if (pantalla === "leyendo") {
    return (
      <div className={s.screen}>
        <Barra titulo="Leyendo la ficha" />
        <main className={s.main}>
          <div className={s.reading}>
            {vista ? <img src={vista} alt="Foto que se está leyendo" className={s.preview} /> : <span className={s.docIcon}><Icon name="file" size={40} /></span>}
            <span className={s.spinner} aria-hidden="true" />
            <p className={s.readingText} role="status">La IA está leyendo la ficha. Tarda unos segundos.</p>
          </div>
        </main>
      </div>
    );
  }

  if (pantalla === "reabastecer" && reabastecer) {
    const p = reabastecer.producto;
    const cant = Number(reabastecer.cantidad);
    const unidades = (n) => `${n} ${n === 1 ? "unidad" : "unidades"}`;
    if (p.presentaciones > 0) {
      return (
        <div className={s.screen}>
          <Barra titulo="Sumar unidades" subtitulo={p.name} onAtras={atras} />
          <main className={s.main}>
            <h1 className={s.question} tabIndex={-1}>{p.name} se vende por presentaciones</h1>
            <p className={s.hint}>
              Tiene {p.presentaciones === 1 ? "1 presentación activa" : `${p.presentaciones} presentaciones activas`} (por
              ejemplo 250&nbsp;g o 500&nbsp;g) y la tienda vende cada una por separado. Las unidades se suman a cada presentación
              desde Productos en el panel. No se creó ningún producto nuevo.
            </p>
            <div className={s.acciones}>
              <a className={s.btnPrimary} href="/admin/productos">Abrir Productos en el panel</a>
              <button type="button" className={s.btnGhost} onClick={atras}>Volver</button>
            </div>
          </main>
        </div>
      );
    }
    return (
      <div className={s.screen}>
        <Barra titulo="Sumar unidades" subtitulo={p.name} onAtras={atras} />
        <main className={s.main}>
          <h1 className={s.question} tabIndex={-1}>¿Cuántas unidades entran de {p.name}?</h1>
          <p className={s.hint}>Hoy hay {unidades(p.stock)} en el inventario. No se crea un producto nuevo.</p>
          {error && <Aviso tono="error">{error}</Aviso>}
          <div className={s.field}>
            <label className={s.fieldLabel} htmlFor="r-cant">Unidades que ingresan</label>
            <div className={s.control}>
              <input id="r-cant" inputMode="numeric" value={reabastecer.cantidad} onChange={(e) => setReabastecer((r) => ({ ...r, cantidad: e.target.value.replace(/[^\d]/g, "") }))} />
            </div>
            {cant > 0 && <small className={s.fieldHint}>Quedarán {unidades(p.stock + cant)}.</small>}
          </div>
          <div className={s.field}>
            <label className={s.fieldLabel} htmlFor="r-costo">Costo por unidad (opcional)</label>
            <div className={s.control} data-unit="COP">
              <input id="r-costo" inputMode="numeric" value={reabastecer.costo} onChange={(e) => setReabastecer((r) => ({ ...r, costo: e.target.value.replace(/[^\d]/g, "") }))} />
            </div>
            <small className={s.fieldHint}>{reabastecer.costo ? formatoPesos(reabastecer.costo) : "Si lo deja vacío, se conserva el costo actual."}</small>
          </div>
        </main>
        <footer className={s.foot}>
          <button type="button" className={s.btnPrimary} disabled={ocupado || !(cant > 0)} onClick={confirmarReabastecer}>
            {ocupado ? "Guardando..." : `Sumar ${cant > 0 ? cant : ""} ${cant === 1 ? "unidad" : "unidades"}`}
          </button>
        </footer>
      </div>
    );
  }

  if (pantalla === "listo" && listo) {
    return (
      <div className={s.screen}>
        <main className={s.main}>
          <div className={s.done}>
            <span className={s.doneIcon}><Icon name="check" size={36} /></span>
            <h1 className={s.question} tabIndex={-1}>{listo.tipo === "creado" ? "Producto creado" : "Unidades sumadas"}</h1>
            <p className={s.hint}>
              {listo.tipo === "creado"
                ? listo.isActive
                  ? `${listo.name} quedó en el inventario y ya se ve en la tienda.`
                  : `${listo.name} quedó en el inventario, oculto en la tienda. Para publicarlo, póngale la foto y actívelo en Productos del panel.`
                : `${listo.name}: el stock pasó de ${listo.antes} a ${listo.despues}.`}
            </p>
            <button type="button" className={s.btnPrimary} onClick={reiniciar}>Ingresar otro producto</button>
            {listo.tipo === "creado"
              ? <a className={s.btnGhost} href="/admin/productos">Ponerle la foto en Productos</a>
              : <a className={s.btnGhost} href="/admin/inventario">Ver el inventario</a>}
          </div>
        </main>
      </div>
    );
  }

  // Revisión (por defecto)
  const secciones = SECCIONES[tipo] ?? [];
  const m = margen(form.price, form.cost);
  return (
    <div className={s.screen}>
      <Barra titulo={`Revisar: ${TIPO_LABEL[tipo] ?? ""}`} subtitulo={lectura?.valido ? "Llenado por la IA" : null} onAtras={pila.current.length ? atras : reiniciar} />
      <main className={s.main} ref={mainRef}>
        {lectura && !lectura.valido && (
          <Aviso tono="error">
            {lectura.aviso} Puede intentar con otra foto o llenar el formulario a mano.
          </Aviso>
        )}
        {lectura?.valido && (
          <Aviso>
            {dudosos.length
              ? `La IA llenó lo que encontró. Revise ${dudosos.length === 1 ? "el campo marcado" : `los ${dudosos.length} campos marcados`} y complete precio y unidades.`
              : "La IA llenó lo que encontró en la ficha. Revise todo y complete precio y unidades."}
            {lectura.aviso ? ` ${lectura.aviso}` : ""}
          </Aviso>
        )}
        {parecidos.length > 0 && !parecidosVistos && (
          <Parecidos lista={parecidos} onSumar={elegirParecido} onDescartar={() => { setParecidosVistos(true); setError(null); }} />
        )}

        {secciones.map((sec) => (
          <section key={sec.titulo} className={s.section}>
            <div className={s.sectionHead}>
              <h2 className={s.sectionTitle}>{sec.titulo}</h2>
              {sec.ia && iaLista && (
                <button type="button" className={s.btnSmall} onClick={redactar} disabled={redactando}>
                  <Icon name="spark" size={16} /> {redactando ? "Redactando..." : "Redactar con IA"}
                </button>
              )}
            </div>
            {sec.campos.map((def) => (
              <Campo
                key={def.id}
                def={def}
                valor={form[def.id]}
                dudoso={dudosos.includes(def.id)}
                extra={def.id === "description" ? frasePendiente({ ...form, category: tipo }) : null}
                onChange={cambiar}
              />
            ))}
            {sec.titulo === "Venta e inventario" && m != null && (
              <p className={s.margin} data-bajo={m < 30 || undefined}>Margen: {m} %</p>
            )}
          </section>
        ))}
      </main>
      <footer className={s.foot}>
        {error && <p className={s.footError} role="alert">{error}</p>}
        <button type="button" className={s.btnPrimary} disabled={ocupado} onClick={guardar}>
          {ocupado ? "Guardando..." : "Guardar producto"}
        </button>
      </footer>
    </div>
  );
}

/** Caja de texto con dictado por voz del navegador (gratis, sin IA). */
function Dictado({ texto, setTexto }) {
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
    r.onerror = () => setEscuchando(false);
    rec.current = r;
    r.start();
    setEscuchando(true);
  }

  return (
    <div className={s.dictation}>
      <textarea
        className={s.bigText}
        rows={7}
        maxLength={4000}
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
        placeholder="Escriba aquí o toque el micrófono"
        aria-label="Datos del producto"
      />
      {Reconocimiento && (
        <button type="button" className={s.micBtn} data-on={escuchando || undefined} onClick={alternar} aria-pressed={escuchando}>
          <Icon name="mic" size={20} /> {escuchando ? "Escuchando... toque para parar" : "Dictar"}
        </button>
      )}
    </div>
  );
}
