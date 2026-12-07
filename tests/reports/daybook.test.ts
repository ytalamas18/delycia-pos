import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { db, disconnectDb } from "@/core/db/client";
import { eventBus } from "@/core/db/transaction";
import { addDays, businessDate } from "@/core/time";
import { kitchenModule } from "@/modules/kitchen";
import { daybookExport } from "@/modules/reports";
import { buildLedger, type LedgerMovement } from "@/modules/reports/domain/cashbook";
import { buildDaybook, dayTitle } from "@/modules/reports/domain/daybook";
import { weekStart } from "@/modules/reports/domain/range";
import { getDaybook } from "@/modules/reports/services/cashbook";
import { salesModule } from "@/modules/sales";

import * as categories from "@/modules/catalog/services/categories";
import * as products from "@/modules/catalog/services/products";
import * as purchases from "@/modules/purchases/services/purchases";
import * as checkout from "@/modules/sales/services/checkout";
import * as history from "@/modules/sales/services/history";
import * as orders from "@/modules/sales/services/orders";
import * as withdrawals from "@/modules/treasury/services/withdrawals";

import { seed } from "../../prisma/seed-data";
import { resetDatabase } from "../support/db";
import { seedTestCatalog } from "../support/test-catalog";

const today = businessDate();
const yesterday = addDays(today, -1);

const mv = (m: Partial<LedgerMovement> & Pick<LedgerMovement, "date" | "account" | "amountCents">): LedgerMovement => ({
  at: null,
  kind: "SALES",
  detail: "x",
  ...m,
});

describe("cuaderno de caja por día (armado)", () => {
  it("agrupa por día: egresos, movimientos entre cuentas, ventas con fiado y saldos al abrir y cerrar", () => {
    const range = { from: yesterday, to: today };
    const ledger = buildLedger({
      range,
      openings: [],
      movements: [
        mv({ date: addDays(today, -3), account: "CASH", amountCents: 93500, kind: "OPENING" }),
        mv({ date: yesterday, account: "CASH", amountCents: -10500, kind: "SUPPLIER_PAYMENT", detail: "Pago a Sol", headline: "Pollo", medium: "Efectivo" }),
        mv({ date: yesterday, account: "BANK", amountCents: -80000, kind: "SUPPLIER_PAYMENT", detail: "Pago a Abarrotes", medium: "Transferencia / QR" }),
        mv({ date: yesterday, account: "CASH", amountCents: -15000, kind: "RELIEF", detail: "Alivio — lleva Harumi" }),
        mv({ date: yesterday, account: "PENDING_DEPOSIT", amountCents: 15000, kind: "RELIEF", detail: "Alivio de caja" }),
        mv({ date: yesterday, account: "CASH", amountCents: 12400, method: "CASH", detail: "Ventas en efectivo" }),
        mv({ date: yesterday, account: "BANK", amountCents: 52300, method: "QR", detail: "Ventas por QR" }),
        mv({ date: today, account: "CASH", amountCents: 2000, kind: "COLLECTION", detail: "Cobro de fiado — Ana" }),
      ],
    });
    const book = buildDaybook({ ledger, range, creditByDay: new Map([[yesterday, 29000]]) });

    expect(book.days.map((d) => d.date)).toEqual([yesterday, today]);
    const [d1, d2] = book.days;
    expect(d1.openingTotalCents).toBe(93500);
    expect(d1.expenses.map((e) => [e.detail, e.medium, e.amountCents])).toEqual([
      ["Pollo", "Efectivo", -10500],
      ["Pago a Abarrotes", "Transferencia / QR", -80000],
    ]);
    expect(d1.expenses[0].items).toBe("Pago a Sol");
    expect(d1.expensesTotalCents).toBe(90500);
    // El alivio se ve una sola vez y no es egreso.
    expect(d1.moves.map((e) => [e.kind, e.medium, e.amountCents])).toEqual([["RELIEF", "Efectivo → Por depositar", -15000]]);
    // Ventas como en el cuaderno: efectivo, QR, tarjeta (en 0) y crédito; el total incluye el fiado.
    expect(d1.sales.map((s) => [s.method, s.cents, s.isMoney])).toEqual([
      ["CASH", 12400, true],
      ["QR", 52300, true],
      ["CARD", 0, true],
      ["CREDIT", 29000, false],
    ]);
    expect(d1.salesTotalCents).toBe(93700);
    expect(d1.moneyInCents).toBe(64700);
    // 935 − 105 − 800 + 124 + 523 = 677 (el alivio pasa de Efectivo a Por depositar: el total no cambia).
    expect(d1.closingTotalCents).toBe(67700);
    expect(d1.closing).toMatchObject({ CASH: 93500 - 10500 - 15000 + 12400, PENDING_DEPOSIT: 15000, BANK: -80000 + 52300 });
    expect(d2.opening).toEqual(d1.closing);
    expect(d2.collections.map((c) => c.amountCents)).toEqual([2000]);
    expect(d2.moneyInCents).toBe(2000);
    expect(book.summary).toEqual({
      openingTotalCents: 93500,
      salesTotalCents: 93700,
      creditCents: 29000,
      moneyInCents: 66700,
      expensesTotalCents: 90500,
      closingTotalCents: 69700,
    });
  });

  it("semana de lunes a domingo y título del día con su nombre", () => {
    expect(weekStart("2026-11-16")).toBe("2026-11-16"); // lunes
    expect(weekStart("2026-11-22")).toBe("2026-11-16"); // domingo
    expect(weekStart("2026-11-18")).toBe("2026-11-16");
    expect(dayTitle("2026-11-16")).toBe("Lunes 16/11/2026");
    expect(dayTitle("2026-11-22")).toBe("Domingo 22/11/2026");
  });
});

