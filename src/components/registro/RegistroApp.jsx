// App de registro paso a paso (/admin/registrar), instalable en el celular.
//
// Inicio: dos acciones grandes (llegó café de la finca, café que ya tengo) y
// la lista de pendientes de "Qué sigue". Cada una abre un asistente de una
// pregunta por pantalla (Wizard) que guarda en los mismos endpoints del panel.
//
// Navegación: al abrir un flujo se agrega una entrada al historial; el botón
// atrás del celular retrocede una pregunta y, en la primera, vuelve al inicio.
//
// Presentación: la del sitio (papel con grano, rama de cafeto de fondo, Inter).
// Avisos y modales son de la app (src/components/pwa/), nunca del navegador.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { describeTask, greeting } from "@dobleyo/shared";
import { useFarms, useLot, useQueue } from "../workflow/data.js";
import { fetchWithSession, refreshSession, useApi } from "../../lib/api.js";
import { Avisos } from "../pwa/Avisos.jsx";
import { GranoCargando, IlustracionCostal, IlustracionRepisa } from "../pwa/Ilustraciones.jsx";
import k from "../pwa/pwa.module.css";
import Wizard, { TopBar } from "./Wizard.jsx";
import { harvestFlow, openingFlow, taskFlow } from "./flows.js";
import Icon from "./Icon.jsx";
import s from "./registro.module.css";

const TASK_ICON = {
  store_green: "shelf",
  send_roasting: "truck",
  receive_roast: "flame",
  store_roasted: "shelf",
  pack: "bag",
  label: "tag",
  cupping: "cup",
};

const URGENCY_TEXT = { late: "Atrasado", now: "Para hoy", waiting: "En espera", anytime: "Cuando quiera" };

