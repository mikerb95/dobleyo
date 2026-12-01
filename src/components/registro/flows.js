// Flujos de la app de registro, descritos como pasos para el Wizard.
//
// Cada flujo devuelve { title, steps, initial, submitLabel, submit }. Los
// envíos van a los mismos endpoints de "Qué sigue" (/api/coffee/*), salvo el
// inventario inicial, que tiene el suyo (/api/coffee/opening-stock).

import {
  CLIMATE_LABELS, CONTAINERS, GRIND_SIZES, PACKAGE_SIZES, PROCESS_LABELS, REGION_LABELS,
  ROAST_LEVELS, VARIETY_LABELS, formatKg, formatNumber, todayISO, unitsLabel,
} from "@dobleyo/shared";
import { costPayload, num, postStep } from "../workflow/data.js";

const toOptions = (map) => Object.entries(map).map(([value, label]) => ({ value, label }));

const VARIETIES = toOptions(VARIETY_LABELS);
const PROCESSES = [
  { value: "HUM", label: "Lavado" },
  { value: "NAT", label: "Natural", hint: "Secado en cereza" },
  { value: "ANH", label: "Anaeróbico", hint: "Fermentado sin oxígeno" },
];
const CLIMATES = toOptions(CLIMATE_LABELS);
const REGIONS = [...toOptions(REGION_LABELS), { value: "COL", label: "Otra región" }];
const SIZES = PACKAGE_SIZES.map((p) => ({ value: p.value, label: `Bolsas de ${p.label}` }));
const CONTAINER_OPTIONS = CONTAINERS.map((c) => ({ value: c.value, label: c.label }));
const PRESENTATIONS = [
  { value: "GRANO", label: "En grano" },
  { value: "MOLIDO", label: "Molido" },
];
const YES_NO = [
  { value: "yes", label: "Sí" },
  { value: "no", label: "No" },
];

const NEW_FARM = "__new";

/** Nombre del estante elegido, o su código si no se conoce. */
const placeName = (d, code = d.location) => d.locationLabel || code;

// ── Validaciones comunes ────────────────────────────────────────────────────

const required = (field, msg) => (d) => (d[field] == null || d[field] === "" ? msg : null);

function positive(field, msg, max = 20000) {
  return (d) => {
    const n = num(d[field]);
    if (!(n > 0)) return msg;
    if (n > max) return `Revise la cantidad: ${formatNumber(n)} parece demasiado.`;
    return null;
  };
}

function wholePositive(field, msg, max = 5000) {
  return (d) => {
    const n = parseInt(d[field], 10);
    if (!(n > 0)) return msg;
    if (n > max) return `Revise la cantidad: ${n} parece demasiado.`;
    return null;
  };
}

const kgSummary = (field) => (d) => (num(d[field]) > 0 ? formatKg(num(d[field])) : "");

