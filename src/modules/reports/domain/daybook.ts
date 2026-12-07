import { LEDGER_ACCOUNTS } from "@/core/money/accounts";
import type { MoneyAccount } from "@/generated/prisma/enums";

import type { Ledger, LedgerKind, LedgerLine } from "./cashbook";
import type { DateRange } from "./range";

/*
 * Cuaderno de caja (vista "por día" del libro de caja y bancos): la misma hoja que se llevaba a mano
 * (Fecha / Detalle / Ingreso / Egreso / Saldo), armada sola con lo que registra el sistema.
 * Por día: saldo al abrir, egresos (pagos a proveedores y comisiones), retiros y movimientos entre cuentas,
 * ventas por medio (el fiado se muestra pero NO es dinero), cobros de fiado y saldo al cerrar.
 * Pura (sin base) para poder probarla; los movimientos salen del libro (`buildLedger`).
 */

export type SaleMethod = "CASH" | "QR" | "CARD" | "PEYA" | "CREDIT";

export const DAYBOOK_SALE_LABEL: Record<SaleMethod, string> = {
  CASH: "Venta en efectivo",
  QR: "Venta por QR",
  CARD: "Venta con tarjeta",
  PEYA: "Venta PeYa",
  CREDIT: "Venta a crédito (fiado)",
};

/** Medios que se muestran siempre (como en el cuaderno), aunque el día esté en 0. PeYa solo si hubo. */
const ALWAYS_SHOWN: SaleMethod[] = ["CASH", "QR", "CARD", "CREDIT"];
const SALE_ORDER: SaleMethod[] = ["CASH", "QR", "CARD", "PEYA", "CREDIT"];

export type DaybookSale = {
  method: SaleMethod;
  label: string;
  cents: number;
  /** false = fiado: es venta del día, pero el dinero entra cuando se cobra. */
  isMoney: boolean;
};

/** Un renglón del día. `amountCents` con signo: + entra a la cuenta, − sale de la cuenta. */
export type DaybookEntry = {
  kind: LedgerKind;
  account: MoneyAccount;
  detail: string;
  items?: string | null;
  reference?: string | null;
  /** Medio corto para la columna "Medio" (Efectivo, Transferencia / QR, Tarjeta, Efectivo → Por depositar…). */
  medium: string;
  amountCents: number;
};

export type Balances = Record<MoneyAccount, number>;

export type DaybookDay = {
  date: string;
  /** Saldo de cada cuenta al empezar el día. */
  opening: Balances;
  openingTotalCents: number;
  /** Pagos a proveedores (compras y gastos operativos) y comisiones. */
  expenses: DaybookEntry[];
  expensesTotalCents: number;
  /** Retiros, alivios, depósitos, traspasos, saldos iniciales y diferencias: no son gasto. */
  moves: DaybookEntry[];
  sales: DaybookSale[];
  /** Ventas del día con todos los medios, fiado incluido (lo que se anotaba al margen). */
  salesTotalCents: number;
  creditCents: number;
  /** Cobros de fiados de días anteriores (dinero que entra). */
  collections: DaybookEntry[];
  /** Dinero que entró: ventas sin fiado + cobros de fiado. */
  moneyInCents: number;
  closing: Balances;
  closingTotalCents: number;
};

export type Daybook = {
  days: DaybookDay[];
  summary: {
    openingTotalCents: number;
    salesTotalCents: number;
    creditCents: number;
    moneyInCents: number;
    expensesTotalCents: number;
    closingTotalCents: number;
  };
};

/** Medio que se ve en la columna "Medio" según la cuenta. */
export const ACCOUNT_MEDIUM: Record<MoneyAccount, string> = {
  CASH: "Efectivo",
  BANK: "Banco (QR)",
  ATC_PEYA: "ATC / PeYa",
  PENDING_DEPOSIT: "Por depositar",
};

const EXPENSE_KINDS: LedgerKind[] = ["SUPPLIER_PAYMENT", "COMMISSION"];

const zero = (): Balances => Object.fromEntries(LEDGER_ACCOUNTS.map((a) => [a, 0])) as Balances;
const total = (b: Balances) => LEDGER_ACCOUNTS.reduce((s, a) => s + b[a], 0);

