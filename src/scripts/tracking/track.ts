// "Rastrea tu envío" (/rastrea-tu-envio) y "Track your order" (/en/track).
//
// Lee el número de la URL (?numero= / ?number=) o del formulario, consulta
// /api/tracking/:code y pinta el estado. Mientras la pestaña está visible y el
// envío no ha terminado, vuelve a consultar cada minuto: la API refresca con la
// transportadora si el dato tiene más de 10 minutos y los webhooks lo actualizan
// al instante. Con la clave del correo (?clave= / ?key=) o la sesión del dueño
// aparecen los botones para confirmar el recibido.
//
// Todo dato del servidor pasa por esc() antes de ir al HTML. Los íconos salen de
// los <template data-trk-icon> que el componente pinta con Icon.astro.

type Lang = "es" | "en";

interface TrackingEvent { title: string; detail: string | null; date: string | null }
interface TrackingView {
  kind: "guide" | "reference";
  stage: string;
  step: number;
  final: boolean;
  custody: string | null;
  carrier: string | null;
  guideNumber: string | null;
  carrierTrackingUrl: string | null;
  destination: string | null;
  issue: { actionable: boolean; text: string | null } | null;
  events: TrackingEvent[];
  updatedAt: string | null;
  deliveredAt: string | null;
  reference?: string;
  receipt?: { status: "confirmed" | "not_received" | null; at: string | null };
  canConfirm?: boolean;
  canReport?: boolean;
}

const POLL_MS = 60_000;

