// Motor del asistente: una pregunta por pantalla.
//
// Cada flujo (inventario inicial, cosecha, tostión...) se describe como una
// lista de pasos y este componente se encarga del resto: progreso, botón
// atrás (también el del celular), validación, "Saltar" en lo opcional, un
// resumen final donde se puede corregir cualquier respuesta, el guardado y
// la pantalla de cierre.
//
// Todo aviso es de la app: errores de guardado en un aviso con "Reintentar",
// sesión vencida en un modal, fechas en un calendario propio (nada de
// alert(), confirm() ni el selector de fecha del navegador).
//
// Forma de un paso:
//   id         clave única
//   field      dato que llena (data[field]); los pasos "custom" pueden llenar varios
//   kind       'choice' | 'number' | 'date' | 'place' | 'text' | 'money' (pesos y forma de pago) | 'cop' (solo pesos)
//   label      nombre corto para el resumen
//   question   (data, ctx) => texto de la pregunta
//   hint       (data, ctx) => ayuda debajo de la pregunta (opcional)
//   show       (data, ctx) => si el paso aplica (opcional)
//   optional   muestra "Saltar"
//   validate   (data, ctx) => mensaje de error o null
//   summary    (data, ctx) => texto del resumen (por defecto el valor)
//   options    choice: (data, ctx) => [{ value, label, hint, icon }]
//   unit, quick, placeholder, decimals  number: unidad, atajos [{label, value}], ejemplo
//   state      place: (data) => 'green' | 'roasted'
//   neededKg   place: (data) => kg que se van a guardar
//   onPick     choice: (value, data, ctx) => cambios extra al elegir

import React, { useEffect, useImperativeHandle, useMemo, useRef, useState, forwardRef } from "react";
import { formatKg, todayISO } from "@dobleyo/shared";
import { num, useLocations } from "../workflow/data.js";
import { Girando, Modal, useAvisos } from "../pwa/Avisos.jsx";
import { Calendario, fechaLarga } from "../pwa/Selectores.jsx";
import { Sello } from "../pwa/Ilustraciones.jsx";
import k from "../pwa/pwa.module.css";
import Icon from "./Icon.jsx";
import s from "./registro.module.css";

const resolve = (v, data, ctx) => (typeof v === "function" ? v(data, ctx) : v);

function storageKey(flowKey) {
  return `dy-registro:${flowKey}`;
}