describe("cuaderno de caja por día (con la base)", () => {
  beforeEach(async () => {
    eventBus.reset();
    kitchenModule.registerSubscribers?.();
    salesModule.registerSubscribers?.();
    await resetDatabase();
  });
  afterAll(async () => {
    eventBus.reset();
    await disconnectDb();
  });

  it("se alimenta de compras, pagos, ventas, fiado y alivios del día", async () => {
    await seed(db);
    await seedTestCatalog(db);
    const caja = await db.user.findUniqueOrThrow({ where: { username: "caja" } });
    const admin = await db.user.findUniqueOrThrow({ where: { username: "admin" } });
    const gaseosa = await db.product.findFirstOrThrow({ where: { name: "Gaseosa 500 ml (ejemplo)" } }); // 10 Bs
    const sell = async (quantity: number, method: "CASH" | "QR" | "CREDIT") => {
      const o = await orders.createOrder(
        { channel: "LOCAL", serviceType: "TAKEAWAY", customerName: "Ana" },
        [{ productId: gaseosa.id, quantity, modifierIds: [], note: "", serviceType: "TAKEAWAY" as const }],
        caja.id,
      );
      const order = await orders.getOrder(o.id);
      await checkout.payOrder(o.id, { discount: null, entries: [{ method, amountCents: order!.totalCents }] }, caja.id);
    };

    await history.openCash(today, { openingCashCents: 10000 }, caja.id);
    await sell(2, "CASH"); // 20
    await sell(3, "QR"); // 30
    await sell(4, "CREDIT"); // 40 fiado

    const cat = await categories.createCategory({ name: "Gastos operativos" });
    const adelanto = await products.createProduct({ name: "Adelanto de sueldo", categoryId: cat.id, type: "SUPPLY", sendsToKitchen: false, active: true });
    await purchases.createPurchase(
      {
        date: today,
        paymentMode: "CASH_FULL",
        paymentMethod: "CASH",
        note: "Harumi",
        lines: [{ productId: adelanto.id, presentation: "unit:UNIT", quantity: "1", totalCents: "15" }],
      },
      admin.id,
    );
    await withdrawals.createWithdrawal({ amountCents: 1000, kind: "RELIEF", carriedById: caja.id }, caja.id);

    const book = await getDaybook({ from: today, to: today });
    expect(book.days).toHaveLength(1);
    const d = book.days[0];
    expect(d.expenses.map((e) => [e.detail, e.medium, e.amountCents])).toEqual([["Adelanto de sueldo — Harumi", "Efectivo", -1500]]);
    expect(d.moves.map((e) => [e.kind, e.amountCents])).toEqual([["RELIEF", -1000]]);
    expect(d.sales.map((s) => [s.method, s.cents])).toEqual([
      ["CASH", 2000],
      ["QR", 3000],
      ["CARD", 0],
      ["CREDIT", 4000],
    ]);
    expect(d.salesTotalCents).toBe(9000);
    expect(d.moneyInCents).toBe(5000);
    expect(d.expensesTotalCents).toBe(1500);
    // Sin saldos iniciales: 20 + 30 − 15 = 35 (el alivio sigue siendo plata del negocio, en "Por depositar").
    expect(d.closingTotalCents).toBe(3500);
    expect(d.closing).toMatchObject({ CASH: 2000 - 1500 - 1000, PENDING_DEPOSIT: 1000, BANK: 3000 });

    const doc = await daybookExport({ desde: today, hasta: today });
    expect(doc.tables.map((t) => t.title)).toEqual(["Resumen por día", "Cuaderno"]);
    expect(doc.tables[0].rows).toEqual([[today, 9000, 4000, 5000, 1500, 3500]]);
    expect(doc.tables[1].rows.at(-1)).toEqual([today, "Total del día / saldo al cerrar", "", 9000, 5000, 1500, 3500]);
  });
});
