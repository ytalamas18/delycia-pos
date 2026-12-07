import { db } from "@/core/db/client";
import { runInTransaction, type Tx } from "@/core/db/transaction";
import { DomainError } from "@/core/errors";
import { parseMoney } from "@/core/money";
import { Decimal } from "@/core/quantity";
import { businessDate } from "@/core/time";
import type { Prisma } from "@/generated/prisma/client";
import type { MoneyAccount, SupplierPaymentMethod } from "@/generated/prisma/enums";
import { categoryNamesByProduct, getPurchasableItem, setLastCost, toBaseQuantity, UNIT_LABEL, compatibleUnits, type BaseUnit } from "@/modules/catalog";

import { isOverdue, purchaseBalance } from "../domain/balance";
import { DEFAULT_ACCOUNT_FOR_METHOD, lineLabel, needsDetail } from "../domain/labels";
import { purchaseInput, reasonInput, supplierPaymentInput, type PurchaseInput, type SupplierPaymentInput } from "../schemas";

const purchaseInclude = {
  supplier: { select: { id: true, name: true } },
  lines: { orderBy: { createdAt: "asc" as const } },
  payments: { orderBy: [{ date: "asc" as const }, { createdAt: "asc" as const }] },
} satisfies Prisma.PurchaseInclude;

export type PurchaseWithDetail = Prisma.PurchaseGetPayload<{ include: typeof purchaseInclude }>;

/** Compra + saldo/estado calculados. */
function withBalance<P extends { totalCents: number; dueDate: string | null; payments: { amountCents: number; voidedAt: Date | null }[] }>(
  p: P,
  today = businessDate(),
) {
  const b = purchaseBalance(p.totalCents, p.payments);
  return {
    ...p,
    paidCents: b.paidCents,
    balanceCents: b.balanceCents,
    paymentStatus: b.status,
    overdue: isOverdue(p.dueDate, b.balanceCents, today),
  };
}

export async function getPurchase(id: string) {
  const p = await db.purchase.findUnique({ where: { id }, include: purchaseInclude });
  return p ? withBalance(p) : null;
}

export async function listPurchases(filters: { from?: string; to?: string; supplierId?: string | null } = {}) {
  const rows = await db.purchase.findMany({
    where: {
      date: { gte: filters.from, lte: filters.to },
      ...(filters.supplierId ? { supplierId: filters.supplierId } : {}),
    },
    include: purchaseInclude,
    orderBy: [{ date: "desc" }, { number: "desc" }],
  });
  return rows.map((p) => withBalance(p));
}

/** Compras vigentes con saldo pendiente (cuentas por pagar), de la más antigua a la más nueva. */
export async function listPayables() {
  const rows = await db.purchase.findMany({
    where: { status: "ACTIVE" },
    include: purchaseInclude,
    orderBy: [{ date: "asc" }, { number: "asc" }],
  });
  return rows.map((p) => withBalance(p)).filter((p) => p.balanceCents > 0);
}

// ---------------------------------------------------------------------------
// Registrar una compra
// ---------------------------------------------------------------------------

type ResolvedLine = {
  productId: string;
  productName: string;
  presentationName: string;
  quantity: Decimal;
  baseQuantity: Decimal;
  totalCents: number;
  unitCostCents: Decimal;
  addsStock: boolean;
  detail: string | null;
};

/** Convierte la línea escrita a unidad base del ítem y calcula el costo unitario. */
async function resolveLine(tx: Tx, line: ReturnType<typeof purchaseInput.parse>["lines"][number]): Promise<ResolvedLine> {
  const item = await getPurchasableItem(line.productId, tx);
  if (!item) throw new DomainError("Uno de los ítems no se puede comprar (un Preparado no se compra).");
  let presentationName: string;
  let baseQuantity: Decimal;
  if (line.presentation.startsWith("unit:")) {
    const unit = line.presentation.slice(5) as BaseUnit;
    if (!compatibleUnits(item.baseUnit).includes(unit)) throw new DomainError(`"${item.name}" no se mide en ${unit}.`);
    presentationName = UNIT_LABEL[unit];
    baseQuantity = toBaseQuantity(line.quantity, item.baseUnit, { unit });
  } else {
    const p = item.presentations.find((x) => x.id === line.presentation);
    if (!p) throw new DomainError(`La presentación de "${item.name}" ya no existe.`);
    presentationName = p.name;
    baseQuantity = toBaseQuantity(line.quantity, item.baseUnit, { presentationFactor: p.factor });
  }
  if (baseQuantity.lte(0)) throw new DomainError(`La cantidad de "${item.name}" es muy chica.`);
  if (needsDetail(item.name) && !line.detail) {
    throw new DomainError(`Escribe qué se compró en "${item.name}" (ej. empanadas y refresco).`);
  }
  return {
    productId: item.id,
    productName: item.name,
    presentationName,
    quantity: line.quantity,
    baseQuantity,
    totalCents: line.totalCents,
    unitCostCents: new Decimal(line.totalCents).div(baseQuantity).toDecimalPlaces(4),
    addsStock: item.tracksStock,
    detail: needsDetail(item.name) ? line.detail : null,
  };
}

