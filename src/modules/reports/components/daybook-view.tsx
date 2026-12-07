import { ExportButtons } from "@/components/shell/export-buttons";
import { formatMoney } from "@/core/money";
import { LEDGER_ACCOUNTS, MONEY_ACCOUNT_LABEL } from "@/core/money/accounts";
import { cn } from "@/lib/utils";

import { dayTitle, type Balances, type DaybookEntry } from "../domain/daybook";
import type { DateRange } from "../domain/range";
import { getDaybook } from "../services/cashbook";
import { RangeFilter } from "./range-filter";
import { Stat } from "./stat";

const th = "p-2 font-medium";
const money = (cents: number) => (cents < 0 ? `− ${formatMoney(-cents)}` : formatMoney(cents));
const shortDate = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;
const inCls = "p-2 text-right text-green-700 dark:text-green-400";
const outCls = "p-2 text-right text-red-700 dark:text-red-400";

/** "Efectivo 9,70 · Banco (QR) 523,00" (solo cuentas con saldo). */
function balancesText(b: Balances) {
  const parts = LEDGER_ACCOUNTS.filter((a) => b[a] !== 0).map((a) => `${MONEY_ACCOUNT_LABEL[a]} ${money(b[a])}`);
  return parts.length ? parts.join(" · ") : "Todas las cuentas en 0";
}

function SectionRow({ title }: { title: string }) {
  return (
    <tr>
      <td colSpan={4} className="bg-muted/40 px-2 py-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {title}
      </td>
    </tr>
  );
}

function EntryRow({ e, neutral }: { e: DaybookEntry; neutral?: boolean }) {
  return (
    <tr className={cn((e.kind === "CASH_DIFFERENCE" || e.kind === "DEPOSIT_DIFFERENCE") && "bg-yellow-50 dark:bg-yellow-950/40")}>
      <td className="p-2">
        <span className="font-medium">{e.detail}</span>
        {e.items && <span className="block text-xs text-muted-foreground">{e.items}</span>}
        {e.reference && <span className="block text-xs text-muted-foreground">N° {e.reference}</span>}
      </td>
      <td className="p-2 whitespace-nowrap text-muted-foreground">{e.medium}</td>
      <td className={neutral ? "p-2 text-right" : inCls}>{e.amountCents > 0 ? formatMoney(e.amountCents) : ""}</td>
      <td className={neutral ? "p-2 text-right" : outCls}>{e.amountCents < 0 ? formatMoney(-e.amountCents) : ""}</td>
    </tr>
  );
}

