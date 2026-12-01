// Motor del asistente: una pregunta por pantalla.
//
// Cada flujo (inventario inicial, cosecha, tostión...) se describe como una
// lista de pasos y este componente se encarga del resto: progreso, botón
// atrás (también el del celular), validación, "Saltar" en lo opcional, un
// resumen final donde se puede corregir cualquier respuesta, el guardado y
// la pantalla de cierre.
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

const Wizard = forwardRef(function Wizard(
  { flowKey, title, steps, ctx, initial, submitLabel = "Guardar", onSubmit, onExit, onDoneHome },
  ref
) {
  const draft = useMemo(() => loadDraft(flowKey), [flowKey]);
  const [data, setData] = useState(() => ({ ...initial, ...(draft?.data ?? {}) }));
  const [pos, setPos] = useState(() => draft?.pos ?? 0);
  const [error, setError] = useState(null);
  const [authLost, setAuthLost] = useState(false);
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

  useEffect(() => {
    setError(null);
    mainRef.current?.scrollTo?.({ top: 0 });
    window.scrollTo({ top: 0 });
  }, [pos]);

  const set = (patch) => setData((d) => ({ ...d, ...patch }));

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
    try {
      const res = await onSubmit(data);
      try { sessionStorage.removeItem(storageKey(flowKey)); } catch { /* modo privado */ }
      setResult(res);
    } catch (err) {
      setError(err.message || "No se pudo guardar. Intente de nuevo.");
      setAuthLost(!!err.detail?.auth);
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
    return (
      <div className={s.screen}>
        <TopBar title={title} onClose={onDoneHome} />
        <main className={s.main} ref={mainRef}>
          <div className={s.done}>
            <span className={s.doneMark}><Icon name="check" size={40} /></span>
            <h1 className={s.question}>{result.title}</h1>
            <p className={s.doneText}>{result.detail}</p>
            {result.lotId && <p className={s.lotCode}>{result.lotId}</p>}
            {result.extra}
          </div>
        </main>
        <footer className={s.foot}>
          {result.againLabel && (
            <button type="button" className={s.btnPrimary} onClick={again}>{result.againLabel}</button>
          )}
          <button type="button" className={result.againLabel ? s.btnGhost : s.btnPrimary} onClick={onDoneHome}>
            Volver al inicio
          </button>
        </footer>
      </div>
    );
  }

  const progress = Math.round(((pos + (atSummary ? 1 : 0)) / total) * 100);

  return (
    <div className={s.screen}>
      <TopBar
        title={title}
        onBack={() => (back() ? null : onExit())}
        onClose={onExit}
        progress={progress}
        stepLabel={atSummary ? "Revisar y guardar" : `Paso ${pos + 1} de ${total}`}
      />
      <main className={s.main} ref={mainRef}>
        {atSummary ? (
          <Summary steps={visible} data={data} ctx={ctx} onEdit={edit} />
        ) : (
          <StepView key={step.id} step={step} data={data} ctx={ctx} set={set} next={goNext} />
        )}
      </main>
      <footer className={s.foot}>
        {error && <p className={s.error} role="alert">{error}</p>}
        {authLost && atSummary && (
          <a className={s.btnGhost} href={`/admin/login?redirect=${encodeURIComponent("/admin/registrar")}`}>Ingresar de nuevo</a>
        )}
        {atSummary ? (
          <button type="button" className={s.btnPrimary} onClick={save} disabled={busy} aria-busy={busy || undefined}>
            {busy ? "Guardando…" : submitLabel}
          </button>
        ) : step.kind === "choice" || step.kind === "place" ? (
          step.optional ? (
            <button type="button" className={s.btnGhost} onClick={skip}>Saltar esta pregunta</button>
          ) : data[step.field] != null && data[step.field] !== "" ? (
            <button type="button" className={s.btnPrimary} onClick={() => goNext()}>Siguiente</button>
          ) : (
            <p className={s.footHint}>Toque una opción para seguir</p>
          )
        ) : (
          <div className={s.footRow}>
            {step.optional && (
              <button type="button" className={s.btnGhost} onClick={skip}>Saltar</button>
            )}
            <button type="button" className={s.btnPrimary} onClick={() => goNext()}>Siguiente</button>
          </div>
        )}
      </footer>
    </div>
  );
});

export default Wizard;

export function TopBar({ title, onBack, onClose, progress, stepLabel }) {
  return (
    <header className={s.top}>
      <div className={s.topRow}>
        {onBack ? (
          <button type="button" className={s.iconBtn} onClick={onBack} aria-label="Atrás">
            <Icon name="back" />
          </button>
        ) : <span className={s.iconSpacer} />}
        <div className={s.topTitle}>
          <span>{title}</span>
          {stepLabel && <small>{stepLabel}</small>}
        </div>
        {onClose ? (
          <button type="button" className={s.iconBtn} onClick={onClose} aria-label="Cerrar">
            <Icon name="close" />
          </button>
        ) : <span className={s.iconSpacer} />}
      </div>
      {progress != null && (
        <div className={s.progress} role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
          <span style={{ width: `${progress}%` }} />
        </div>
      )}
    </header>
  );
}