function slugify(text) {
  return String(text)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// ── Finca: elegir de la lista o, el admin, escribir una nueva ───────────────

function farmSteps({ allowNew }) {
  return [
    {
      id: "farm",
      field: "farm",
      kind: "choice",
      label: "Finca",
      question: "¿De qué finca es el café?",
      options: (_d, ctx) => {
        if (!ctx.farms) return null;
        const list = ctx.farms.map((f) => ({
          value: f.slug,
          label: f.name,
          hint: [f.municipality, f.altitude_min ? `${f.altitude_min} msnm` : null].filter(Boolean).join(", ") || undefined,
        }));
        return allowNew ? [...list, { value: NEW_FARM, label: "Otra finca", hint: "No está en la lista" }] : list;
      },
      validate: required("farm", "Elija la finca."),
      summary: (d, ctx) => (d.farm === NEW_FARM ? d.farmName : farmOf(d, ctx)?.name ?? ""),
    },
    {
      id: "farmName",
      field: "farmName",
      kind: "text",
      label: "Nombre de la finca",
      show: (d) => d.farm === NEW_FARM,
      question: "¿Cómo se llama la finca?",
      placeholder: "La Esperanza",
      maxLength: 80,
      validate: (d) => (String(d.farmName ?? "").trim().length < 2 ? "Escriba el nombre de la finca." : null),
      summary: () => null,
    },
    {
      id: "region",
      field: "region",
      kind: "choice",
      label: "Región",
      show: (d) => d.farm === NEW_FARM,
      question: "¿En qué departamento está?",
      options: REGIONS,
      validate: required("region", "Elija el departamento."),
    },
    {
      id: "altitude",
      field: "altitude",
      kind: "number",
      label: "Altura",
      show: (d) => d.farm === NEW_FARM,
      optional: true,
      decimals: false,
      question: "¿A qué altura está la finca?",
      hint: "En metros sobre el nivel del mar. Si no la sabe, salte la pregunta.",
      unit: "msnm",
      placeholder: "1750",
      validate: (d) => {
        if (d.altitude == null || d.altitude === "") return null;
        const n = parseInt(d.altitude, 10);
        return n >= 800 && n <= 3200 ? null : "La altura debe estar entre 800 y 3.200 metros.";
      },
    },
  ];
}

function farmOf(d, ctx) {
  return (ctx.farms ?? []).find((f) => f.slug === d.farm) ?? null;
}

/** Finca lista para el payload, sea del maestro o escrita a mano. */
function farmPayload(d, ctx) {
  if (d.farm === NEW_FARM) {
    const name = String(d.farmName).trim();
    return {
      farm: `finca-${slugify(name)}`,
      name,
      region: d.region || undefined,
      altitude: d.altitude ? parseInt(d.altitude, 10) : undefined,
    };
  }
  const f = farmOf(d, ctx);
  return {
    farm: d.farm,
    name: f?.name ?? d.farm,
    region: f?.region || undefined,
    altitude: f?.altitude_min || undefined,
  };
}

const coffeeSteps = [
  {
    id: "variety",
    field: "variety",
    kind: "choice",
    label: "Variedad",
    question: "¿Qué variedad es?",
    options: VARIETIES,
    validate: required("variety", "Elija la variedad."),
  },
  {
    id: "process",
    field: "process",
    kind: "choice",
    label: "Proceso",
    question: "¿Cómo se procesó?",
    options: PROCESSES,
    validate: required("process", "Elija el proceso."),
  },
];

const profileSteps = [
  {
    id: "aroma",
    field: "aroma",
    kind: "text",
    label: "Aroma",
    optional: true,
    question: "¿A qué huele este café?",
    hint: "Opcional. Sirve para la etiqueta.",
    placeholder: "Chocolate, panela, frutos rojos",
    maxLength: 200,
  },
  {
    id: "tasteNotes",
    field: "tasteNotes",
    kind: "text",
    label: "Notas de sabor",
    optional: true,
    multiline: true,
    question: "¿Qué notas de sabor tiene?",
    hint: "Opcional.",
    placeholder: "Chocolate amargo, mandarina, caramelo",
    maxLength: 250,
  },
];

const roastedContainerSteps = (kgOf) => [
  {
    id: "container",
    field: "container",
    kind: "choice",
    label: "Guardado en",
    question: "¿En qué está guardado el tostado?",
    options: CONTAINER_OPTIONS,
    validate: required("container", "Elija el tipo de contenedor."),
  },
  {
    id: "containerCount",
    field: "containerCount",
    kind: "number",
    label: "Contenedores",
    decimals: false,
    question: (d) => {
      const c = CONTAINERS.find((x) => x.value === d.container);
      return c ? `¿Cuántas ${c.plural.split(" ")[0]} son?` : "¿Cuántos contenedores son?";
    },
    unit: (d) => (CONTAINERS.find((x) => x.value === d.container)?.plural.split(" ")[0] ?? ""),
    quick: (d, ctx) => {
      const kg = kgOf(d, ctx);
      const c = CONTAINERS.find((x) => x.value === d.container);
      if (!(kg > 0) || !c) return [];
      const n = Math.ceil(kg / c.kg);
      return [{ label: `${n} (alcanza para ${formatKg(kg)})`, value: n }];
    },
    validate: wholePositive("containerCount", "Escriba cuántos contenedores son.", 1000),
  },
];

// ── 1. Inventario inicial ──────────────────────────────────────────────────

const NEW_PRODUCT = "__new";

/** "250 g" o "250G" → "250g", para emparejar la variante con el tamaño de bolsa. */
const sizeKey = (label) => String(label ?? "").replace(/\s+/g, "").toLowerCase();

function productOf(d, ctx) {
  return (ctx.products ?? []).find((p) => p.id === d.productId) ?? null;
}

function variantLabel(v) {
  return [v.size, v.grind].filter(Boolean).join(", ") || `Presentación ${v.id}`;
}

const STAGES = [
  { value: "green", label: "Café verde", hint: "En sacos, sin tostar", icon: "bean" },
  { value: "roasted", label: "Café tostado", hint: "En grano, todavía sin empacar", icon: "flame" },
  { value: "packaged", label: "Bolsas ya empacadas", hint: "Listas para vender", icon: "bag" },
];

export function openingFlow() {
  const is = (...stages) => (d) => stages.includes(d.stage);

  return {
    title: "Café que ya tengo",
    submitLabel: "Guardar en el inventario",
    initial: {},
    steps: [
      {
        id: "stage",
        field: "stage",
        kind: "choice",
        label: "Tipo de café",
        question: "¿Qué café tiene en bodega?",
        hint: "Registre un lote a la vez. Al terminar puede seguir con el siguiente.",
        options: STAGES,
        validate: required("stage", "Elija qué tipo de café va a registrar."),
      },
      ...farmSteps({ allowNew: true }),
      ...coffeeSteps,
      {
        id: "kg",
        field: "kg",
        kind: "number",
        label: "Cantidad",
        show: is("green", "roasted"),
        question: (d) => (d.stage === "green" ? "¿Cuántos kilos de café verde hay?" : "¿Cuántos kilos de café tostado hay?"),
        hint: "Pese en la báscula. Puede usar decimales, por ejemplo 12,5.",
        unit: "kg",
        placeholder: "60",
        validate: positive("kg", "Escriba cuántos kilos hay."),
        summary: kgSummary("kg"),
      },
      {
        id: "productId",
        field: "productId",
        kind: "choice",
        label: "Producto de la tienda",
        show: is("packaged"),
        question: "¿A qué producto de la tienda corresponden estas bolsas?",
        hint: "Las bolsas se suman a su stock y se actualiza MercadoLibre. Si no está, se crea uno nuevo.",
        options: (_d, ctx) => {
          if (!ctx.products) return null;
          return [
            ...ctx.products.map((p) => ({
              value: p.id,
              label: p.name,
              hint: [p.isActive ? null : "Inactivo", p.variants.length ? `${p.variants.length} presentaciones` : `${p.stock} en stock`]
                .filter(Boolean).join(" · "),
            })),
            { value: NEW_PRODUCT, label: "No está en la tienda", hint: "Se crea uno nuevo, inactivo hasta ponerle precio" },
          ];
        },
        onPick: () => ({ variantId: undefined }),
        validate: required("productId", "Elija el producto o la opción de crear uno nuevo."),
        summary: (d, ctx) => (d.productId === NEW_PRODUCT ? "Producto nuevo" : productOf(d, ctx)?.name ?? ""),
      },
      {
        id: "variantId",
        field: "variantId",
        kind: "choice",
        label: "Presentación",
        show: (d, ctx) => d.stage === "packaged" && (productOf(d, ctx)?.variants.length ?? 0) > 0,
        question: "¿Qué presentación es?",
        options: (d, ctx) => (productOf(d, ctx)?.variants ?? []).map((v) => ({
          value: v.id, label: variantLabel(v), hint: `${v.stock} en stock`,
        })),
        // La presentación ya dice el tamaño y si es en grano: se prellenan.
        onPick: (value, d, ctx) => {
          const v = productOf(d, ctx)?.variants.find((x) => x.id === value);
          if (!v) return {};
          const patch = {};
          const size = PACKAGE_SIZES.find((p) => p.value === sizeKey(v.size));
          if (size) patch.packageSize = size.value;
          if (v.grind) patch.presentation = /grano/i.test(v.grind) ? "GRANO" : "MOLIDO";
          return patch;
        },
        validate: required("variantId", "Elija la presentación."),
        summary: (d, ctx) => {
          const v = productOf(d, ctx)?.variants.find((x) => x.id === d.variantId);
          return v ? variantLabel(v) : "";
        },
      },
      {
        id: "packageSize",
        field: "packageSize",
        kind: "choice",
        label: "Tamaño",
        show: is("packaged"),
        question: "¿De qué tamaño son las bolsas?",
        hint: "Si tiene bolsas de dos tamaños, regístrelas por separado.",
        options: SIZES,
        validate: required("packageSize", "Elija el tamaño de las bolsas."),
      },
      {
        id: "unitCount",
        field: "unitCount",
        kind: "number",
        label: "Bolsas",
        show: is("packaged"),
        decimals: false,
        question: (d) => `¿Cuántas bolsas de ${PACKAGE_SIZES.find((p) => p.value === d.packageSize)?.label ?? ""} hay?`,
        unit: "bolsas",
        placeholder: "40",
        validate: wholePositive("unitCount", "Escriba cuántas bolsas hay."),
        summary: (d) => (parseInt(d.unitCount, 10) > 0 ? unitsLabel(parseInt(d.unitCount, 10), d.packageSize) : ""),
      },
      {
        id: "presentation",
        field: "presentation",
        kind: "choice",
        label: "Presentación",
        show: is("packaged"),
        question: "¿El café de las bolsas está en grano o molido?",
        options: PRESENTATIONS,
        validate: required("presentation", "Elija si está en grano o molido."),
      },
      {
        id: "grindSize",
        field: "grindSize",
        kind: "choice",
        label: "Molienda",
        show: (d) => d.stage === "packaged" && d.presentation === "MOLIDO",
        question: "¿Qué molienda tiene?",
        options: GRIND_SIZES.map((g) => ({ value: g.value, label: g.label, hint: g.hint })),
        validate: required("grindSize", "Elija la molienda."),
      },
      {
        id: "prelabeled",
        field: "prelabeled",
        kind: "choice",
        label: "Etiquetas",
        show: is("packaged"),
        question: "¿Las bolsas ya tienen etiqueta?",
        hint: "Si no la tienen, quedan en Pendientes para generarlas e imprimirlas.",
        options: [
          { value: "yes", label: "Sí, ya están etiquetadas" },
          { value: "no", label: "No, faltan las etiquetas" },
        ],
        validate: required("prelabeled", "Elija una opción."),
      },
      {
        id: "roastLevel",
        field: "roastLevel",
        kind: "choice",
        label: "Tueste",
        show: is("roasted", "packaged"),
        question: "¿Qué nivel de tueste tiene?",
        options: ROAST_LEVELS.map((r) => ({ value: r.value, label: r.label })),
        validate: required("roastLevel", "Elija el nivel de tueste."),
      },
      {
        id: "roastDate",
        field: "roastDate",
        kind: "date",
        label: "Fecha de tostión",
        show: is("roasted", "packaged"),
        optional: true,
        question: "¿Cuándo se tostó?",
        hint: "Sirve para saber qué tan fresco está. Si no la recuerda, salte la pregunta.",
      },
      {
        id: "greenKg",
        field: "greenKg",
        kind: "number",
        label: "Verde que se tostó",
        show: is("roasted"),
        optional: true,
        question: "¿Sabe cuántos kilos de café verde se tostaron para sacar esto?",
        hint: "Si no lo sabe, salte la pregunta: se calcula con una merma normal del 16 %.",
        unit: "kg",
        validate: (d) => {
          if (d.greenKg == null || d.greenKg === "") return null;
          const green = num(d.greenKg);
          const roasted = num(d.kg);
          if (!(green > roasted)) return `El café verde debe pesar más que el tostado (${formatKg(roasted)}).`;
          if (roasted < green * 0.6) return "Con esos pesos la merma pasaría del 40 %. Revise los kilos.";
          return null;
        },
        summary: (d) => (num(d.greenKg) > 0 ? formatKg(num(d.greenKg)) : null),
      },
      {
        id: "location",
        field: "location",
        kind: "place",
        label: "Ubicación",
        show: is("green", "roasted"),
        question: "¿Dónde está guardado?",
        state: (d) => d.stage,
        neededKg: (d) => num(d.kg),
        validate: required("location", "Elija el estante donde está guardado."),
      },
      ...roastedContainerSteps((d) => num(d.kg)).map((st) => ({ ...st, show: is("roasted") })),
      {
        id: "storageDate",
        field: "storageDate",
        kind: "date",
        label: "En bodega desde",
        show: is("green"),
        optional: true,
        question: "¿Desde cuándo está en la bodega?",
        hint: "Si no lo recuerda, salte la pregunta.",
      },
      {
        id: "harvestDate",
        field: "harvestDate",
        kind: "date",
        label: "Fecha de cosecha",
        optional: true,
        question: "¿Cuándo se cosechó?",
        hint: "Opcional. Una fecha aproximada sirve.",
      },
      {
        id: "value",
        field: "value",
        kind: "cop",
        label: "Valor del café",
        optional: true,
        question: (d) => (d.stage === "packaged" ? "¿Cuánto le costaron estas bolsas en total?" : "¿Cuánto le costó este café en total?"),
        hint: "Opcional. Con este dato se calcula el costo por kilo y el margen. No se registra como un pago de hoy.",
      },
      ...profileSteps,
    ],
    async submit(d, ctx) {
      const farm = farmPayload(d, ctx);
      const res = await postStep("/coffee/opening-stock", {
        stage: d.stage,
        farm: farm.farm,
        farmName: d.farm === NEW_FARM ? farm.name : undefined,
        region: farm.region,
        altitude: farm.altitude,
        variety: d.variety,
        process: d.process,
        kg: d.stage === "packaged" ? undefined : num(d.kg),
        location: d.location,
        storageDate: d.storageDate || undefined,
        harvestDate: d.harvestDate || undefined,
        roastLevel: d.roastLevel,
        roastDate: d.roastDate || undefined,
        greenKg: d.greenKg ? num(d.greenKg) : undefined,
        container: d.container,
        containerCount: d.containerCount ? parseInt(d.containerCount, 10) : undefined,
        packageSize: d.packageSize,
        unitCount: d.unitCount ? parseInt(d.unitCount, 10) : undefined,
        presentation: d.presentation,
        grindSize: d.presentation === "MOLIDO" ? d.grindSize : undefined,
        aroma: d.aroma?.trim() || undefined,
        tasteNotes: d.tasteNotes?.trim() || undefined,
        productId: d.stage === "packaged" && d.productId !== NEW_PRODUCT ? d.productId : undefined,
        variantId: d.stage === "packaged" && d.variantId ? d.variantId : undefined,
        prelabeled: d.stage === "packaged" ? d.prelabeled === "yes" : undefined,
        valueCop: d.value?.amount ? Number(String(d.value.amount).replace(/[^\d]/g, "")) || undefined : undefined,
      });

      const detail = res.stock
        ? `${unitsLabel(parseInt(d.unitCount, 10), d.packageSize)} se sumaron a ${res.stock.name}: ahora hay ${res.stock.after} en stock.`
        : d.stage === "packaged"
        ? `${unitsLabel(parseInt(d.unitCount, 10), d.packageSize)} de ${farm.name} quedaron en el inventario de la tienda. El producto queda inactivo hasta que le ponga precio en Inventario.`
        : `${formatKg(res.kg)} de café ${d.stage === "green" ? "verde" : "tostado"} de ${farm.name} quedaron en ${placeName(d, res.location)}.`;

      return {
        title: "Café registrado",
        detail,
        lotId: res.lotId,
        againLabel: "Registrar otro café",
        // La finca nueva ya quedó en el maestro: el siguiente lote la elige de la lista.
        keep: { stage: d.stage, farm: farm.farm },
      };
    },
  };
}

// ── 2. Llegó café de la finca ──────────────────────────────────────────────

export function harvestFlow(role) {
  const isAdmin = role === "admin";
  return {
    title: "Llegó café de la finca",
    submitLabel: "Registrar la llegada",
    initial: { harvestDate: todayISO() },
    steps: [
      ...farmSteps({ allowNew: isAdmin }),
      ...coffeeSteps,
      {
        id: "climate",
        field: "climate",
        kind: "choice",
        label: "Clima",
        question: "¿Cómo estuvo el clima en la recolección?",
        options: CLIMATES,
        validate: required("climate", "Elija el clima."),
      },
      {
        id: "harvestKg",
        field: "harvestKg",
        kind: "number",
        label: "Kilos comprados",
        show: () => isAdmin,
        optional: true,
        question: "¿Cuántos kilos le compró al caficultor?",
        hint: "Es el peso que entregó. Opcional.",
        unit: "kg",
        validate: (d) => (d.harvestKg ? positive("harvestKg", "Escriba los kilos comprados.")(d) : null),
        summary: kgSummary("harvestKg"),
      },
      {
        id: "payment",
        field: "payment",
        kind: "money",
        label: "Pago al caficultor",
        show: () => isAdmin,
        optional: true,
        question: "¿Cuánto le pagó al caficultor?",
        hint: "Opcional. Con este dato se calcula el costo de cada kilo.",
      },
      {
        id: "harvestDate",
        field: "harvestDate",
        kind: "date",
        label: "Fecha de llegada",
        question: "¿Cuándo llegó el café?",
        validate: required("harvestDate", "Elija la fecha."),
      },
      {
        id: "stored",
        field: "stored",
        kind: "choice",
        label: "Ya en bodega",
        question: "¿Ya está guardado en la bodega?",
        hint: "Si todavía no, queda en la lista de pendientes para cuando lo guarde.",
        options: YES_NO,
        validate: required("stored", "Elija una opción."),
      },
      {
        id: "greenKg",
        field: "greenKg",
        kind: "number",
        label: "Kilos en bodega",
        show: (d) => d.stored === "yes",
        question: "¿Cuántos kilos entraron a la bodega?",
        hint: (d) => (num(d.harvestKg) > 0
          ? `Se compraron ${formatKg(num(d.harvestKg))}. Lo que entra suele ser menos por secado y selección.`
          : "Pese en la báscula lo que entra."),
        unit: "kg",
        validate: positive("greenKg", "Escriba cuántos kilos entraron."),
        summary: kgSummary("greenKg"),
      },
      {
        id: "location",
        field: "location",
        kind: "place",
        label: "Ubicación",
        show: (d) => d.stored === "yes",
        question: "¿En qué estante quedó?",
        state: () => "green",
        neededKg: (d) => num(d.greenKg),
        validate: required("location", "Elija el estante."),
      },
      ...profileSteps,
    ],
    async submit(d, ctx) {
      const farm = farmPayload(d, ctx);
      const harvest = await postStep("/coffee/harvest", {
        farm: farm.farm,
        farmName: d.farm === NEW_FARM ? farm.name : undefined,
        region: farm.region,
        altitude: farm.altitude,
        variety: d.variety,
        process: d.process,
        climate: d.climate,
        aroma: d.aroma?.trim() || undefined,
        tasteNotes: d.tasteNotes?.trim() || undefined,
        recordedAt: d.harvestDate,
        ...(isAdmin && num(d.harvestKg) > 0 ? { harvestWeightKg: num(d.harvestKg) } : {}),
        ...(isAdmin ? { cost: costPayload({ amount: d.payment?.amount, method: d.payment?.method }) } : {}),
      });

      if (d.stored !== "yes") {
        return {
          title: "Llegada registrada",
          detail: `El café de ${farm.name} ya tiene código. Cuando lo guarde, regístrelo desde Pendientes.`,
          lotId: harvest.lotId,
          againLabel: "Registrar otra llegada",
        };
      }

      // La cosecha ya quedó guardada: si falla la bodega no se lanza el error,
      // porque reintentar crearía un lote repetido. Queda como pendiente.
      try {
        await postStep("/coffee/inventory-storage", {
          lotId: harvest.lotId,
          weight: num(d.greenKg),
          weightUnit: "kg",
          location: d.location,
          storageDate: d.harvestDate,
          recordedAt: d.harvestDate,
        });
      } catch (err) {
        return {
          title: "Llegada registrada, falta la bodega",
          detail: `El lote se creó, pero no se pudo guardar en el estante: ${err.message} Regístrelo desde Pendientes.`,
          lotId: harvest.lotId,
        };
      }
      return {
        title: "Café registrado y guardado",
        detail: `${formatKg(num(d.greenKg))} de ${farm.name} quedaron en ${placeName(d)}.`,
        lotId: harvest.lotId,
        againLabel: "Registrar otra llegada",
      };
    },
  };
}

// ── 3. Pasos de un lote (lo que aparece en Pendientes) ─────────────────────

const dateStep = (label, question) => ({
  id: "date",
  field: "date",
  kind: "date",
  label,
  question,
  validate: required("date", "Elija la fecha."),
});

/** Flujo del paso que pide una tarea de la bandeja, o null si no hay versión paso a paso. */
export function taskFlow(task, lot, role) {
  const isAdmin = role === "admin";
  const farm = lot.farmName;

  switch (task.kind) {
    case "store_green": {
      const bought = lot.harvestKg;
      return {
        title: "Guardar en bodega",
        submitLabel: "Ingresar a bodega",
        initial: { date: todayISO() },
        steps: [
          {
            id: "kg",
            field: "kg",
            kind: "number",
            label: "Kilos",
            question: `¿Cuántos kilos del café de ${farm} entran a la bodega?`,
            hint: bought ? `Se compraron ${formatKg(bought)}. Lo que entra suele ser menos.` : "Pese en la báscula lo que entra.",
            unit: "kg",
            validate: positive("kg", "Escriba cuántos kilos entran."),
            summary: kgSummary("kg"),
          },
          {
            id: "location",
            field: "location",
            kind: "place",
            label: "Ubicación",
            question: "¿En qué estante queda?",
            state: () => "green",
            neededKg: (d) => num(d.kg),
            validate: required("location", "Elija el estante."),
          },
          dateStep("Fecha de ingreso", "¿Cuándo entró a la bodega?"),
        ],
        async submit(d) {
          await postStep("/coffee/inventory-storage", {
            lotId: lot.lotId, weight: num(d.kg), weightUnit: "kg", location: d.location,
            storageDate: d.date, recordedAt: d.date,
          });
          return { title: "Café guardado en bodega", detail: `${formatKg(num(d.kg))} de ${farm} quedaron en ${placeName(d)}.`, lotId: lot.lotId };
        },
      };
    }

    case "send_roasting": {
      const available = lot.balance?.greenKg ?? task.facts.availableKg ?? 0;
      return {
        title: "Enviar a la maquila",
        submitLabel: "Enviar a la maquila",
        initial: { kg: String(available), date: todayISO() },
        steps: [
          {
            id: "kg",
            field: "kg",
            kind: "number",
            label: "Kilos que salen",
            question: `¿Cuántos kilos del café de ${farm} salen a tostar?`,
            hint: (d) => {
              const n = num(d.kg);
              const base = `Hay ${formatKg(available)} en bodega.`;
              return n > 0 && n < available
                ? `${base} Ojo: cada lote se envía una sola vez, lo que quede no podrá enviarse después con este código.`
                : base;
            },
            unit: "kg",
            quick: [{ label: `Todo (${formatKg(available)})`, value: available }],
            validate: (d) => {
              const n = num(d.kg);
              if (!(n > 0)) return "Escriba cuántos kilos salen.";
              if (n > available + 1e-9) return `No puede enviar más de lo que hay (${formatKg(available)}).`;
              return null;
            },
            summary: kgSummary("kg"),
          },
          dateStep("Fecha de salida", "¿Cuándo sale el café?"),
          {
            id: "cost",
            field: "cost",
            kind: "money",
            label: "Transporte",
            show: () => isAdmin,
            optional: true,
            question: "¿Cuánto costó el transporte a la tostadora?",
            hint: "Opcional.",
          },
        ],
        async submit(d) {
          await postStep("/coffee/send-roasting", {
            lotId: lot.lotId, quantitySent: num(d.kg), recordedAt: d.date,
            ...(isAdmin ? { cost: costPayload(d.cost) } : {}),
          });
          return {
            title: "Café enviado a la maquila",
            detail: `Salieron ${formatKg(num(d.kg))} de ${farm}. Cuando vuelva tostado, aparecerá en Pendientes para recibirlo.`,
            lotId: lot.lotId,
          };
        },
      };
    }

    case "receive_roast": {
      const sent = task.facts.sentKg;
      const lossOf = (d) => (num(d.kg) > 0 ? ((sent - num(d.kg)) / sent) * 100 : null);
      return {
        title: "Recibir el tostado",
        submitLabel: "Registrar recepción",
        initial: { date: todayISO(), container: "BAG-5KG" },
        steps: [
          {
            id: "kg",
            field: "kg",
            kind: "number",
            label: "Kilos tostados",
            question: `¿Cuántos kilos volvieron tostados?`,
            hint: (d) => {
              const loss = lossOf(d);
              const base = `Se enviaron ${formatKg(sent)} de café verde de ${farm}.`;
              if (loss == null) return `${base} Lo normal es que vuelva entre un 80 y un 88 %.`;
              return `${base} Merma del ${formatNumber(loss)} %${loss < 12 || loss > 20 ? ", fuera de lo normal: revise el peso." : ", normal."}`;
            },
            unit: "kg",
            placeholder: String(Math.round(sent * 0.84 * 10) / 10),
            validate: (d) => {
              const n = num(d.kg);
              if (!(n > 0)) return "Escriba cuántos kilos volvieron.";
              if (n >= sent) return `El tostado siempre pesa menos que lo enviado (${formatKg(sent)}).`;
              if (n < sent * 0.6) return "Con ese peso la merma pasa del 40 %. Revise el dato.";
              return null;
            },
            summary: kgSummary("kg"),
          },
          {
            id: "level",
            field: "level",
            kind: "choice",
            label: "Tueste",
            question: "¿Qué nivel de tueste tiene?",
            options: ROAST_LEVELS.map((r) => ({ value: r.value, label: r.label })),
            validate: required("level", "Elija el nivel de tueste."),
          },
          dateStep("Fecha de recepción", "¿Cuándo lo recibió?"),
          {
            id: "roastCost",
            field: "roastCost",
            kind: "money",
            label: "Valor de la maquila",
            show: () => isAdmin,
            optional: true,
            question: "¿Cuánto cobró la maquila?",
            hint: "Opcional.",
          },
          {
            id: "location",
            field: "location",
            kind: "place",
            label: "Ubicación",
            question: "¿En qué estante lo guarda?",
            state: () => "roasted",
            neededKg: (d) => num(d.kg),
            validate: required("location", "Elija el estante."),
          },
          ...roastedContainerSteps((d) => num(d.kg)),
        ],
        async submit(d) {
          const received = await postStep("/coffee/roast-retrieval", {
            roastingId: task.ref.roastingId, roastLevel: d.level, roastedWeight: num(d.kg), recordedAt: d.date,
            ...(isAdmin ? { cost: costPayload(d.roastCost) } : {}),
          });
          try {
            await postStep("/coffee/roasted-storage", {
              roastedId: received.roastedId, location: d.location, container: d.container,
              containerCount: parseInt(d.containerCount, 10), conditions: ["sealed", "cool", "dark"], recordedAt: d.date,
            });
          } catch (err) {
            return {
              title: "Tostado recibido, falta ubicarlo",
              detail: `La recepción quedó guardada, pero no la ubicación: ${err.message} Ubíquelo desde Pendientes.`,
              lotId: lot.lotId,
            };
          }
          const loss = lossOf(d);
          return {
            title: "Tostado recibido y guardado",
            detail: `Volvieron ${formatKg(num(d.kg))} (merma del ${formatNumber(loss)} %) y quedaron en ${placeName(d)}.`,
            lotId: lot.lotId,
          };
        },
      };
    }

    case "store_roasted": {
      const kg = task.facts.kg;
      return {
        title: "Ubicar el tostado",
        submitLabel: "Guardar ubicación",
        initial: { container: "BAG-5KG" },
        steps: [
          {
            id: "location",
            field: "location",
            kind: "place",
            label: "Ubicación",
            question: `¿En qué estante quedan los ${formatKg(kg)} tostados de ${farm}?`,
            state: () => "roasted",
            neededKg: () => kg,
            validate: required("location", "Elija el estante."),
          },
          ...roastedContainerSteps(() => kg),
        ],
        async submit(d) {
          await postStep("/coffee/roasted-storage", {
            roastedId: task.ref.roastedId, location: d.location, container: d.container,
            containerCount: parseInt(d.containerCount, 10), conditions: ["sealed", "cool", "dark"],
          });
          return { title: "Tostado ubicado", detail: `${formatKg(kg)} quedaron en ${placeName(d)}.`, lotId: lot.lotId };
        },
      };
    }

    case "pack": {
      const available = task.facts.kg ?? 0;
      const profile = lot.suggestedProfile;
      const sizeKg = (d) => PACKAGE_SIZES.find((p) => p.value === d.size)?.kg ?? 0.25;
      const maxUnits = (d) => Math.floor((available + 1e-9) / sizeKg(d));
      return {
        title: "Empacar",
        submitLabel: "Empacar",
        initial: { date: todayISO(), labels: "yes" },
        steps: [
          {
            id: "presentation",
            field: "presentation",
            kind: "choice",
            label: "Presentación",
            question: `¿El café de ${farm} se empaca en grano o molido?`,
            hint: `Hay ${formatKg(available)} de tostado listos.`,
            options: PRESENTATIONS,
            validate: required("presentation", "Elija si va en grano o molido."),
          },
          {
            id: "grind",
            field: "grind",
            kind: "choice",
            label: "Molienda",
            show: (d) => d.presentation === "MOLIDO",
            question: "¿Qué molienda?",
            options: GRIND_SIZES.map((g) => ({ value: g.value, label: g.label, hint: g.hint })),
            validate: required("grind", "Elija la molienda."),
          },
          {
            id: "size",
            field: "size",
            kind: "choice",
            label: "Tamaño",
            question: "¿De qué tamaño son las bolsas?",
            options: SIZES,
            onPick: () => ({ units: "" }),
            validate: required("size", "Elija el tamaño."),
          },
          {
            id: "units",
            field: "units",
            kind: "number",
            label: "Bolsas",
            decimals: false,
            question: "¿Cuántas bolsas empaca?",
            hint: (d) => `Alcanza para ${maxUnits(d)} ${maxUnits(d) === 1 ? "bolsa" : "bolsas"}.`,
            unit: "bolsas",
            quick: (d) => (maxUnits(d) > 0 ? [{ label: `Todas (${maxUnits(d)})`, value: maxUnits(d) }] : []),
            validate: (d) => {
              const n = parseInt(d.units, 10);
              if (!(n > 0)) return "Escriba cuántas bolsas empaca.";
              if (n > maxUnits(d)) return `Con ${formatKg(available)} alcanzan como máximo ${maxUnits(d)} bolsas.`;
              return null;
            },
            summary: (d) => (parseInt(d.units, 10) > 0 ? unitsLabel(parseInt(d.units, 10), d.size) : ""),
          },
          {
            id: "labels",
            field: "labels",
            kind: "choice",
            label: "Etiquetas",
            question: "¿Genera las etiquetas de una vez?",
            hint: "Quedan listas para imprimir desde el panel.",
            options: YES_NO,
            validate: required("labels", "Elija una opción."),
          },
          dateStep("Fecha de empaque", "¿Cuándo se empacó?"),
        ],
        async submit(d) {
          const n = parseInt(d.units, 10);
          const packed = await postStep("/coffee/packaging", {
            roastedStorageId: task.ref.roastedStorageId,
            acidity: profile?.acidity ?? 3, body: profile?.body ?? 3, balance: profile?.balance ?? 3,
            presentation: d.presentation,
            grindSize: d.presentation === "MOLIDO" ? d.grind : undefined,
            packageSize: d.size,
            unitCount: n,
            addToInventory: true,
            recordedAt: d.date,
          });
          let labelNote = "";
          let printable = false;
          if (d.labels === "yes") {
            try {
              await postStep("/labels/generate-from-lot", { lotId: packed.packagedId, quantity: n, includeQR: true });
              labelNote = ` Se generaron ${n} ${n === 1 ? "etiqueta" : "etiquetas"}.`;
              printable = true;
            } catch (err) {
              labelNote = ` Las etiquetas no se generaron (${err.message}); quedan en Pendientes.`;
            }
          }
          return {
            title: "Café empacado",
            detail: `${unitsLabel(n, d.size)} de ${farm}.${labelNote}`,
            lotId: lot.lotId,
            printLabels: printable,
          };
        },
      };
    }

    case "label": {
      const max = task.ref.quantity;
      return {
        title: "Etiquetar",
        submitLabel: "Generar etiquetas",
        initial: { qty: String(max ?? "") },
        steps: [
          {
            id: "qty",
            field: "qty",
            kind: "number",
            label: "Etiquetas",
            decimals: false,
            question: `¿Cuántas etiquetas necesita para las bolsas de ${farm}?`,
            hint: max ? `Del último empaque faltan ${max}.` : undefined,
            unit: "etiquetas",
            validate: wholePositive("qty", "Escriba cuántas etiquetas necesita.", 1000),
          },
        ],
        async submit(d) {
          const n = parseInt(d.qty, 10);
          await postStep("/labels/generate-from-lot", { lotId: task.ref.packagedId, quantity: n, includeQR: true });
          return { title: "Etiquetas generadas", detail: `${n} ${n === 1 ? "etiqueta lista" : "etiquetas listas"} para imprimir.`, lotId: lot.lotId, printLabels: true };
        },
      };
    }

    default:
      return null;
  }
}