/** Cuaderno de caja: el libro agrupado por día, como la hoja que se llevaba a mano. */
export async function DaybookView({ range }: { range: DateRange }) {
  const book = await getDaybook(range);
  const { summary } = book;
  return (
    <div className="space-y-4">
      <RangeFilter range={range} keep={{ vista: "dia" }} basePath="/caja-bancos" />
      <ExportButtons report="cuaderno-caja" params={{ desde: range.from, hasta: range.to }} />
      <p className="text-sm text-muted-foreground">
        {range.from === range.to ? shortDate(range.from) : `Del ${shortDate(range.from)} al ${shortDate(range.to)}`} · egresos = pagos a
        proveedores por la fecha del pago (compras y gastos operativos) · el fiado se anota como venta del día pero entra a caja recién
        cuando se cobra · retiros y depósitos mueven plata entre cuentas, no son gasto.
      </p>
      {book.missingOpenings.length > 0 && (
        <p className="rounded-lg border border-yellow-400 bg-yellow-50 p-3 text-sm text-yellow-950 dark:bg-yellow-950 dark:text-yellow-100">
          Falta el saldo inicial de: {book.missingOpenings.map((a) => MONEY_ACCOUNT_LABEL[a]).join(", ")}. Sin él, esa cuenta empieza en 0
          desde el primer movimiento.
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Saldo al inicio" value={money(summary.openingTotalCents)} />
        <Stat label="Ventas (con fiado)" value={formatMoney(summary.salesTotalCents)} />
        <Stat label="Dinero que entró" value={formatMoney(summary.moneyInCents)} />
        <Stat label="Egresos" value={formatMoney(summary.expensesTotalCents)} tone="danger" />
        <Stat label="Saldo al final" value={money(summary.closingTotalCents)} />
      </div>

      {book.days.length === 0 && <p className="rounded-lg border p-6 text-center text-muted-foreground">No hay movimientos en este período.</p>}

      {book.days.map((d) => (
        <section key={d.date} className="overflow-hidden rounded-lg border">
          <header className="flex flex-wrap items-baseline justify-between gap-2 border-b bg-muted/50 px-3 py-2">
            <h2 className="font-semibold">{dayTitle(d.date)}</h2>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums">
              <span>
                Ventas del día <strong>{formatMoney(d.salesTotalCents)}</strong>
              </span>
              <span>
                Egresos <strong className="text-red-700 dark:text-red-400">{formatMoney(d.expensesTotalCents)}</strong>
              </span>
            </div>
          </header>
          <div className="overflow-x-auto">
            <table className="w-full min-w-2xl text-sm">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className={th}>Detalle</th>
                  <th className={th}>Medio</th>
                  <th className={`${th} w-28 text-right`}>Ingreso</th>
                  <th className={`${th} w-28 text-right`}>Egreso</th>
                </tr>
              </thead>
              <tbody className="divide-y tabular-nums">
                <tr className="bg-muted/20">
                  <td className="p-2" colSpan={2}>
                    <span className="font-medium">Saldo al abrir: {money(d.openingTotalCents)}</span>
                    <span className="block text-xs text-muted-foreground">{balancesText(d.opening)}</span>
                  </td>
                  <td className="p-2" />
                  <td className="p-2" />
                </tr>

                {d.expenses.length > 0 && <SectionRow title="Egresos" />}
                {d.expenses.map((e, i) => (
                  <EntryRow key={`e${i}`} e={e} />
                ))}

                {d.moves.length > 0 && <SectionRow title="Retiros y movimientos entre cuentas (no son gasto)" />}
                {d.moves.map((e, i) => (
                  <EntryRow key={`m${i}`} e={e} neutral />
                ))}

                <SectionRow title="Ventas del día" />
                {d.sales.map((s) => (
                  <tr key={s.method} className={cn(!s.isMoney && "text-muted-foreground")}>
                    <td className="p-2">
                      <span className="font-medium">{s.label}</span>
                      {!s.isMoney && <span className="block text-xs">No es dinero: entra a caja cuando se cobra</span>}
                    </td>
                    <td className="p-2" />
                    <td className={s.isMoney ? inCls : "p-2 text-right italic"}>{s.cents ? formatMoney(s.cents) : "—"}</td>
                    <td className="p-2" />
                  </tr>
                ))}

                {d.collections.length > 0 && <SectionRow title="Cobros de fiado" />}
                {d.collections.map((e, i) => (
                  <EntryRow key={`c${i}`} e={e} />
                ))}
              </tbody>
              <tfoot className="border-t-2 tabular-nums">
                <tr className="font-semibold">
                  <td className="p-2" colSpan={2}>
                    Total del día
                    <span className="block text-xs font-normal text-muted-foreground">
                      Ventas {formatMoney(d.salesTotalCents)}
                      {d.creditCents ? ` (fiado ${formatMoney(d.creditCents)})` : ""} · dinero que entró {formatMoney(d.moneyInCents)}
                    </span>
                  </td>
                  <td className={inCls}>{formatMoney(d.moneyInCents)}</td>
                  <td className={outCls}>{formatMoney(d.expensesTotalCents)}</td>
                </tr>
                <tr className="bg-muted/20">
                  <td className="p-2" colSpan={4}>
                    <span className="font-semibold">Saldo al cerrar: {money(d.closingTotalCents)}</span>
                    <span className="block text-xs text-muted-foreground">{balancesText(d.closing)}</span>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>
      ))}
    </div>
  );
}