/**
 * Registra la compra: el gasto queda por el total en su fecha; los ítems con stock suman (vía evento a
 * Inventario); se actualiza el último costo; y si fue al contado o con pago parcial se registra el pago.
 */
export async function createPurchase(input: PurchaseInput, userId: string) {
  const data = purchaseInput.parse(input);
  return runInTransaction(async (tx, publish) => {
    if (data.supplierId) {
      const s = await tx.supplier.findUnique({ where: { id: data.supplierId } });
      if (!s) throw new DomainError("El proveedor no existe", { supplierId: "Elige un proveedor" });
    }
    const lines: ResolvedLine[] = [];
    for (const line of data.lines) lines.push(await resolveLine(tx, line));
    const totalCents = lines.reduce((s, l) => s + l.totalCents, 0);

    let paidNow = 0;
    if (data.paymentMode === "CASH_FULL") paidNow = totalCents;
    if (data.paymentMode === "PARTIAL") {
      try {
        paidNow = parseMoney(data.paidNow ?? "");
      } catch {
        throw new DomainError("Ingresa cuánto se pagó ahora", { paidNow: "Monto inválido" });
      }
      if (paidNow <= 0 || paidNow >= totalCents) {
        throw new DomainError("El pago parcial debe ser mayor a 0 y menor al total.", { paidNow: "Monto inválido" });
      }
    }

    const purchase = await tx.purchase.create({
      data: {
        date: data.date,
        supplierId: data.supplierId,
        docType: data.docType,
        docNumber: data.docNumber,
        note: data.note,
        dueDate: data.paymentMode === "CASH_FULL" ? null : data.dueDate,
        totalCents,
        createdById: userId,
        lines: { create: lines },
        payments:
          paidNow > 0
            ? {
                create: {
                  date: data.date,
                  amountCents: paidNow,
                  method: data.paymentMethod,
                  account: data.paymentAccount ?? DEFAULT_ACCOUNT_FOR_METHOD[data.paymentMethod],
                  reference: data.paymentReference,
                  createdById: userId,
                },
              }
            : undefined,
      },
      include: { lines: true },
    });

    // Último costo por ítem (si el mismo ítem viene en dos líneas, queda el de la última).
    for (const line of lines) await setLastCost(tx, line.productId, line.unitCostCents);

    await publish("purchase.registered", {
      purchaseId: purchase.id,
      number: purchase.number,
      date: purchase.date,
      lines: purchase.lines.map((l) => ({
        lineId: l.id,
        productId: l.productId,
        baseQuantity: l.baseQuantity.toString(),
        unitCostCents: l.unitCostCents.toString(),
        addsStock: l.addsStock,
      })),
    });
    return purchase;
  });
}