// ── Una pregunta ────────────────────────────────────────────────────────────

function StepView({ step, data, ctx, set, next }) {
  const question = resolve(step.question, data, ctx);
  const hint = resolve(step.hint, data, ctx);
  const id = `q-${step.id}`;

  return (
    <section className={s.step} aria-labelledby={id}>
      <h1 className={s.question} id={id}>{question}</h1>
      {hint && <p className={s.hint}>{hint}</p>}
      {step.kind === "choice" && <ChoiceAnswer step={step} data={data} ctx={ctx} set={set} next={next} />}
      {step.kind === "number" && <NumberAnswer step={step} data={data} ctx={ctx} set={set} next={next} labelledBy={id} />}
      {step.kind === "date" && <DateAnswer step={step} data={data} set={set} next={next} />}
      {step.kind === "place" && <PlaceAnswer step={step} data={data} set={set} next={next} />}
      {step.kind === "text" && <TextAnswer step={step} data={data} ctx={ctx} set={set} labelledBy={id} />}
      {(step.kind === "money" || step.kind === "cop") && <MoneyAnswer step={step} data={data} set={set} labelledBy={id} />}
    </section>
  );
}

function ChoiceAnswer({ step, data, ctx, set, next }) {
  const options = resolve(step.options, data, ctx);
  if (options == null) {
    return <div className={s.options}><div className={s.skeleton} /><div className={s.skeleton} /><div className={s.skeleton} /></div>;
  }
  const pick = (value) => {
    const patch = { [step.field]: value, ...(step.onPick?.(value, data, ctx) ?? {}) };
    set(patch);
    // Pequeña pausa para que se vea la opción marcada antes de avanzar.
    setTimeout(() => next({ ...data, ...patch }), 160);
  };
  return (
    <div className={options.length > 4 && !options.some((o) => o.hint) ? `${s.options} ${s.optionsGrid}` : s.options} role="radiogroup">
      {options.map((o) => {
        const on = data[step.field] === o.value;
        return (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={on}
            className={s.option}
            data-on={on || undefined}
            onClick={() => pick(o.value)}
          >
            {o.icon && <span className={s.optionIcon}><Icon name={o.icon} size={26} /></span>}
            <span className={s.optionText}>
              <span className={s.optionLabel}>{o.label}</span>
              {o.hint && <span className={s.optionHint}>{o.hint}</span>}
            </span>
            {on && <span className={s.optionCheck}><Icon name="check" size={20} /></span>}
          </button>
        );
      })}
    </div>
  );
}