function useSession() {
  const [user, setUser] = useState(null);
  useEffect(() => {
    let alive = true;
    // fetchWithSession renueva la sesión si el token venció mientras la app
    // estuvo cerrada: sin esto, abrirla después de 15 minutos mandaba al login.
    fetchWithSession("/api/auth/me")
      .then((r) => {
        if (r.status === 401 || r.status === 403) throw new Error("auth");
        return r.ok ? r.json() : Promise.reject(new Error("net"));
      })
      .then((u) => {
        if (!alive) return;
        if (!["admin", "caficultor"].includes(u.role)) {
          window.location.href = "/";
          return;
        }
        setUser(u);
      })
      .catch((err) => {
        if (!alive) return;
        if (err.message === "auth") {
          window.location.href = `/admin/login?redirect=${encodeURIComponent("/admin/registrar")}`;
        } else {
          setUser({ error: true });
        }
      });
    return () => { alive = false; };
  }, []);
  // Al volver a la app tras un rato en segundo plano, se renueva la sesión
  // antes de que la persona toque algo.
  useEffect(() => {
    let hiddenAt = null;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
      } else if (hiddenAt && Date.now() - hiddenAt > 10 * 60 * 1000) {
        refreshSession();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  return user;
}

/** Botón de instalación: Android ofrece el aviso nativo; en iPhone se explica cómo. */
function useInstall() {
  const [prompt, setPrompt] = useState(null);
  const [installed, setInstalled] = useState(
    () => typeof window !== "undefined" && (window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true)
  );
  useEffect(() => {
    const onPrompt = (e) => { e.preventDefault(); setPrompt(e); };
    const onInstalled = () => { setInstalled(true); setPrompt(null); };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);
  const ios = typeof navigator !== "undefined" && /iphone|ipad|ipod/i.test(navigator.userAgent);
  return {
    installed,
    canPrompt: !!prompt,
    ios,
    install: async () => {
      if (!prompt) return;
      prompt.prompt();
      await prompt.userChoice.catch(() => null);
      setPrompt(null);
    },
  };
}

export default function RegistroApp() {
  return (
    <Avisos>
      <Registro />
    </Avisos>
  );
}

function Registro() {
  const user = useSession();
  const [flow, setFlow] = useState(null); // { kind: 'opening' | 'harvest' | 'task', task?, key }
  const wizardRef = useRef(null);
  const flowRef = useRef(null);
  const closingRef = useRef(false);
  flowRef.current = flow;

  // Botón atrás del celular: retrocede una pregunta o vuelve al inicio.
  useEffect(() => {
    const onPop = () => {
      if (!flowRef.current) return;
      if (!closingRef.current && wizardRef.current?.back()) {
        window.history.pushState({ registro: "flow" }, "");
        return;
      }
      closingRef.current = false;
      setFlow(null);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const open = useCallback((next) => {
    if (next.kind === "task" && next.task.kind === "cupping") {
      window.location.href = `/admin/cupping?tostado=${encodeURIComponent(next.task.ref.roastedId)}`;
      return;
    }
    window.history.pushState({ registro: "flow" }, "");
    setFlow({ ...next, key: `${next.kind}:${next.task?.id ?? ""}:${Date.now()}` });
  }, []);

  // Cierra el flujo consumiendo la entrada del historial que agregó open().
  const close = useCallback(() => {
    closingRef.current = true;
    window.history.back();
  }, []);

  if (!user) {
    return (
      <div className={s.boot}>
        <GranoCargando etiqueta="Abriendo Registro" />
        <p className={s.bootText}>Abriendo Registro…</p>
      </div>
    );
  }
  if (user.error) {
    return (
      <div className={s.boot}>
        <div className={`${s.bootCard} tex-host`} role="alert">
          <span className="tex tex--grain" aria-hidden="true" />
          <span className={s.bootIcon}><Icon name="wifiOff" size={30} /></span>
          <h1 className={s.bootTitle}>No se pudo conectar con el servidor</h1>
          <p>Revise los datos o el wifi del celular e intente de nuevo.</p>
          <button type="button" className={k.btnPrimary} onClick={() => window.location.reload()}>
            <Icon name="refresh" size={20} /> Intentar de nuevo
          </button>
        </div>
      </div>
    );
  }

  if (flow) {
    return <FlowRunner key={flow.key} flow={flow} role={user.role} wizardRef={wizardRef} onExit={close} />;
  }
  return <Home user={user} onOpen={open} />;
}

// ── Inicio ──────────────────────────────────────────────────────────────────

function Home({ user, onOpen }) {
  const queue = useQueue();
  const install = useInstall();
  const isAdmin = user.role === "admin";
  const tasks = queue.data?.tasks ?? [];
  const hoy = useMemo(() => {
    const t = new Date().toLocaleDateString("es-CO", { weekday: "long", day: "numeric", month: "long" });
    return t.charAt(0).toUpperCase() + t.slice(1);
  }, []);

  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") queue.refetch(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [queue.refetch]);

  return (
    <div className={s.screen}>
      <header className={s.homeTop}>
        <a className={k.brand} href="/admin" aria-label="DobleYo, ir al panel">
          <img className={k.brandLogo} src="/assets/branding/logo.png" alt="" width="38" height="38" />
          <span className={k.brandText} aria-hidden="true"><strong>DobleYo</strong><small>Registro</small></span>
        </a>
        <a className={k.iconBtn} href="/admin/produccion" aria-label="Abrir el panel completo">
          <Icon name="grid" size={22} />
        </a>
      </header>

      <main className={s.main}>
        <div className={s.intro}>
          <p className={k.eyebrow}><Icon name="calendar" size={15} /> {hoy}</p>
          <h1 className={s.greeting}>
            {greeting()}{user.first_name ? `, ${user.first_name}` : ""}
          </h1>
          <p className={s.lead}>¿Qué quiere registrar?</p>
        </div>

        <div className={s.actions} data-una={!isAdmin || undefined}>
          <button type="button" className={s.action} onClick={() => onOpen({ kind: "harvest" })}>
            <span className={s.actionArt} aria-hidden="true"><IlustracionCostal /></span>
            <span className={s.actionText}>
              <span className={s.actionLabel}>Llegó café de la finca</span>
              <span className={s.actionHint}>Abre un lote nuevo</span>
            </span>
            <span className={s.actionGo} aria-hidden="true"><Icon name="arrowRight" size={18} /></span>
          </button>
          {isAdmin && (
            <button type="button" className={s.action} onClick={() => onOpen({ kind: "opening" })}>
              <span className={s.actionArt} aria-hidden="true"><IlustracionRepisa /></span>
              <span className={s.actionText}>
                <span className={s.actionLabel}>Café que ya tengo</span>
                <span className={s.actionHint}>Cargar lo que hay hoy en bodega: verde, tostado o en bolsas</span>
              </span>
              <span className={s.actionGo} aria-hidden="true"><Icon name="arrowRight" size={18} /></span>
            </button>
          )}
        </div>

        <section className={s.pending} aria-labelledby="pendientes">
          <div className={s.pendingHead}>
            <h2 id="pendientes" className={s.sectionTitle}>
              Pendientes {tasks.length > 0 && <span className={s.count}>{tasks.length}</span>}
            </h2>
            <button
              type="button"
              className={`${k.iconBtn} ${s.refresh}`}
              onClick={queue.refetch}
              aria-label="Actualizar pendientes"
              data-girando={queue.loading || undefined}
            >
              <Icon name="refresh" size={20} />
            </button>
          </div>
          {queue.loading && !queue.data ? (
            <div className={s.options} aria-busy="true">
              <div className={s.skeleton} /><div className={s.skeleton} style={{ "--i": 1 }} />
            </div>
          ) : queue.error ? (
            <div className={s.notice} data-tono="error" role="alert">
              <span className={s.noticeIcon}><Icon name="wifiOff" size={22} /></span>
              <div>
                <p><strong>No se pudieron cargar los pendientes.</strong> {queue.error.message}</p>
                <button type="button" className={k.btnSmall} onClick={queue.refetch}><Icon name="refresh" size={16} /> Intentar de nuevo</button>
              </div>
            </div>
          ) : tasks.length === 0 ? (
            <div className={s.empty}>
              <span className={s.emptyIcon}><Icon name="okCircle" size={26} /></span>
              <p>
                <strong>Todo al día</strong>
                No hay nada pendiente. Cuando registre café, aquí aparecerá lo que sigue con cada lote.
              </p>
            </div>
          ) : (
            <ul className={s.taskList}>
              {tasks.map((t, i) => {
                const copy = describeTask(t);
                return (
                  <li key={t.id} style={{ "--i": Math.min(i, 8) }}>
                    <button type="button" className={s.task} data-urgency={t.urgency} onClick={() => onOpen({ kind: "task", task: t })}>
                      <span className={s.taskIcon}>
                        <Icon name={TASK_ICON[t.kind] ?? "bean"} size={22} />
                      </span>
                      <span className={s.taskText}>
                        <span className={s.taskUrgency}><i aria-hidden="true" />{URGENCY_TEXT[t.urgency]}</span>
                        <span className={s.taskTitle}>{copy.title}</span>
                        <span className={s.taskHint}>{copy.detail}</span>
                      </span>
                      <Icon name="chevron" size={20} className={s.taskChevron} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {!install.installed && (install.canPrompt || install.ios) && (
          <aside className={`${s.install} tex-host`}>
            <span className="tex tex--weave" aria-hidden="true" />
            <span className={s.installIcon}><Icon name="download" size={22} /></span>
            {install.canPrompt ? (
              <div>
                <p><strong>Tenga Registro a un toque.</strong> Instálela en el celular para abrirla sin buscar la página.</p>
                <button type="button" className={s.installBtn} onClick={install.install}>Instalar</button>
              </div>
            ) : (
              <p>Para tenerla como app en el iPhone: toque <strong>Compartir</strong> en Safari y luego <strong>Agregar a inicio</strong>.</p>
            )}
          </aside>
        )}
      </main>
    </div>
  );
}

// ── Flujos ──────────────────────────────────────────────────────────────────

function FlowRunner({ flow, role, wizardRef, onExit }) {
  if (flow.kind === "task") return <TaskRunner task={flow.task} role={role} wizardRef={wizardRef} onExit={onExit} />;
  return <FarmFlowRunner kind={flow.kind} role={role} wizardRef={wizardRef} onExit={onExit} />;
}

function withPrintLink(result) {
  if (!result?.printLabels || !result.lotId) return result;
  return {
    ...result,
    extra: (
      <a className={k.btnGhost} href={`/admin/etiquetas?imprimir=${encodeURIComponent(result.lotId)}`}>
        <Icon name="tag" size={20} /> Imprimir etiquetas
      </a>
    ),
  };
}

function FarmFlowRunner({ kind, role, wizardRef, onExit }) {
  const farms = useFarms(role);
  // Productos de la tienda: solo el inventario inicial los necesita (bolsas).
  const products = useApi(kind === "opening" ? "/coffee/opening-stock/products" : null, { enabled: kind === "opening" });
  const def = useMemo(() => (kind === "opening" ? openingFlow() : harvestFlow(role)), [kind, role]);
  const ctx = useMemo(
    () => ({ role, farms: farms.data, products: products.error ? [] : products.data }),
    [role, farms.data, products.data, products.error]
  );
  return (
    <Wizard
      ref={wizardRef}
      flowKey={kind}
      title={def.title}
      steps={def.steps}
      ctx={ctx}
      initial={def.initial}
      submitLabel={def.submitLabel}
      onSubmit={async (d) => {
        const result = withPrintLink(await def.submit(d, ctx));
        // Una finca escrita a mano ya está en el maestro: que aparezca en la lista.
        if (d.farm === "__new") farms.refetch?.();
        return result;
      }}
      onExit={onExit}
      onDoneHome={onExit}
    />
  );
}

function TaskRunner({ task, role, wizardRef, onExit }) {
  const lot = useLot(task.lotId);
  const def = useMemo(() => (lot.data ? taskFlow(task, lot.data, role) : null), [task, lot.data, role]);
  const ctx = useMemo(() => ({ role, lot: lot.data }), [role, lot.data]);

  if (lot.loading && !lot.data) {
    return (
      <div className={s.screen}>
        <TopBar title="Cargando el lote…" onBack={onExit} />
        <main className={`${s.main} ${s.loading}`}>
          <GranoCargando etiqueta="Abriendo el lote" />
          <p className={s.bootText}>Abriendo el lote…</p>
        </main>
      </div>
    );
  }
  if (lot.error || !def) {
    return (
      <div className={s.screen}>
        <TopBar title="Pendiente" onBack={onExit} />
        <main className={s.main}>
          <div className={s.notice} data-tono={lot.error ? "error" : undefined}>
            <span className={s.noticeIcon}><Icon name={lot.error ? "wifiOff" : "grid"} size={22} /></span>
            <div>
              <p>{lot.error ? <><strong>No se pudo abrir el lote.</strong> {lot.error.message}</> : "Este paso se registra en el panel completo."}</p>
              <a className={k.btnSmall} href={`/admin/produccion?lote=${encodeURIComponent(task.lotId)}`}>
                Abrir en el panel <Icon name="arrowRight" size={16} />
              </a>
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <Wizard
      ref={wizardRef}
      flowKey={`task:${task.id}`}
      title={def.title}
      steps={def.steps}
      ctx={ctx}
      initial={def.initial}
      submitLabel={def.submitLabel}
      onSubmit={async (d) => withPrintLink(await def.submit(d, ctx))}
      onExit={onExit}
      onDoneHome={onExit}
    />
  );
}
