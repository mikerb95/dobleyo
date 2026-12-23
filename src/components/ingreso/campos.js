// Campos del formulario de revisión, por tipo de producto. El formulario es
// el mismo para lo que leyó la IA y para lo que se llena a mano.
// `ancho: "medio"`: el campo ocupa media fila desde 400 px (pares como
// altitud desde y hasta, o precio y costo).

import { DEPARTAMENTOS, PROCESOS, TIPOS_ACCESORIO, TUESTES } from "../../../server/services/ingreso/listas.js";

const opciones = (lista) => lista.map((v) => ({ value: v, label: v }));

const COMERCIO = {
  titulo: "Venta e inventario",
  campos: [
    { id: "price", label: "Precio de venta", kind: "cop", required: true, ancho: "medio" },
    { id: "cost", label: "Costo por unidad", kind: "cop", hint: "Lo que le costó cada unidad. Sirve para ver el margen.", ancho: "medio" },
    { id: "stock_quantity", label: "Unidades que ingresan", kind: "int", required: true, ancho: "medio" },
    { id: "stock_min", label: "Avisar cuando queden", kind: "int", hint: "Stock mínimo antes de la alerta.", ancho: "medio" },
  ],
};

const TEXTOS = {
  titulo: "Textos de la tienda",
  ia: true,
  campos: [
    { id: "name", label: "Nombre en la tienda", kind: "text", required: true },
    { id: "description", label: "Descripción", kind: "area" },
    { id: "name_en", label: "Nombre en inglés", kind: "text" },
    { id: "description_en", label: "Descripción en inglés", kind: "area" },
    { id: "meta_description", label: "Texto para Google", kind: "area", max: 160, hint: "Máximo 160 caracteres." },
  ],
};

export const SECCIONES = {
  cafe: [
    {
      titulo: "Origen",
      campos: [
        { id: "department", label: "Departamento", kind: "select", options: opciones(DEPARTAMENTOS), ancho: "medio" },
        { id: "municipality", label: "Municipio", kind: "text", ancho: "medio" },
        { id: "farm", label: "Finca", kind: "text" },
        { id: "producer", label: "Productor", kind: "text" },
        { id: "altitude_min", label: "Altitud desde", kind: "int", unit: "msnm", ancho: "medio" },
        { id: "altitude_max", label: "Altitud hasta", kind: "int", unit: "msnm", ancho: "medio" },
      ],
    },
    {
      titulo: "El café",
      campos: [
        { id: "variety", label: "Variedad", kind: "text", list: ["Caturra", "Castillo", "Colombia", "Típica", "Bourbon", "Pink Bourbon", "Geisha", "Sidra", "Tabi", "Pacamara"] },
        { id: "process", label: "Proceso", kind: "text", list: PROCESOS.filter((p) => p !== "Otro") },
        { id: "process_detail", label: "Detalle del proceso", kind: "text", hint: "Ej.: honey rojo, fermentación de 72 h. Sirve para redactar la descripción; no se guarda aparte." },
        { id: "roast", label: "Tueste", kind: "select", options: opciones(TUESTES) },
        { id: "sca_score", label: "Puntaje SCA", kind: "dec", unit: "pts", ancho: "medio" },
        { id: "notes_es", label: "Notas de cata", kind: "text", hint: "Separadas por comas." },
        { id: "notes_en", label: "Notas en inglés", kind: "text" },
        { id: "weight", label: "Peso de la bolsa", kind: "int", unit: "g", ancho: "medio" },
      ],
    },
    TEXTOS,
    COMERCIO,
  ],
  accesorio: [
    {
      titulo: "El accesorio",
      campos: [
        { id: "subcategory", label: "Tipo", kind: "select", options: Object.entries(TIPOS_ACCESORIO).map(([value, label]) => ({ value, label })) },
        { id: "brand", label: "Marca", kind: "text", ancho: "medio" },
        { id: "model", label: "Modelo", kind: "text", ancho: "medio" },
        { id: "material", label: "Material", kind: "text" },
        { id: "capacity", label: "Capacidad", kind: "text", hint: "Ej.: 350 ml, 3 tazas." },
        { id: "dimensions", label: "Medidas", kind: "text", hint: "Ej.: 10 x 10 x 18 cm." },
        { id: "weight", label: "Peso", kind: "int", unit: "g", ancho: "medio" },
      ],
    },
    TEXTOS,
    COMERCIO,
  ],
};

// El producto nuevo siempre queda oculto: la app no carga la foto, y sin foto
// la tienda lo mostraría roto. Se activa desde Productos en el panel.
export function formularioVacio(tipo) {
  return {
    category: tipo,
    subcategory: tipo === "accesorio" ? "otro" : "",
    stock_min: 3,
  };
}

/** El borrador de la IA trae las notas como lista; el formulario las edita como texto. */
export function aFormulario(borrador) {
  const f = { ...borrador };
  for (const k of ["notes_es", "notes_en"]) if (Array.isArray(f[k])) f[k] = f[k].join(", ");
  for (const k of Object.keys(f)) if (f[k] == null) f[k] = "";
  return f;
}

const lista = (t) => String(t ?? "").split(",").map((x) => x.trim()).filter(Boolean);

/** Lo que se envía al servidor: notas como lista, números como números. */
export function aEnvio(f) {
  const out = { ...f, notes_es: lista(f.notes_es), notes_en: lista(f.notes_en) };
  for (const k of ["price", "cost", "stock_quantity", "stock_min", "weight", "altitude_min", "altitude_max"]) {
    if (out[k] !== "" && out[k] != null) out[k] = Number(String(out[k]).replace(/[^\d]/g, ""));
  }
  if (out.sca_score !== "" && out.sca_score != null) out.sca_score = Number(String(out.sca_score).replace(",", "."));
  return out;
}

/** Margen en porcentaje, o null. Determinista: no lo calcula la IA. */
export function margen(precio, costo) {
  const p = Number(precio);
  const c = Number(costo);
  if (!(p > 0) || !(c > 0)) return null;
  return Math.round(((p - c) / p) * 100);
}

export const formatoPesos = (n) =>
  Number(n) >= 0 && n !== "" && n != null ? `$${Number(n).toLocaleString("es-CO")}` : "";