const COPY = {
  es: {
    steps: ["Preparando", "Guía creada", "En camino", "En reparto", "Entregado"],
    atOffice: "En oficina",
    routeLabel: "Progreso del envío",
    headline: {
      pending_payment: "Esperando el pago",
      preparing: "Lo estamos preparando",
      label_created: "Listo para salir",
      in_transit: "Va en camino",
      out_for_delivery: "Sale a reparto",
      at_office: "Listo para recoger",
      delivered: "Entregado",
      returned: "Devuelto",
      cancelled: "Pedido cancelado",
      voided: "Guía anulada",
    } as Record<string, string>,
    summary(v: TrackingView, date: (iso: string | null) => string): string {
      const carrier = v.carrier || "la transportadora";
      const Carrier = v.carrier || "La transportadora";
      const dest = v.destination ? ` hacia ${v.destination}` : "";
      switch (v.stage) {
        case "pending_payment": return "Cuando se confirme el pago empezamos a prepararlo.";
        case "preparing": return "Está en nuestra bodega. Te escribimos apenas salga con la transportadora.";
        case "label_created": return v.carrier
          ? `Ya tiene guía de ${v.carrier}. La transportadora lo recoge pronto en nuestra bodega.`
          : "Ya tiene guía. La transportadora lo recoge pronto en nuestra bodega.";
        case "in_transit": return `${Carrier} lo lleva${dest}.`;
        case "out_for_delivery": return `Está en ruta de entrega con ${carrier}. Llega pronto.`;
        case "at_office": return `Está en una oficina de ${carrier}. Lleva el número de guía y tu documento para reclamarlo.`;
        case "delivered":
          if (v.deliveredAt) return `${Carrier} lo entregó el ${date(v.deliveredAt)}.`;
          if (v.receipt?.status === "confirmed") return "Confirmaste que lo recibiste.";
          return `${Carrier} lo reporta como entregado.`;
        case "returned": return "La transportadora lo devolvió a DobleYo. Escríbenos y coordinamos un nuevo envío.";
        case "cancelled": return "Este pedido fue cancelado. Si tienes dudas, escríbenos.";
        case "voided": return "Esta guía ya no se usa. Si tu pedido sigue activo, búscalo con el número de pedido (empieza por DY-).";
        default: return "";
      }
    },
    custody(v: TrackingView): string | null {
      switch (v.custody) {
        case "dobleyo": return "DobleYo, en nuestra bodega";
        case "carrier": return v.carrier || "La transportadora";
        case "customer": return v.receipt ? "Tú" : "El destinatario";
        case "review": return "En revisión con la transportadora";
        case "returned": return "De regreso a DobleYo";
        default: return null;
      }
    },
    facts: {
      custody: "Lo tiene ahora",
      carrier: "Transportadora",
      guide: "Número de guía",
      destination: "Destino",
      order: "Pedido",
      carrierLink: "Ver en el sitio de la transportadora",
    },
    issue(v: TrackingView): string {
      const what = v.issue?.text ? `: ${v.issue.text}` : "";
      return v.issue?.actionable
        ? `La transportadora reportó una novedad${what}. Revisa que la dirección esté completa y escríbenos por WhatsApp para resolverlo.`
        : `La transportadora reportó una novedad${what}. Ya la estamos gestionando y te escribiremos.`;
    },
    receipt: {
      askDelivered: "¿Ya lo tienes en tus manos?",
      askDeliveredText: "Confírmanos que lo recibiste. Si no te llegó, avísanos y lo resolvemos con la transportadora.",
      askTransit: "¿Ya te llegó?",
      askTransitText: "Si lo recibiste antes de que la transportadora lo actualice, confírmalo aquí.",
      yes: "Sí, lo recibí",
      yesTransit: "Ya lo recibí",
      no: "No me ha llegado",
      noteLabel: "¿Qué pasó? (opcional)",
      notePlaceholder: "Por ejemplo: nadie recibió en portería",
      send: "Enviar reporte",
      cancel: "Cancelar",
      saving: "Guardando…",
      confirmed: "Recibido",
      confirmedText: (d: string) => (d ? `Confirmaste que lo recibiste el ${d}. Gracias por avisarnos.` : "Confirmaste que lo recibiste. Gracias por avisarnos."),
      reported: "Estamos revisando tu entrega",
      reportedText: "Nos avisaste que no te ha llegado. Ya estamos revisando con la transportadora y te escribiremos pronto.",
      stillConfirm: "Si ya te llegó, confírmalo aquí.",
      whatsapp: "Escríbenos por WhatsApp",
      error: "No pudimos guardar tu respuesta. Inténtalo de nuevo.",
      unauthorized: "Abre el enlace del correo de entrega o inicia sesión para responder.",
    },
    moves: "Movimientos",
    movesEmpty: "La transportadora aún no reporta movimientos.",
    live: "Se actualiza solo mientras tengas esta página abierta.",
    lastNews: (d: string) => `Última consulta a la transportadora: ${d}`,
    help: "¿Algo no cuadra?",
    helpLink: "Escríbenos por WhatsApp",
    loading: "Buscando tu envío…",
    searching: "Buscando…",
    submit: "Rastrear",
    errors: {
      invalid: "Revisa el número: la guía lleva solo números y letras, y el número de pedido empieza por DY-.",
      not_found: "No encontramos un envío con ese número. Si tu pedido aún no ha salido, búscalo con el número de pedido (empieza por DY-), que llega en el correo de confirmación de compra.",
      rate_limited: "Hiciste muchas consultas seguidas. Espera unos minutos e inténtalo de nuevo.",
      generic: "No pudimos consultar el envío en este momento. Inténtalo de nuevo en unos minutos.",
    } as Record<string, string>,
    locale: "es-CO",
  },
  en: {
    steps: ["Preparing", "Label created", "On its way", "Out for delivery", "Delivered"],
    atOffice: "At the office",
    routeLabel: "Delivery progress",
    headline: {
      pending_payment: "Waiting for payment",
      preparing: "We're getting it ready",
      label_created: "Ready to ship",
      in_transit: "On its way",
      out_for_delivery: "Out for delivery",
      at_office: "Ready for pickup",
      delivered: "Delivered",
      returned: "Returned",
      cancelled: "Order cancelled",
      voided: "Tracking number voided",
    } as Record<string, string>,
    summary(v: TrackingView, date: (iso: string | null) => string): string {
      const carrier = v.carrier || "the courier";
      const Carrier = v.carrier || "The courier";
      const dest = v.destination ? ` to ${v.destination}` : "";
      switch (v.stage) {
        case "pending_payment": return "We start preparing it as soon as the payment is confirmed.";
        case "preparing": return "It's at our warehouse. We'll email you as soon as the courier has it.";
        case "label_created": return v.carrier
          ? `It has a ${v.carrier} label. The courier picks it up from our warehouse soon.`
          : "It has a shipping label. The courier picks it up from our warehouse soon.";
        case "in_transit": return `${Carrier} is taking it${dest}.`;
        case "out_for_delivery": return `It's on the delivery route with ${carrier}. It arrives soon.`;
        case "at_office": return `It's waiting at a ${carrier} office. Bring the tracking number and your ID to collect it.`;
        case "delivered":
          if (v.deliveredAt) return `${Carrier} delivered it on ${date(v.deliveredAt)}.`;
          if (v.receipt?.status === "confirmed") return "You confirmed you received it.";
          return `${Carrier} reports it as delivered.`;
        case "returned": return "The courier sent it back to DobleYo. Message us and we'll arrange a new delivery.";
        case "cancelled": return "This order was cancelled. Message us if you have questions.";
        case "voided": return "This tracking number is no longer used. If your order is still active, look it up with your order number (it starts with DY-).";
        default: return "";
      }
    },
    custody(v: TrackingView): string | null {
      switch (v.custody) {
        case "dobleyo": return "DobleYo, at our warehouse";
        case "carrier": return v.carrier || "The courier";
        case "customer": return v.receipt ? "You" : "The recipient";
        case "review": return "Under review with the courier";
        case "returned": return "On its way back to DobleYo";
        default: return null;
      }
    },
    facts: {
      custody: "Who has it now",
      carrier: "Courier",
      guide: "Tracking number",
      destination: "Destination",
      order: "Order",
      carrierLink: "See it on the courier's site",
    },
    issue(v: TrackingView): string {
      const what = v.issue?.text ? `: ${v.issue.text}` : "";
      return v.issue?.actionable
        ? `The courier reported a delivery issue${what}. Check that your address is complete and message us on WhatsApp so we can sort it out.`
        : `The courier reported a delivery issue${what}. We're already on it and will get in touch.`;
    },
    receipt: {
      askDelivered: "Do you have it?",
      askDeliveredText: "Let us know you got it. If it didn't arrive, tell us and we'll sort it out with the courier.",
      askTransit: "Already got it?",
      askTransitText: "If it reached you before the courier updated the status, confirm it here.",
      yes: "Yes, I got it",
      yesTransit: "I got it",
      no: "It hasn't arrived",
      noteLabel: "What happened? (optional)",
      notePlaceholder: "For example: nobody was at the front desk",
      send: "Send report",
      cancel: "Cancel",
      saving: "Saving…",
      confirmed: "Received",
      confirmedText: (d: string) => (d ? `You confirmed you got it on ${d}. Thanks for letting us know.` : "You confirmed you got it. Thanks for letting us know."),
      reported: "We're looking into your delivery",
      reportedText: "You told us it hasn't arrived. We're checking with the courier and will get back to you soon.",
      stillConfirm: "If it has arrived since, confirm it here.",
      whatsapp: "Message us on WhatsApp",
      error: "We couldn't save your answer. Please try again.",
      unauthorized: "Open the link in the delivery email or log in to answer.",
    },
    moves: "Tracking history",
    movesEmpty: "The courier hasn't reported any scans yet.",
    live: "This page updates on its own while you keep it open.",
    lastNews: (d: string) => `Last checked with the courier: ${d}`,
    help: "Something doesn't look right?",
    helpLink: "Message us on WhatsApp",
    loading: "Looking up your order…",
    searching: "Searching…",
    submit: "Track",
    errors: {
      invalid: "Check the number: tracking numbers only have letters and digits, and order numbers start with DY-.",
      not_found: "We couldn't find a shipment with that number. If your order hasn't shipped yet, look it up with your order number (it starts with DY-), which comes in your order confirmation email.",
      rate_limited: "Too many lookups in a row. Wait a few minutes and try again.",
      generic: "We couldn't look up the shipment right now. Please try again in a few minutes.",
    } as Record<string, string>,
    locale: "en-US",
  },
};

