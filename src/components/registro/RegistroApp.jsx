// App de registro paso a paso (/admin/registrar), instalable en el celular.
//
// Inicio: dos acciones grandes (llegó café de la finca, café que ya tengo) y
// la lista de pendientes de "Qué sigue". Cada una abre un asistente de una
// pregunta por pantalla (Wizard) que guarda en los mismos endpoints del panel.
//
// Navegación: al abrir un flujo se agrega una entrada al historial; el botón
// atrás del celular retrocede una pregunta y, en la primera, vuelve al inicio.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "@fontsource-variable/fraunces";
import { describeTask, greeting } from "@dobleyo/shared";
import { useFarms, useLot, useQueue } from "../workflow/data.js";
import { fetchWithSession, refreshSession, useApi } from "../../lib/api.js";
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
    return <div className={s.boot} aria-busy="true"><span className={s.spinner} /></div>;
  }
  if (user.error) {
    return (
      <div className={s.boot}>
        <div className={s.notice}>
          <p>No se pudo conectar con el servidor. Revise su conexión.</p>
          <button type="button" className={s.btnPrimary} onClick={() => window.location.reload()}>Intentar de nuevo</button>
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

  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") queue.refetch(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [queue.refetch]);

  return (
    <div className={s.screen}>
      <header className={s.homeTop}>
        <span className={s.brand}>DobleYo <small>Registro</small></span>
        <a className={s.iconBtn} href="/admin/produccion" aria-label="Abrir el panel completo">
          <Icon name="grid" />
        </a>
      </header>

      <main className={s.main}>
        <h1 className={s.greeting}>
          {greeting()}{user.first_name ? `, ${user.first_name}` : ""}
        </h1>
        <p className={s.hint}>¿Qué quiere registrar?</p>

        <div className={s.actions}>
          <button type="button" className={s.action} onClick={() => onOpen({ kind: "harvest" })}>
            <span className={s.actionIcon}><Icon name="truck" size={28} /></span>
            <span className={s.optionText}>
              <span className={s.actionLabel}>Llegó café de la finca</span>
              <span className={s.optionHint}>Abre un lote nuevo</span>
            </span>
            <Icon name="chevron" size={20} className={s.actionChevron} />
          </button>
          {isAdmin && (
            <button type="button" className={s.action} onClick={() => onOpen({ kind: "opening" })}>
              <span className={s.actionIcon}><Icon name="box" size={28} /></span>
              <span className={s.optionText}>
                <span className={s.actionLabel}>Café que ya tengo</span>
                <span className={s.optionHint}>Cargar lo que hay hoy en bodega: verde, tostado o en bolsas</span>
              </span>
              <Icon name="chevron" size={20} className={s.actionChevron} />
            </button>
          )}
        </div>

        <section className={s.pending} aria-labelledby="pendientes">
          <h2 id="pendientes" className={s.sectionTitle}>
            Pendientes {tasks.length > 0 && <span className={s.count}>{tasks.length}</span>}
          </h2>
          {queue.loading && !queue.data ? (
            <div className={s.options}><div className={s.skeleton} /><div className={s.skeleton} /></div>
          ) : queue.error ? (
            <div className={s.notice}>
              <p>No se pudieron cargar los pendientes: {queue.error.message}</p>
              <button type="button" className={s.btnGhost} onClick={queue.refetch}>Intentar de nuevo</button>
            </div>
          ) : tasks.length === 0 ? (
            <p className={s.empty}>No hay nada pendiente. Cuando registre café, aquí aparecerá lo que sigue con cada lote.</p>
          ) : (
            <ul className={s.taskList}>
              {tasks.map((t) => {
                const copy = describeTask(t);
                return (
                  <li key={t.id}>
                    <button type="button" className={s.task} onClick={() => onOpen({ kind: "task", task: t })}>
                      <span className={s.taskIcon} data-urgency={t.urgency}>
                        <Icon name={TASK_ICON[t.kind] ?? "bean"} size={22} />
                      </span>
                      <span className={s.optionText}>
                        <span className={s.taskUrgency} data-urgency={t.urgency}>{URGENCY_TEXT[t.urgency]}</span>
                        <span className={s.taskTitle}>{copy.title}</span>
                        <span className={s.optionHint}>{copy.detail}</span>
                      </span>
                      <Icon name="chevron" size={20} className={s.actionChevron} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {!install.installed && (install.canPrompt || install.ios) && (
          <aside className={s.install}>
            <Icon name="download" size={22} />
            {install.canPrompt ? (
              <>
                <p>Instale esta app en el celular para abrirla con un toque, sin buscar la página.</p>
                <button type="button" className={s.btnGhost} onClick={install.install}>Instalar</button>
              </>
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
      <a className={s.btnGhost} href={`/admin/etiquetas?imprimir=${encodeURIComponent(result.lotId)}`}>
        Imprimir etiquetas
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
        <main className={s.main}><div className={s.skeleton} /><div className={s.skeleton} /></main>
      </div>
    );
  }
  if (lot.error || !def) {
    return (
      <div className={s.screen}>
        <TopBar title="Pendiente" onBack={onExit} />
        <main className={s.main}>
          <div className={s.notice}>
            <p>{lot.error ? `No se pudo abrir el lote: ${lot.error.message}` : "Este paso se registra en el panel completo."}</p>
            <a className={s.btnGhost} href={`/admin/produccion?lote=${encodeURIComponent(task.lotId)}`}>Abrir en el panel</a>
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