function NumberAnswer({ step, data, ctx, set, next, labelledBy }) {
  const value = data[step.field] ?? "";
  const quick = resolve(step.quick, data, ctx) ?? [];
  const decimals = step.decimals !== false;
  return (
    <>
      <div className={s.bigNumber}>
        <input
          type="text"
          inputMode={decimals ? "decimal" : "numeric"}
          autoComplete="off"
          enterKeyHint="next"
          aria-labelledby={labelledBy}
          placeholder={resolve(step.placeholder, data, ctx) ?? "0"}
          value={value}
          autoFocus
          onChange={(e) => {
            const clean = e.target.value.replace(decimals ? /[^\d.,]/g : /[^\d]/g, "");
            set({ [step.field]: clean });
          }}
          onKeyDown={(e) => { if (e.key === "Enter") next(); }}
        />
        {step.unit && <span className={s.bigUnit}>{resolve(step.unit, data, ctx)}</span>}
      </div>
      {quick.length > 0 && (
        <div className={s.quick}>
          {quick.map((q) => (
            <button key={q.label} type="button" className={s.quickBtn} onClick={() => set({ [step.field]: String(q.value) })}>
              {q.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

function yesterdayISO() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function DateAnswer({ step, data, set, next }) {
  const value = data[step.field] ?? "";
  const today = todayISO();
  const yesterday = yesterdayISO();
  const [other, setOther] = useState(() => !!value && value !== today && value !== yesterday);
  const pick = (v) => {
    set({ [step.field]: v });
    setOther(false);
    setTimeout(() => next({ ...data, [step.field]: v }), 160);
  };
  return (
    <div className={s.options}>
      <button type="button" className={s.option} data-on={value === today || undefined} onClick={() => pick(today)}>
        <span className={s.optionText}><span className={s.optionLabel}>Hoy</span></span>
      </button>
      <button type="button" className={s.option} data-on={value === yesterday || undefined} onClick={() => pick(yesterday)}>
        <span className={s.optionText}><span className={s.optionLabel}>Ayer</span></span>
      </button>
      <button type="button" className={s.option} data-on={other || undefined} onClick={() => setOther(true)}>
        <span className={s.optionText}><span className={s.optionLabel}>Otra fecha</span></span>
      </button>
      {other && (
        <input
          type="date"
          className={s.dateInput}
          aria-label="Elegir fecha"
          max={today}
          value={value}
          onChange={(e) => set({ [step.field]: e.target.value })}
        />
      )}
    </div>
  );
}

function PlaceAnswer({ step, data, set, next }) {
  const state = resolve(step.state, data);
  const needed = resolve(step.neededKg, data) ?? 0;
  const { data: locations, loading, error, refetch } = useLocations(state);

  if (loading && !locations) {
    return <div className={s.options}><div className={s.skeleton} /><div className={s.skeleton} /></div>;
  }
  if (error) {
    return (
      <div className={s.notice}>
        <p>No se pudieron cargar los estantes: {error.message}</p>
        <button type="button" className={s.btnGhost} onClick={refetch}>Intentar de nuevo</button>
      </div>
    );
  }
  if (!locations?.length) {
    return (
      <div className={s.notice}>
        <p>No hay estantes creados para este café. Créelos en el panel, en Ubicaciones, y vuelva a esta pregunta.</p>
      </div>
    );
  }

  return (
    <div className={s.options} role="radiogroup">
      {locations.map((l) => {
        const free = l.capacity_kg != null ? Math.max(0, l.capacity_kg - l.occupied_kg) : null;
        const tooSmall = free != null && needed > 0 && needed > free;
        const on = data[step.field] === l.code;
        return (
          <button
            key={l.code}
            type="button"
            role="radio"
            aria-checked={on}
            className={s.option}
            data-on={on || undefined}
            disabled={tooSmall}
            onClick={() => {
              // El nombre legible acompaña al código para el resumen y el cierre.
              const patch = { [step.field]: l.code, [`${step.field}Label`]: placeLabel(l) };
              set(patch);
              setTimeout(() => next({ ...data, ...patch }), 160);
            }}
          >
            <span className={s.optionIcon}><Icon name="shelf" size={26} /></span>
            <span className={s.optionText}>
              <span className={s.optionLabel}>{l.name}</span>
              <span className={s.optionHint}>
                {[l.zone_name, tooSmall ? "No alcanza el espacio" : free != null ? `${formatKg(free)} libres` : "Sin límite"].filter(Boolean).join(" · ")}
              </span>
              {l.capacity_kg != null && (
                <span className={s.fill} aria-hidden="true"><span style={{ width: `${Math.min(100, l.fill_pct ?? 0)}%` }} /></span>
              )}
            </span>
            {on && <span className={s.optionCheck}><Icon name="check" size={20} /></span>}
          </button>
        );
      })}
    </div>
  );
}

function placeLabel(l) {
  const zone = l.zone_name ? String(l.zone_name).split(" · ")[0] : null;
  return [l.name, zone].filter(Boolean).join(", ");
}

function TextAnswer({ step, data, ctx, set, labelledBy }) {
  const value = data[step.field] ?? "";
  const multiline = step.multiline;
  const props = {
    className: s.textInput,
    "aria-labelledby": labelledBy,
    placeholder: resolve(step.placeholder, data, ctx),
    value,
    autoFocus: true,
    maxLength: step.maxLength ?? 300,
    onChange: (e) => set({ [step.field]: e.target.value }),
  };
  return multiline ? <textarea rows={4} {...props} /> : <input type="text" autoComplete="off" {...props} />;
}

const PAY = [
  { value: "caja", label: "Efectivo" },
  { value: "banco", label: "Banco" },
  { value: "credito", label: "A crédito" },
];

/** Monto en pesos y forma de pago. Llena data[field] = { amount, method }. */
function MoneyAnswer({ step, data, set, labelledBy }) {
  const v = data[step.field] ?? { amount: "", method: "caja" };
  const digits = String(v.amount ?? "").replace(/[^\d]/g, "");
  return (
    <>
      <div className={s.bigNumber}>
        <span className={s.bigUnit}>$</span>
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          aria-labelledby={labelledBy}
          placeholder="0"
          autoFocus
          value={digits ? Number(digits).toLocaleString("es-CO") : ""}
          onChange={(e) => set({ [step.field]: { ...v, amount: e.target.value.replace(/[^\d]/g, "") } })}
        />
      </div>
      {step.kind === "money" && <div className={s.quick} role="radiogroup" aria-label="Forma de pago">
        {PAY.map((p) => (
          <button
            key={p.value}
            type="button"
            role="radio"
            aria-checked={v.method === p.value}
            className={s.quickBtn}
            data-on={v.method === p.value || undefined}
            onClick={() => set({ [step.field]: { ...v, method: p.value } })}
          >
            {p.label}
          </button>
        ))}
      </div>}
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
      <ul className={s.summary}>
        {rows.map(({ st, text }) => (
          <li key={st.id}>
            <button type="button" className={s.summaryRow} onClick={() => onEdit(st.id)}>
              <span className={s.summaryLabel}>{st.label}</span>
              <span className={s.summaryValue}>{text || <em>Sin dato</em>}</span>
              <Icon name="chevron" size={18} className={s.summaryChevron} />
            </button>
          </li>
        ))}
      </ul>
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