// "a. m." ya trae su punto: no se le agrega otro al cerrar la frase.
const endDot = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] ?? c));

function init() {
  const root = document.querySelector<HTMLElement>("[data-trk]");
  if (!root || root.dataset.ready) return;
  root.dataset.ready = "1";

  const lang: Lang = root.dataset.lang === "en" ? "en" : "es";
  const t = COPY[lang];
  const numberParam = lang === "en" ? "number" : "numero";
  const keyParam = lang === "en" ? "key" : "clave";
  const whatsapp = root.dataset.whatsapp || "";

  const form = root.querySelector<HTMLFormElement>("[data-trk-form]")!;
  const input = root.querySelector<HTMLInputElement>("[data-trk-input]")!;
  const submit = root.querySelector<HTMLButtonElement>("[data-trk-submit]")!;
  const statusEl = root.querySelector<HTMLElement>("[data-trk-status]")!;
  const resultEl = root.querySelector<HTMLElement>("[data-trk-result]")!;
  const helpEl = root.querySelector<HTMLElement>("[data-trk-help]");

  const icon = (name: string) => root.querySelector<HTMLTemplateElement>(`template[data-trk-icon="${name}"]`)?.innerHTML ?? "";

  const fmt = (iso: string | null, opts: Intl.DateTimeFormatOptions) => {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return new Intl.DateTimeFormat(t.locale, { timeZone: "America/Bogota", ...opts }).format(d);
  };
  const fmtDay = (iso: string | null) => fmt(iso, { day: "numeric", month: "long" });
  const fmtStamp = (iso: string | null) => fmt(iso, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

  let current: { code: string; key: string | null } | null = null;
  let last: TrackingView | null = null;
  let lastFetchAt = 0;
  let timer: number | undefined;
  let inflight = false;
  let reportOpen = false;

  function setStatus(text: string, kind: "info" | "error" = "info") {
    statusEl.textContent = text;
    statusEl.dataset.kind = text ? kind : "";
  }

  function setBusy(busy: boolean) {
    submit.disabled = busy;
    submit.querySelector("[data-trk-submit-label]")!.textContent = busy ? t.searching : t.submit;
  }

  // ── Pintado ──────────────────────────────────────────────

  function routeHtml(v: TrackingView): string {
    if (v.step < 0) return "";
    const items = t.steps.map((label, i) => {
      const state = i < v.step ? "is-done" : i === v.step ? "is-current" : "is-todo";
      const text = i === 3 && v.stage === "at_office" ? t.atOffice : label;
      const marker = i === v.step
        ? `<span class="trk-route__pin" aria-hidden="true">${icon(v.stage === "delivered" ? "check" : i <= 1 ? "package" : "truck")}</span>`
        : `<span class="trk-route__dot" aria-hidden="true"></span>`;
      return `<li class="trk-route__stop ${state}"${i === v.step ? ' aria-current="step"' : ""}>${marker}<span class="trk-route__label">${esc(text)}</span></li>`;
    }).join("");
    return `<ol class="trk-route" aria-label="${esc(t.routeLabel)}">${items}</ol>`;
  }

  function factsHtml(v: TrackingView): string {
    const rows: Array<[string, string]> = [];
    const custody = t.custody(v);
    if (custody) rows.push([t.facts.custody, esc(custody)]);
    if (v.carrier && v.custody !== "carrier") rows.push([t.facts.carrier, esc(v.carrier)]);
    if (v.guideNumber) {
      const link = v.carrierTrackingUrl && /^https:\/\//.test(v.carrierTrackingUrl)
        ? ` <a class="trk-facts__link" href="${esc(v.carrierTrackingUrl)}" target="_blank" rel="noopener noreferrer">${esc(t.facts.carrierLink)}</a>`
        : "";
      rows.push([t.facts.guide, `<span class="trk-num">${esc(v.guideNumber)}</span>${link}`]);
    }
    if (v.destination) rows.push([t.facts.destination, esc(v.destination)]);
    if (v.reference) rows.push([t.facts.order, `<span class="trk-num">${esc(v.reference)}</span>`]);
    if (!rows.length) return "";
    return `<dl class="trk-facts">${rows.map(([k, val]) => `<div><dt>${esc(k)}</dt><dd>${val}</dd></div>`).join("")}</dl>`;
  }

  function receiptHtml(v: TrackingView): string {
    if (!v.receipt) return "";
    const r = t.receipt;
    if (v.receipt.status === "confirmed") {
      return `<section class="trk-receipt is-confirmed" aria-labelledby="trk-receipt-title">
        <span class="trk-receipt__icon" aria-hidden="true">${icon("check")}</span>
        <div><h3 id="trk-receipt-title">${esc(r.confirmed)}</h3><p>${esc(r.confirmedText(fmtDay(v.receipt.at)))}</p></div>
      </section>`;
    }
    if (v.receipt.status === "not_received") {
      return `<section class="trk-receipt is-reported" aria-labelledby="trk-receipt-title">
        <div>
          <h3 id="trk-receipt-title">${esc(r.reported)}</h3>
          <p>${esc(r.reportedText)}</p>
          <div class="trk-receipt__actions">
            ${whatsapp ? `<a class="btn" href="${esc(whatsapp)}" target="_blank" rel="noopener noreferrer">${icon("whatsapp")}<span>${esc(r.whatsapp)}</span></a>` : ""}
            ${v.canConfirm ? `<button type="button" class="btn outline" data-trk-answer="yes">${esc(r.yesTransit)}</button>` : ""}
          </div>
          ${v.canConfirm ? `<p class="trk-receipt__small">${esc(r.stillConfirm)}</p>` : ""}
          <p class="trk-receipt__error" data-trk-receipt-error role="alert"></p>
        </div>
      </section>`;
    }
    if (!v.canConfirm && !v.canReport) return "";
    const delivered = v.canReport;
    return `<section class="trk-receipt" aria-labelledby="trk-receipt-title">
      <div>
        <h3 id="trk-receipt-title">${esc(delivered ? r.askDelivered : r.askTransit)}</h3>
        <p>${esc(delivered ? r.askDeliveredText : r.askTransitText)}</p>
        <div class="trk-receipt__actions" data-trk-actions${reportOpen ? " hidden" : ""}>
          ${v.canConfirm ? `<button type="button" class="btn" data-trk-answer="yes">${icon("check")}<span>${esc(delivered ? r.yes : r.yesTransit)}</span></button>` : ""}
          ${v.canReport ? `<button type="button" class="btn outline" data-trk-answer="no">${esc(r.no)}</button>` : ""}
        </div>
        ${v.canReport ? `
        <form class="trk-report" data-trk-report${reportOpen ? "" : " hidden"}>
          <label for="trk-note">${esc(r.noteLabel)}</label>
          <textarea id="trk-note" name="note" rows="2" maxlength="500" placeholder="${esc(r.notePlaceholder)}"></textarea>
          <div class="trk-receipt__actions">
            <button type="submit" class="btn">${esc(r.send)}</button>
            <button type="button" class="btn outline" data-trk-report-cancel>${esc(r.cancel)}</button>
          </div>
        </form>` : ""}
        <p class="trk-receipt__error" data-trk-receipt-error role="alert"></p>
      </div>
    </section>`;
  }

  function movesHtml(v: TrackingView): string {
    if (v.stage === "preparing" || v.stage === "pending_payment" || v.stage === "cancelled") return "";
    const list = v.events.length
      ? `<ol class="trk-moves__list">${v.events.map((ev) => `
          <li>
            <p class="trk-moves__title">${esc(ev.title)}</p>
            ${ev.detail ? `<p class="trk-moves__detail">${esc(ev.detail)}</p>` : ""}
            ${ev.date ? `<p class="trk-moves__date"><time datetime="${esc(ev.date)}">${esc(fmtStamp(ev.date))}</time></p>` : ""}
          </li>`).join("")}</ol>`
      : `<p class="trk-moves__empty">${esc(t.movesEmpty)}</p>`;
    return `<section class="trk-moves" aria-labelledby="trk-moves-title"><h3 id="trk-moves-title">${esc(t.moves)}</h3>${list}</section>`;
  }

  function render(v: TrackingView, { announce = false } = {}) {
    const changed = last !== null && (last.stage !== v.stage || last.events.length !== v.events.length);
    const tone = v.stage === "delivered" ? "is-delivered" : ["returned", "cancelled", "voided"].includes(v.stage) ? "is-stopped" : "";
    const issue = v.issue ? `<p class="trk-issue" role="note">${icon("alert-triangle")}<span>${esc(t.issue(v))}</span></p>` : "";
    const live = !v.final
      ? `<p class="trk-live"><span class="trk-live__dot" aria-hidden="true"></span>${esc(t.live)}${v.updatedAt ? ` ${esc(endDot(t.lastNews(fmtStamp(v.updatedAt))))}` : ""}</p>`
      : (v.updatedAt ? `<p class="trk-live is-final">${esc(endDot(t.lastNews(fmtStamp(v.updatedAt))))}</p>` : "");
    const help = whatsapp
      ? `<p class="trk-help-line">${esc(t.help)} <a href="${esc(whatsapp)}" target="_blank" rel="noopener noreferrer">${esc(t.helpLink)}</a></p>`
      : "";

    resultEl.innerHTML = `
      <header class="trk-result__head ${tone}${changed ? " is-updated" : ""}">
        <h2 class="trk-headline" tabindex="-1" data-trk-headline>${esc(t.headline[v.stage] || v.stage)}</h2>
        <p class="trk-summary">${esc(t.summary(v, fmtDay))}</p>
      </header>
      ${routeHtml(v)}
      ${issue}
      ${factsHtml(v)}
      ${receiptHtml(v)}
      ${movesHtml(v)}
      ${live}
      ${help}`;
    resultEl.hidden = false;
    if (helpEl) helpEl.hidden = true;
    last = v;
    bindReceipt(v);
    if (announce) resultEl.querySelector<HTMLElement>("[data-trk-headline]")?.focus();
  }

  // ── Consulta ─────────────────────────────────────────────

  async function lookup({ manual = false, announce = false } = {}) {
    if (!current || inflight) return;
    // Con el reporte abierto no se repinta: se perdería lo que el cliente escribe.
    if (!manual && reportOpen) { schedule(); return; }
    inflight = true;
    window.clearTimeout(timer);
    if (manual) { setBusy(true); setStatus(t.loading); }
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      if (current.key) headers["X-Receipt-Key"] = current.key;
      const res = await fetch(`/api/tracking/${encodeURIComponent(current.code)}`, { headers, credentials: "same-origin" });
      const body = await res.json().catch(() => null);
      lastFetchAt = Date.now();
      if (res.ok && body?.success) {
        setStatus("");
        render(body.data as TrackingView, { announce });
      } else if (manual || !last) {
        const code = res.status === 429 ? "rate_limited" : body?.code;
        resultEl.hidden = true;
        last = null;
        if (helpEl) helpEl.hidden = false;
        setStatus(t.errors[code] || t.errors.generic, "error");
      }
    } catch {
      if (manual || !last) setStatus(t.errors.generic, "error");
    } finally {
      inflight = false;
      if (manual) setBusy(false);
      schedule();
    }
  }

  function schedule() {
    window.clearTimeout(timer);
    if (!current || !last || last.final || document.visibilityState !== "visible") return;
    timer = window.setTimeout(() => lookup(), POLL_MS);
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") { window.clearTimeout(timer); return; }
    if (current && last && !last.final && Date.now() - lastFetchAt >= POLL_MS) lookup();
    else schedule();
  });

  // ── Recibido ─────────────────────────────────────────────

  async function answer(received: boolean, note: string | null, trigger: HTMLButtonElement) {
    const errorEl = resultEl.querySelector<HTMLElement>("[data-trk-receipt-error]");
    const reference = last?.reference;
    if (!reference) return;
    const label = trigger.innerHTML;
    trigger.disabled = true;
    trigger.textContent = t.receipt.saving;
    if (errorEl) errorEl.textContent = "";
    try {
      const res = await fetch("/api/tracking/receipt", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ reference, received, note: note || undefined, key: current?.key || undefined }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.success) {
        if (errorEl) errorEl.textContent = res.status === 401 ? t.receipt.unauthorized : t.receipt.error;
        trigger.disabled = false;
        trigger.innerHTML = label;
        return;
      }
      reportOpen = false;
      await lookup();
      resultEl.querySelector<HTMLElement>("#trk-receipt-title")?.setAttribute("tabindex", "-1");
      resultEl.querySelector<HTMLElement>("#trk-receipt-title")?.focus();
    } catch {
      if (errorEl) errorEl.textContent = t.receipt.error;
      trigger.disabled = false;
      trigger.innerHTML = label;
    }
  }

  function bindReceipt(v: TrackingView) {
    if (!v.receipt) return;
    resultEl.querySelectorAll<HTMLButtonElement>("[data-trk-answer]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.dataset.trkAnswer === "yes") { answer(true, null, btn); return; }
        // "No me ha llegado": primero un comentario opcional.
        reportOpen = true;
        resultEl.querySelector<HTMLElement>("[data-trk-actions]")?.setAttribute("hidden", "");
        const report = resultEl.querySelector<HTMLFormElement>("[data-trk-report]");
        report?.removeAttribute("hidden");
        report?.querySelector<HTMLTextAreaElement>("textarea")?.focus();
      });
    });
    const report = resultEl.querySelector<HTMLFormElement>("[data-trk-report]");
    report?.addEventListener("submit", (e) => {
      e.preventDefault();
      const note = report.querySelector<HTMLTextAreaElement>("textarea")?.value.trim() || null;
      answer(false, note, report.querySelector<HTMLButtonElement>('button[type="submit"]')!);
    });
    report?.querySelector<HTMLButtonElement>("[data-trk-report-cancel]")?.addEventListener("click", () => {
      reportOpen = false;
      report.setAttribute("hidden", "");
      resultEl.querySelector<HTMLElement>("[data-trk-actions]")?.removeAttribute("hidden");
    });
  }

  // ── Formulario y URL ─────────────────────────────────────

  const normalize = (value: string) => value.replace(/\s+/g, "").toUpperCase();

  function start(code: string, key: string | null, { announce = false } = {}) {
    current = { code, key };
    last = null;
    reportOpen = false;
    const url = new URL(window.location.href);
    url.searchParams.set(numberParam, code);
    if (key) url.searchParams.set(keyParam, key); else url.searchParams.delete(keyParam);
    window.history.replaceState(null, "", url);
    lookup({ manual: true, announce });
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const code = normalize(input.value);
    if (!code) { input.focus(); return; }
    // La clave del correo solo vale para el pedido con el que llegó.
    const key = current && current.code === code ? current.key : null;
    start(code, key, { announce: true });
  });

  const params = new URLSearchParams(window.location.search);
  const initial = normalize(params.get(numberParam) || "");
  if (initial) {
    input.value = initial;
    start(initial, params.get(keyParam));
  }
}

init();
document.addEventListener("astro:page-load", init);
