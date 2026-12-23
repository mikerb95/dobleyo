import { describe, it, expect, vi, afterEach } from "vitest";
import {
  api, ApiError, latestOnly, movementReasonCell, MSG_OFFLINE, MSG_SESSION, MSG_FORBIDDEN,
  type MovementRow,
} from "../comun";

const respond = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

describe("api() de Material Management", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sin conexión lanza un mensaje en español, no el de fetch", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(api("/api/materials/overview")).rejects.toMatchObject({ message: MSG_OFFLINE, status: 0 });
  });

  it("401 y 403 se traducen a avisos claros", async () => {
    vi.stubGlobal("fetch", respond(401, { error: "Token invalido" }));
    await expect(api("/x")).rejects.toMatchObject({ message: MSG_SESSION, status: 401 });
    vi.stubGlobal("fetch", respond(403, { error: "Permisos insuficientes" }));
    await expect(api("/x")).rejects.toMatchObject({ message: MSG_FORBIDDEN, status: 403 });
  });

  it("los demás errores muestran el mensaje del servidor", async () => {
    vi.stubGlobal("fetch", respond(409, { success: false, error: "No hay suficiente existencia." }));
    const err = await api("/x").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ message: "No hay suficiente existencia.", status: 409 });
  });

  it("una respuesta sin JSON deja un mensaje genérico", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>502</html>", { status: 502 })));
    await expect(api("/x")).rejects.toMatchObject({ message: "No se pudo completar la solicitud." });
  });

  it("devuelve el JSON cuando todo sale bien", async () => {
    vi.stubGlobal("fetch", respond(200, { success: true, data: [1] }));
    await expect(api("/x")).resolves.toEqual({ success: true, data: [1] });
  });
});

describe("latestOnly()", () => {
  it("solo el último turno sigue vigente", () => {
    const turn = latestOnly();
    const first = turn();
    const second = turn();
    expect(first()).toBe(false);
    expect(second()).toBe(true);
  });
});

describe("movementReasonCell()", () => {
  const base = { material: "bulk", reason_code: "opening_balance", reason: null } as unknown as MovementRow;

  it("omite la nota que repite el motivo", () => {
    const html = movementReasonCell({ ...base, notes: "Inventario inicial" } as MovementRow);
    expect(html).toBe("Inventario inicial");
  });

  it("muestra la nota distinta, escapada", () => {
    const html = movementReasonCell({ ...base, notes: "Saco <roto>" } as MovementRow);
    expect(html).toContain('<span class="mm-sub">Saco &lt;roto&gt;</span>');
  });
});