function loadDraft(flowKey) {
  try {
    const raw = sessionStorage.getItem(storageKey(flowKey));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

const LOGIN = `/admin/login?redirect=${encodeURIComponent("/admin/registrar")}`;

const Wizard = forwardRef(function Wizard(
  { flowKey, title, steps, ctx, initial, submitLabel = "Guardar", onSubmit, onExit, onDoneHome },
  ref
) {
  const { avisar, cerrar } = useAvisos();
  const draft = useMemo(() => loadDraft(flowKey), [flowKey]);
  const [data, setData] = useState(() => ({ ...initial, ...(draft?.data ?? {}) }));
  const [pos, setPos] = useState(() => draft?.pos ?? 0);
  const [error, setError] = useState(null);
  const [sesionPerdida, setSesionPerdida] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [returnToSummary, setReturnToSummary] = useState(false);
  const mainRef = useRef(null);

  const visible = steps.filter((st) => !st.show || st.show(data, ctx));
  const total = visible.length + 1; // + resumen
  const atSummary = pos >= visible.length;
  const step = atSummary ? null : visible[pos];

  // Guarda el borrador: si se recarga la página o se va la señal, no se
  // pierde lo respondido mientras no se cierre la pestaña.
  useEffect(() => {
    if (result) return;
    try {
      sessionStorage.setItem(storageKey(flowKey), JSON.stringify({ data, pos }));
    } catch { /* modo privado */ }
  }, [data, pos, flowKey, result]);

  // Se retomó un registro a medias: se avisa y se ofrece empezar de cero.
  useEffect(() => {
    if (!(draft?.pos > 0)) return undefined;
    cerrar(`avance-${flowKey}`);
    const id = avisar({
      id: `retomar-${flowKey}`,
      tono: "info",
      titulo: "Retomamos donde iba",
      texto: "Sus respuestas anteriores siguen aquí.",
      accion: {
        label: "Empezar de cero",
        icono: "undo",
        onClick: () => {
          try { sessionStorage.removeItem(storageKey(flowKey)); } catch { /* modo privado */ }
          setData({ ...initial });
          setReturnToSummary(false);
          setPos(0);
        },
      },
    });
    return () => cerrar(id);
    // Solo al abrir el flujo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setError(null);
    mainRef.current?.scrollTo?.({ top: 0 });
    window.scrollTo({ top: 0 });
  }, [pos]);

  // En el cierre, el foco va al título para que el lector de pantalla lo anuncie.
  useEffect(() => {
    if (!result) return undefined;
    const id = requestAnimationFrame(() => mainRef.current?.querySelector("h1")?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(id);
  }, [result]);

  const set = (patch) => {
    setError(null);
    setData((d) => ({ ...d, ...patch }));
  };

  function goNext(nextData = data) {
    const list = steps.filter((st) => !st.show || st.show(nextData, ctx));
    const current = list[pos];
    const msg = current?.validate?.(nextData, ctx);
    if (msg) {
      setError(msg);
      return;
    }
    if (returnToSummary) {
      // Un cambio puede abrir preguntas nuevas (p. ej. de verde a tostado):
      // antes de volver al resumen se pasa por la primera que falte.
      const pending = list.findIndex((st) => st.validate?.(nextData, ctx));
      if (pending >= 0) {
        setPos(pending);
        return;
      }
      setReturnToSummary(false);
      setPos(list.length);
      return;
    }
    setPos((p) => Math.min(p + 1, list.length));
  }

  function skip() {
    if (!step) return;
    const cleared = { ...data, [step.field]: undefined, ...(step.onSkip?.(data) ?? {}) };
    setData(cleared);
    if (returnToSummary) {
      setReturnToSummary(false);
      setPos(visible.length);
      return;
    }
    setPos((p) => p + 1);
  }

  function back() {
    if (result) return false;
    if (pos === 0) return false;
    setReturnToSummary(false);
    setPos((p) => Math.max(0, p - 1));
    return true;
  }

  // El contenedor pregunta si hay un paso anterior antes de cerrar el flujo
  // (botón atrás del celular).
  useImperativeHandle(ref, () => ({ back, isDone: () => !!result }));

  /** Cerrar a mitad de camino: el borrador queda y se le dice a la persona. */
  function salir() {
    if (!result && pos > 0) {
      avisar({
        id: `avance-${flowKey}`,
        tono: "info",
        titulo: "Su avance quedó guardado",
        texto: "Cuando vuelva a abrir este registro, sigue donde iba.",
      });
    }
    onExit();
  }

  function edit(stepId) {
    const idx = visible.findIndex((st) => st.id === stepId);
    if (idx < 0) return;
    setReturnToSummary(true);
    setPos(idx);
  }

  async function save() {
    const pending = visible.findIndex((st) => st.validate?.(data, ctx));
    if (pending >= 0) {
      setReturnToSummary(true);
      setPos(pending);
      return;
    }
    setBusy(true);
    setError(null);
    cerrar("guardar");
    try {
      const res = await onSubmit(data);
      try { sessionStorage.removeItem(storageKey(flowKey)); } catch { /* modo privado */ }
      setResult(res);
    } catch (err) {
      const auth = !!err.detail?.auth;
      if (auth) {
        setSesionPerdida(true);
      } else {
        avisar({
          id: "guardar",
          tono: "error",
          titulo: "No se pudo guardar",
          texto: err.message || "Revise la conexión e intente de nuevo.",
          accion: { label: "Reintentar", icono: "refresh", onClick: save },
        });
      }
    } finally {
      setBusy(false);
    }
  }

  function again() {
    setData({ ...initial, ...(result?.keep ?? {}) });
    setResult(null);
    setPos(0);
  }

  if (result) {
    const hoy = new Date().toLocaleDateString("es-CO", { day: "2-digit", month: "short", year: "numeric" }).replace(/\./g, "").toUpperCase();
    return (
      <div className={s.screen}>
        <TopBar title={title} onClose={onDoneHome} />
        <main className={`${s.main} ${s.doneMain}`} ref={mainRef}>
          <div className={`${s.ticket} ${s.done} tex-host`}>
            <span className="tex tex--grain" aria-hidden="true" />
            <Sello className={s.doneStamp} centro="REGISTRADO" pie={hoy} />
            <CheckDibujado />
            <h1 className={s.doneTitle} tabIndex={-1}>{result.title}</h1>
            {result.detail && <p className={s.doneText}>{result.detail}</p>}
            {result.lotId && (
              <p className={s.lotCode}>
                <small>Código del lote</small>
                <strong>{result.lotId}</strong>
              </p>
            )}
          </div>
          {result.extra && <div className={s.doneExtra}>{result.extra}</div>}
        </main>
        <footer className={s.foot}>
          <div className={`${s.footInner} ${s.footStack}`}>
            {result.againLabel && (
              <button type="button" className={k.btnPrimary} onClick={again}>
                <Icon name="plus" size={20} /> {result.againLabel}
              </button>
            )}
            <button type="button" className={result.againLabel ? k.btnGhost : k.btnPrimary} onClick={onDoneHome}>
              Volver al inicio
            </button>
          </div>
        </footer>
      </div>
    );
  }

  const progress = Math.round(((pos + (atSummary ? 1 : 0)) / total) * 100);
  const elegido = step && data[step.field] != null && data[step.field] !== "";

  return (
    <div className={s.screen}>
      <TopBar
        title={title}
        onBack={() => (back() ? null : salir())}
        onClose={salir}
        progress={progress}
        stepLabel={atSummary ? "Revisar y guardar" : `Paso ${pos + 1} de ${total}`}
      />
      <main className={s.main} ref={mainRef}>
        {atSummary ? (
          <Summary steps={visible} data={data} ctx={ctx} onEdit={edit} />
        ) : (
          <StepView key={step.id} step={step} data={data} ctx={ctx} set={set} next={goNext} error={error} />
        )}
      </main>
      <footer className={s.foot}>
        <div className={s.footInner}>
          {atSummary ? (
            <button type="button" className={k.btnPrimary} onClick={save} disabled={busy} aria-busy={busy || undefined}>
              {busy ? <><Girando /> Guardando…</> : <><Icon name="check" size={20} /> {submitLabel}</>}
            </button>
          ) : step.kind === "choice" || step.kind === "place" ? (
            step.optional ? (
              <button type="button" className={k.btnGhost} onClick={skip}>Saltar esta pregunta</button>
            ) : elegido ? (
              <button type="button" className={k.btnPrimary} onClick={() => goNext()}>
                Siguiente <Icon name="arrowRight" size={20} />
              </button>
            ) : (
              <p className={s.footHint}><Icon name="info" size={16} /> Toque una opción para seguir</p>
            )
          ) : (
            <div className={s.footRow}>
              {step.optional && (
                <button type="button" className={k.btnGhost} onClick={skip}>Saltar</button>
              )}
              <button type="button" className={k.btnPrimary} onClick={() => goNext()}>
                Siguiente <Icon name="arrowRight" size={20} />
              </button>
            </div>
          )}
        </div>
      </footer>

      <Modal
        abierto={sesionPerdida}
        onCerrar={() => setSesionPerdida(false)}
        titulo="Su sesión se cerró"
        descripcion="Vuelva a ingresar con su cuenta. Lo que lleva respondido se conserva en esta ventana."
        icono="lock"
        tono="aviso"
        pie={
          <>
            <a className={k.btnPrimary} href={LOGIN} data-autofocus="">Ingresar de nuevo</a>
            <button type="button" className={k.btnGhost} onClick={() => setSesionPerdida(false)}>Ahora no</button>
          </>
        }
      />
    </div>
  );
});

export default Wizard;

export function TopBar({ title, onBack, onClose, progress, stepLabel }) {
  return (
    <header className={k.top}>
      <div className={k.topRow}>
        {onBack ? (
          <button type="button" className={k.iconBtn} onClick={onBack} aria-label="Atrás">
            <Icon name="back" />
          </button>
        ) : <span className={k.iconSpacer} />}
        <div className={k.topTitle}>
          <span>{title}</span>
          {stepLabel && <small>{stepLabel}</small>}
        </div>
        {onClose ? (
          <button type="button" className={k.iconBtn} onClick={onClose} aria-label="Cerrar">
            <Icon name="close" />
          </button>
        ) : <span className={k.iconSpacer} />}
      </div>
      {progress != null && (
        <div className={s.progressWrap}>
          <div
            className={s.progress}
            role="progressbar"
            aria-label="Avance del registro"
            aria-valuenow={progress}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <span style={{ width: `${progress}%` }} />
          </div>
        </div>
      )}
    </header>
  );
}

/** Marca de verificación que se dibuja al entrar. */
function CheckDibujado() {
  return (
    <svg className={s.check} viewBox="0 0 52 52" aria-hidden="true" focusable="false">
      <circle cx="26" cy="26" r="23" />
      <path d="M15 27l7.5 7.5L38 18.5" />
    </svg>
  );
}

// ── Una pregunta ────────────────────────────────────────────────────────────

function StepView({ step, data, ctx, set, next, error }) {
  const question = resolve(step.question, data, ctx);
  const hint = resolve(step.hint, data, ctx);
  const id = `q-${step.id}`;

  return (
    <section className={s.step} aria-labelledby={id}>
      <h1 className={s.question} id={id}>{question}</h1>
      {hint && <p className={s.hint}>{hint}</p>}
      {step.kind === "choice" && <ChoiceAnswer step={step} data={data} ctx={ctx} set={set} next={next} />}
      {step.kind === "number" && <NumberAnswer step={step} data={data} ctx={ctx} set={set} next={next} labelledBy={id} error={error} />}
      {step.kind === "date" && <DateAnswer step={step} data={data} set={set} next={next} question={question} />}
      {step.kind === "place" && <PlaceAnswer step={step} data={data} set={set} next={next} />}
      {step.kind === "text" && <TextAnswer step={step} data={data} ctx={ctx} set={set} labelledBy={id} error={error} />}
      {(step.kind === "money" || step.kind === "cop") && <MoneyAnswer step={step} data={data} set={set} labelledBy={id} error={error} />}
      {error && (
        <p className={s.stepError} role="alert" id={`${id}-error`}>
          <Icon name="alert" size={18} /> <span>{error}</span>
        </p>
      )}
    </section>
  );
}

/** Opción grande: tarjeta con ícono, texto y una marca redonda que se llena. */
function Opcion({ on, icon, label, hint, onClick, disabled, children }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      className={s.option}
      data-on={on || undefined}
      disabled={disabled}
      onClick={onClick}
    >
      {icon && <span className={s.optionIcon}><Icon name={icon} size={24} /></span>}
      <span className={s.optionText}>
        <span className={s.optionLabel}>{label}</span>
        {hint && <span className={s.optionHint}>{hint}</span>}
        {children}
      </span>
      <span className={s.optionMark} aria-hidden="true">
        {on && <Icon name="check" size={15} />}
      </span>
    </button>
  );
}

function Cargando({ n = 3 }) {
  return (
    <div className={s.options} aria-busy="true">
      {Array.from({ length: n }, (_, i) => <div key={i} className={s.skeleton} style={{ "--i": i }} />)}
    </div>
  );
}

function ChoiceAnswer({ step, data, ctx, set, next }) {
  const options = resolve(step.options, data, ctx);
  if (options == null) return <Cargando />;
  const pick = (value) => {
    const patch = { [step.field]: value, ...(step.onPick?.(value, data, ctx) ?? {}) };
    set(patch);
    // Pequeña pausa para que se vea la opción marcada antes de avanzar.
    setTimeout(() => next({ ...data, ...patch }), 200);
  };
  const grid = options.length > 4 && !options.some((o) => o.hint);
  return (
    <div className={grid ? `${s.options} ${s.optionsGrid}` : s.options} role="radiogroup">
      {options.map((o) => (
        <Opcion
          key={String(o.value)}
          on={data[step.field] === o.value}
          icon={o.icon}
          label={o.label}
          hint={o.hint}
          onClick={() => pick(o.value)}
        />
      ))}
    </div>
  );
}

function NumberAnswer({ step, data, ctx, set, next, labelledBy, error }) {
  const value = data[step.field] ?? "";
  const quick = resolve(step.quick, data, ctx) ?? [];
  const decimals = step.decimals !== false;
  const unit = resolve(step.unit, data, ctx);
  return (
    <>
      <div className={s.bigNumber} data-error={error ? "" : undefined}>
        <input
          type="text"
          inputMode={decimals ? "decimal" : "numeric"}
          autoComplete="off"
          enterKeyHint="next"
          aria-labelledby={labelledBy}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${labelledBy}-error` : undefined}
          placeholder={resolve(step.placeholder, data, ctx) ?? "0"}
          value={value}
          style={{ width: anchoNumero(value || resolve(step.placeholder, data, ctx) || "0") }}
          autoFocus
          onChange={(e) => {
            const clean = e.target.value.replace(decimals ? /[^\d.,]/g : /[^\d]/g, "");
            set({ [step.field]: clean });
          }}
          onKeyDown={(e) => { if (e.key === "Enter") next(); }}
        />
        {unit && <span className={s.bigUnit}>{unit}</span>}
      </div>
      {quick.length > 0 && (
        <div className={s.quick} role="group" aria-label="Valores rápidos">
          {quick.map((q) => (
            <button
              key={q.label}
              type="button"
              className={s.quickBtn}
              data-on={String(q.value) === String(value) || undefined}
              onClick={() => set({ [step.field]: String(q.value) })}
            >
              {q.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** El número grande crece con lo escrito, así la unidad queda pegada a él. */
function anchoNumero(texto) {
  const s = String(texto);
  const puntos = (s.match(/[.,]/g) ?? []).length;
  return `calc(${Math.max(s.length - puntos, 1)}ch + ${puntos * 0.35}ch + .1em)`;
}

function yesterdayISO() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** "Lunes 22 de diciembre" */
function diaConFecha(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const texto = new Date(y, m - 1, d).toLocaleDateString("es-CO", { weekday: "long", day: "numeric", month: "long" });
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

function DateAnswer({ step, data, set, next, question }) {
  const value = data[step.field] ?? "";
  const today = todayISO();
  const yesterday = yesterdayISO();
  const other = !!value && value !== today && value !== yesterday;
  const [calendario, setCalendario] = useState(false);
  const pick = (v) => {
    set({ [step.field]: v });
    setTimeout(() => next({ ...data, [step.field]: v }), 200);
  };
  return (
    <>
      <div className={s.options} role="radiogroup">
        <Opcion on={value === today} icon="calendar" label="Hoy" hint={diaConFecha(today)} onClick={() => pick(today)} />
        <Opcion on={value === yesterday} icon="calendar" label="Ayer" hint={diaConFecha(yesterday)} onClick={() => pick(yesterday)} />
        <Opcion
          on={other}
          icon="calendar"
          label={other ? fechaLarga(value) : "Otra fecha"}
          hint={other ? "Toque para cambiarla" : "Elegirla en el calendario"}
          onClick={() => setCalendario(true)}
        />
      </div>
      <Calendario
        abierto={calendario}
        onCerrar={() => setCalendario(false)}
        value={value || yesterday}
        max={today}
        titulo={question}
        onElegir={(v) => {
          setCalendario(false);
          pick(v);
        }}
      />
    </>
  );
}

function PlaceAnswer({ step, data, set, next }) {
  const state = resolve(step.state, data);
  const needed = resolve(step.neededKg, data) ?? 0;
  const { data: locations, loading, error, refetch } = useLocations(state);

  if (loading && !locations) return <Cargando n={2} />;
  if (error) {
    return (
      <div className={s.notice} data-tono="error">
        <span className={s.noticeIcon}><Icon name="wifiOff" size={22} /></span>
        <div>
          <p><strong>No se pudieron cargar los estantes.</strong> {error.message}</p>
          <button type="button" className={k.btnSmall} onClick={refetch}><Icon name="refresh" size={16} /> Intentar de nuevo</button>
        </div>
      </div>
    );
  }
  if (!locations?.length) {
    return (
      <div className={s.notice}>
        <span className={s.noticeIcon}><Icon name="shelf" size={22} /></span>
        <div>
          <p>No hay estantes creados para este café. Créelos en el panel, en Ubicaciones, y vuelva a esta pregunta.</p>
        </div>
      </div>
    );
  }

  return (
    <div className={s.options} role="radiogroup">
      {locations.map((l) => {
        const free = l.capacity_kg != null ? Math.max(0, l.capacity_kg - l.occupied_kg) : null;
        const tooSmall = free != null && needed > 0 && needed > free;
        const on = data[step.field] === l.code;
        const fill = Math.min(100, l.fill_pct ?? 0);
        return (
          <Opcion
            key={l.code}
            on={on}
            icon="shelf"
            label={l.name}
            hint={[l.zone_name, tooSmall ? "No alcanza el espacio" : free != null ? `${formatKg(free)} libres` : "Sin límite"].filter(Boolean).join(" · ")}
            disabled={tooSmall}
            onClick={() => {
              // El nombre legible acompaña al código para el resumen y el cierre.
              const patch = { [step.field]: l.code, [`${step.field}Label`]: placeLabel(l) };
              set(patch);
              setTimeout(() => next({ ...data, ...patch }), 200);
            }}
          >
            {l.capacity_kg != null && (
              <span className={s.fill} data-lleno={fill >= 85 || undefined} aria-hidden="true">
                <span style={{ width: `${fill}%` }} />
              </span>
            )}
          </Opcion>
        );
      })}
    </div>
  );
}

function placeLabel(l) {
  const zone = l.zone_name ? String(l.zone_name).split(" · ")[0] : null;
  return [l.name, zone].filter(Boolean).join(", ");
}

function TextAnswer({ step, data, ctx, set, labelledBy, error }) {
  const value = data[step.field] ?? "";
  const multiline = step.multiline;
  const max = step.maxLength ?? 300;
  const props = {
    className: s.textInput,
    "aria-labelledby": labelledBy,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? `${labelledBy}-error` : undefined,
    placeholder: resolve(step.placeholder, data, ctx),
    value,
    autoFocus: true,
    maxLength: max,
    onChange: (e) => set({ [step.field]: e.target.value }),
  };
  return (
    <div className={s.textWrap} data-error={error ? "" : undefined}>
      {multiline ? <textarea rows={4} {...props} /> : <input type="text" autoComplete="off" {...props} />}
      {multiline && <span className={s.textCount} data-cerca={value.length > max * 0.9 || undefined}>{value.length}/{max}</span>}
    </div>
  );
}

const PAY = [
  { value: "caja", label: "Efectivo" },
  { value: "banco", label: "Banco" },
  { value: "credito", label: "A crédito" },
];

/** Monto en pesos y forma de pago. Llena data[field] = { amount, method }. */
function MoneyAnswer({ step, data, set, labelledBy, error }) {
  const v = data[step.field] ?? { amount: "", method: "caja" };
  const digits = String(v.amount ?? "").replace(/[^\d]/g, "");
  return (
    <>
      <div className={s.bigNumber} data-prefijo="" data-error={error ? "" : undefined}>
        <span className={s.bigUnit}>$</span>
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          aria-labelledby={labelledBy}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${labelledBy}-error` : undefined}
          placeholder="0"
          autoFocus
          style={{ width: anchoNumero(digits ? Number(digits).toLocaleString("es-CO") : "0") }}
          value={digits ? Number(digits).toLocaleString("es-CO") : ""}
          onChange={(e) => set({ [step.field]: { ...v, amount: e.target.value.replace(/[^\d]/g, "") } })}
        />
      </div>
      {step.kind === "money" && (
        <div className={s.segment} role="radiogroup" aria-label="Forma de pago">
          {PAY.map((p) => (
            <button
              key={p.value}
              type="button"
              role="radio"
              aria-checked={v.method === p.value}
              className={s.segmentBtn}
              data-on={v.method === p.value || undefined}
              onClick={() => set({ [step.field]: { ...v, method: p.value } })}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

// ── Resumen ─────────────────────────────────────────────────────────────────

function Summary({ steps, data, ctx, onEdit }) {
  const rows = steps
    .map((st) => {
      const text = st.summary ? st.summary(data, ctx) : defaultSummary(st, data, ctx);
      return { st, text };
    })
    .filter((r) => r.text !== null);

  return (
    <section className={s.step}>
      <h1 className={s.question}>Revise antes de guardar</h1>
      <p className={s.hint}>Toque cualquier dato para cambiarlo.</p>
      <div className={`${s.ticket} tex-host`}>
        <span className="tex tex--grain" aria-hidden="true" />
        <ul className={s.summary}>
          {rows.map(({ st, text }) => (
            <li key={st.id}>
              <button type="button" className={s.summaryRow} onClick={() => onEdit(st.id)}>
                <span className={s.summaryLabel}>{st.label}</span>
                <span className={s.summaryValue}>{text || <em>Sin dato</em>}</span>
                <span className={s.summaryEdit} aria-hidden="true"><Icon name="pencil" size={16} /></span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function defaultSummary(step, data, ctx) {
  const v = data[step.field];
  if (v == null || v === "") return "";
  if (step.kind === "choice") {
    const opt = (resolve(step.options, data, ctx) ?? []).find((o) => o.value === v);
    return opt?.label ?? String(v);
  }
  if (step.kind === "number") {
    const unit = resolve(step.unit, data, ctx);
    const n = num(v);
    return `${Number.isFinite(n) ? n.toLocaleString("es-CO") : v}${unit ? ` ${unit}` : ""}`;
  }
  if (step.kind === "date") {
    const [y, m, d] = String(v).split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("es-CO", { day: "numeric", month: "long", year: "numeric" });
  }
  if (step.kind === "place") return data[`${step.field}Label`] || String(v);
  if (step.kind === "money" || step.kind === "cop") {
    const digits = String(v.amount ?? "").replace(/[^\d]/g, "");
    if (!digits) return "";
    const method = step.kind === "money" ? PAY.find((p) => p.value === v.method)?.label : null;
    return `$ ${Number(digits).toLocaleString("es-CO")}${method ? `, ${method.toLowerCase()}` : ""}`;
  }
  return String(v);
}