/** Arma un renglón; null = el otro lado de un movimiento entre cuentas (se muestra una sola vez). */
function entryOf(l: LedgerLine): DaybookEntry | null {
  const base = { kind: l.kind, account: l.account, detail: l.detail, items: l.items ?? null, reference: l.reference ?? null };
  switch (l.kind) {
    case "SUPPLIER_PAYMENT":
      // Como en el cuaderno: primero qué se compró; abajo, proveedor y n° de compra.
      return { ...base, detail: l.headline ?? l.detail, items: l.headline ? l.detail : base.items, medium: l.medium ?? ACCOUNT_MEDIUM[l.account], amountCents: l.amountCents };
    case "RELIEF":
      // El alivio son dos líneas (sale de Efectivo, entra a Por depositar): se muestra la de Efectivo.
      return l.account === "CASH" ? { ...base, medium: "Efectivo → Por depositar", amountCents: l.amountCents } : null;
    case "DEPOSIT":
      return l.account === "BANK" ? { ...base, medium: "Por depositar → Banco", amountCents: l.amountCents } : null;
    case "TRANSFER_IN":
      return null;
    default:
      return { ...base, medium: ACCOUNT_MEDIUM[l.account], amountCents: l.amountCents };
  }
}

/**
 * Agrupa el libro por día. `ledger` debe ser el de TODAS las cuentas para el mismo rango; `creditByDay`
 * son las ventas a crédito (fiado) de cada día. Solo salen los días con algún movimiento o venta.
 */
export function buildDaybook(input: { ledger: Ledger; range: DateRange; creditByDay: Map<string, number> }): Daybook {
  const balance = zero();
  for (const a of input.ledger.accounts) balance[a.account] = a.beforeCents;
  const openingTotalCents = total(balance);

  const byDay = new Map<string, LedgerLine[]>();
  for (const l of input.ledger.lines) {
    if (l.date < input.range.from || l.date > input.range.to) continue;
    byDay.set(l.date, [...(byDay.get(l.date) ?? []), l]);
  }
  for (const [day, cents] of input.creditByDay) {
    if (cents !== 0 && day >= input.range.from && day <= input.range.to && !byDay.has(day)) byDay.set(day, []);
  }

  const days: DaybookDay[] = [];
  for (const date of [...byDay.keys()].sort()) {
    const lines = byDay.get(date)!;
    const opening = { ...balance };
    const salesBy = new Map<SaleMethod, number>();
    const expenses: DaybookEntry[] = [];
    const moves: DaybookEntry[] = [];
    const collections: DaybookEntry[] = [];
    for (const l of lines) {
      balance[l.account] += l.amountCents;
      if (l.kind === "SALES") {
        const method = (l.method ?? "CASH") as SaleMethod;
        salesBy.set(method, (salesBy.get(method) ?? 0) + l.amountCents);
        continue;
      }
      const entry = entryOf(l);
      if (!entry) continue;
      if (l.kind === "COLLECTION") collections.push(entry);
      else if (EXPENSE_KINDS.includes(l.kind)) expenses.push(entry);
      else moves.push(entry);
    }
    const creditCents = input.creditByDay.get(date) ?? 0;
    if (creditCents) salesBy.set("CREDIT", creditCents);
    const sales: DaybookSale[] = SALE_ORDER.filter((m) => ALWAYS_SHOWN.includes(m) || (salesBy.get(m) ?? 0) !== 0).map((m) => ({
      method: m,
      label: DAYBOOK_SALE_LABEL[m],
      cents: salesBy.get(m) ?? 0,
      isMoney: m !== "CREDIT",
    }));
    const salesTotalCents = sales.reduce((s, x) => s + x.cents, 0);
    const moneyInCents = sales.filter((s) => s.isMoney).reduce((s, x) => s + x.cents, 0) + collections.reduce((s, c) => s + c.amountCents, 0);
    days.push({
      date,
      opening,
      openingTotalCents: total(opening),
      expenses,
      expensesTotalCents: -expenses.reduce((s, e) => s + e.amountCents, 0),
      moves,
      sales,
      salesTotalCents,
      creditCents,
      collections,
      moneyInCents,
      closing: { ...balance },
      closingTotalCents: total(balance),
    });
  }

  const sum = (k: "salesTotalCents" | "creditCents" | "moneyInCents" | "expensesTotalCents") => days.reduce((s, d) => s + d[k], 0);
  return {
    days,
    summary: {
      openingTotalCents,
      salesTotalCents: sum("salesTotalCents"),
      creditCents: sum("creditCents"),
      moneyInCents: sum("moneyInCents"),
      expensesTotalCents: sum("expensesTotalCents"),
      closingTotalCents: total(balance),
    },
  };
}

const WEEKDAYS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];

/** "2026-11-16" → "Lunes 16/11/2026" (el día de negocio ya está en hora de La Paz). */
export function dayTitle(day: string): string {
  const weekday = WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()];
  return `${weekday} ${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;
}