async function lockPurchase(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM "Purchase" WHERE id = ${id} FOR UPDATE`;
  const p = await tx.purchase.findUnique({ where: { id }, include: { payments: true } });
  if (!p) throw new DomainError("La compra no existe");
  return p;
}

/** Anula la compra (revierte el stock vía evento). Si tiene pagos vigentes, hay que anularlos primero. */
export async function cancelPurchase(id: string, reason: string, userId: string) {
  const text = reasonInput.parse(reason);
  return runInTransaction(async (tx, publish) => {
    const p = await lockPurchase(tx, id);
    if (p.status === "CANCELLED") throw new DomainError("La compra ya está anulada.");
    if (p.payments.some((x) => !x.voidedAt)) {
      throw new DomainError("Tiene pagos registrados: anula primero los pagos y después la compra.");
    }
    await tx.purchase.update({
      where: { id },
      data: { status: "CANCELLED", cancelledAt: new Date(), cancelReason: text, cancelledById: userId },
    });
    await publish("purchase.cancelled", { purchaseId: id, number: p.number, reason: text });
  });
}

// ---------------------------------------------------------------------------
// Pagos / abonos
// ---------------------------------------------------------------------------

/** Abono a una compra: no puede superar el saldo. */
export async function addSupplierPayment(purchaseId: string, input: SupplierPaymentInput, userId: string) {
  const data = supplierPaymentInput.parse(input);
  return runInTransaction(async (tx, publish) => {
    const p = await lockPurchase(tx, purchaseId);
    if (p.status === "CANCELLED") throw new DomainError("La compra está anulada.");
    const { balanceCents } = purchaseBalance(p.totalCents, p.payments);
    if (balanceCents <= 0) throw new DomainError("La compra ya está pagada.");
    if (data.amountCents > balanceCents) {
      throw new DomainError("El abono supera el saldo pendiente.", { amountCents: "Mayor al saldo" });
    }
    const payment = await tx.supplierPayment.create({
      data: { purchaseId, ...data, account: data.account ?? DEFAULT_ACCOUNT_FOR_METHOD[data.method], createdById: userId },
    });
    await publish("supplier_payment.changed", { purchaseId, paymentId: payment.id, voided: false });
    return payment;
  });
}

/** Anular un pago: queda registrado con motivo y el saldo vuelve a subir. */
export async function voidSupplierPayment(paymentId: string, reason: string, userId: string) {
  const text = reasonInput.parse(reason);
  return runInTransaction(async (tx, publish) => {
    const payment = await tx.supplierPayment.findUnique({ where: { id: paymentId } });
    if (!payment) throw new DomainError("El pago no existe");
    await lockPurchase(tx, payment.purchaseId);
    if (payment.voidedAt) throw new DomainError("El pago ya está anulado.");
    await tx.supplierPayment.update({
      where: { id: paymentId },
      data: { voidedAt: new Date(), voidReason: text, voidedById: userId },
    });
    await publish("supplier_payment.changed", { purchaseId: payment.purchaseId, paymentId, voided: true });
  });
}

/**
 * Pagos a proveedores de un día, por método y por cuenta de origen (lo usa el cierre de caja: lo que salió
 * de la cuenta Efectivo resta del esperado).
 * Incluye el detalle para mostrar "Pagos a proveedores" en el cierre.
 */
export async function supplierPaymentsForDay(date: string) {
  const rows = await db.supplierPayment.findMany({
    where: { date, voidedAt: null, purchase: { status: "ACTIVE" } },
    include: { purchase: { select: { number: true, supplier: { select: { name: true } } } } },
    orderBy: { createdAt: "asc" },
  });
  const byMethod: Record<SupplierPaymentMethod, number> = { CASH: 0, TRANSFER: 0, CARD: 0 };
  const byAccount: Record<MoneyAccount, number> = { CASH: 0, BANK: 0, ATC_PEYA: 0, PENDING_DEPOSIT: 0 };
  for (const r of rows) {
    byMethod[r.method] += r.amountCents;
    byAccount[r.account] += r.amountCents;
  }
  return {
    byMethod,
    byAccount,
    totalCents: rows.reduce((s, r) => s + r.amountCents, 0),
    payments: rows.map((r) => ({
      purchaseNumber: r.purchase.number,
      supplier: r.purchase.supplier?.name ?? null,
      method: r.method,
      account: r.account,
      reference: r.reference,
      amountCents: r.amountCents,
    })),
  };
}

export type SupplierPaymentsForDay = Awaited<ReturnType<typeof supplierPaymentsForDay>>;

// ---------------------------------------------------------------------------
// Pagos a proveedores (reporte y libro de caja y bancos)
// ---------------------------------------------------------------------------

export type SupplierPaymentFilters = {
  from: string;
  to: string;
  method?: SupplierPaymentMethod | null;
  account?: MoneyAccount | null;
};

/**
 * Todos los pagos a proveedores por FECHA DEL PAGO (vigentes y anulados), independiente de la compra.
 * Trae proveedor, n° de compra, ítems con su categoría actual y quién registró / anuló.
 */
export async function listSupplierPayments(filters: SupplierPaymentFilters) {
  const rows = await db.supplierPayment.findMany({
    where: {
      date: { gte: filters.from, lte: filters.to },
      ...(filters.method ? { method: filters.method } : {}),
      ...(filters.account ? { account: filters.account } : {}),
    },
    include: {
      purchase: {
        select: {
          id: true,
          number: true,
          status: true,
          note: true,
          supplier: { select: { name: true } },
          lines: { select: { productId: true, productName: true, detail: true }, orderBy: { createdAt: "asc" } },
        },
      },
    },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }],
  });
  const categories = await categoryNamesByProduct(rows.flatMap((r) => r.purchase.lines.map((l) => l.productId)));
  const userIds = [...new Set(rows.flatMap((r) => [r.createdById, r.voidedById]).filter((x): x is string => !!x))];
  const users = userIds.length ? await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  return rows.map((r) => ({
    id: r.id,
    date: r.date,
    createdAt: r.createdAt,
    amountCents: r.amountCents,
    method: r.method,
    account: r.account,
    reference: r.reference,
    note: r.note,
    voidedAt: r.voidedAt,
    voidReason: r.voidReason,
    voidedByName: r.voidedById ? (names.get(r.voidedById) ?? null) : null,
    createdByName: names.get(r.createdById) ?? null,
    purchaseId: r.purchase.id,
    purchaseNumber: r.purchase.number,
    purchaseNote: r.purchase.note,
    supplier: r.purchase.supplier?.name ?? null,
    items: r.purchase.lines.map((l) => ({ name: lineLabel(l), category: categories.get(l.productId) ?? null })),
  }));
}

export type SupplierPaymentRow = Awaited<ReturnType<typeof listSupplierPayments>>[number];

// ---------------------------------------------------------------------------
// Compra en efectivo desde la caja (permiso `purchases.cash`, Caja y Admin)
// ---------------------------------------------------------------------------

export type CashPurchaseInput = Pick<PurchaseInput, "supplierId" | "docType" | "docNumber" | "note" | "lines">;

/**
 * Compra o gasto pagado con efectivo de la caja: fecha de hoy, contado, método y cuenta Efectivo. Resta sola del
 * efectivo esperado del cierre (como cualquier pago desde la cuenta Efectivo).
 */
export function createCashPurchase(input: CashPurchaseInput, userId: string, today = businessDate()) {
  return createPurchase(
    { ...input, date: today, paymentMode: "CASH_FULL", paymentMethod: "CASH", paymentAccount: "CASH", dueDate: "" },
    userId,
  );
}

/**
 * Compras de contado pagadas desde la caja en un día (vigentes y anuladas), para la ventana de la barra superior:
 * todos sus pagos salieron de la cuenta Efectivo ese día y cubren el total (no incluye abonos a compras a crédito).
 */
export async function listCashPurchasesForDay(date: string) {
  const all = await db.purchase.findMany({
    where: { date, payments: { some: { account: "CASH", date } } },
    include: purchaseInclude,
    orderBy: { createdAt: "asc" },
  });
  const rows = all.filter((p) => {
    const relevant = p.status === "CANCELLED" ? p.payments : p.payments.filter((x) => !x.voidedAt);
    return (
      relevant.every((x) => x.account === "CASH" && x.date === date) &&
      relevant.reduce((s, x) => s + x.amountCents, 0) === p.totalCents
    );
  });
  const ids = [...new Set(rows.flatMap((r) => [r.createdById, r.cancelledById]).filter((x): x is string => !!x))];
  const users = ids.length ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    createdAt: r.createdAt.toISOString(),
    totalCents: r.totalCents,
    supplier: r.supplier?.name ?? null,
    note: r.note,
    items: r.lines.map(lineLabel),
    status: r.status,
    cancelReason: r.cancelReason,
    byName: names.get(r.createdById) ?? null,
    cancelledByName: r.cancelledById ? (names.get(r.cancelledById) ?? null) : null,
  }));
}

export type CashPurchaseRow = Awaited<ReturnType<typeof listCashPurchasesForDay>>[number];

/**
 * Anula, el MISMO día, una compra pagada solo desde la caja: anula sus pagos y la compra en una sola operación
 * (revierte el stock y deja de restar del cierre). Las demás compras se anulan en Compras (Admin).
 */
export async function voidCashPurchase(id: string, reason: string, userId: string, today = businessDate()) {
  const text = reasonInput.parse(reason);
  return runInTransaction(async (tx, publish) => {
    const p = await lockPurchase(tx, id);
    if (p.status === "CANCELLED") throw new DomainError("La compra ya está anulada.");
    const active = p.payments.filter((x) => !x.voidedAt);
    if (p.date !== today || active.length === 0 || active.some((x) => x.account !== "CASH" || x.date !== today)) {
      throw new DomainError("Desde la caja solo se anula una compra en efectivo de hoy. Las demás, en Compras.");
    }
    const now = new Date();
    for (const pay of active) {
      await tx.supplierPayment.update({ where: { id: pay.id }, data: { voidedAt: now, voidReason: text, voidedById: userId } });
      await publish("supplier_payment.changed", { purchaseId: id, paymentId: pay.id, voided: true });
    }
    await tx.purchase.update({ where: { id }, data: { status: "CANCELLED", cancelledAt: now, cancelReason: text, cancelledById: userId } });
    await publish("purchase.cancelled", { purchaseId: id, number: p.number, reason: text });
  });
}
