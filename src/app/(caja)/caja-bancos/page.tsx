import Link from "next/link";

import { requireModule } from "@/components/shell/require-module";
import { can } from "@/core/auth/permissions";
import { requirePermission } from "@/core/auth/server";
import { isLedgerAccount } from "@/core/money/accounts";
import { businessDate } from "@/core/time";
import { cn } from "@/lib/utils";
import { CashbookView, DaybookView, parseReportRange, weekStart } from "@/modules/reports";
import { TreasuryRecords } from "@/modules/treasury";

const tab = (active: boolean) =>
  cn("rounded-full border px-4 py-2 text-sm font-medium", active ? "border-primary bg-primary text-primary-foreground" : "bg-card");

export default async function CajaBancosPage({ searchParams }: PageProps<"/caja-bancos">) {
  requireModule("treasury");
  const session = await requirePermission("cashbook.view");
  const params = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
  // Vista "Por día" (cuaderno, por defecto: la semana en curso) o "Movimientos" (por defecto: el mes en curso).
  const byDay = one(params.vista) !== "movimientos";
  const today = businessDate();
  const defaultFrom = byDay ? weekStart(today) : `${today.slice(0, 8)}01`;
  const range = parseReportRange({ desde: one(params.desde) ?? (one(params.hasta) ? undefined : defaultFrom), hasta: one(params.hasta) ?? today });
  const cuenta = one(params.cuenta);
  const href = (vista: "dia" | "movimientos") => `/caja-bancos?${new URLSearchParams({ vista, desde: range.from, hasta: range.to })}`;
  return (
    <div className="max-w-6xl space-y-6">
      <h1 className="text-2xl font-bold">Libro de caja y bancos</h1>
      <nav className="flex flex-wrap gap-2" aria-label="Vista">
        <Link href={href("dia")} className={tab(byDay)} aria-current={byDay ? "page" : undefined}>
          Por día (cuaderno)
        </Link>
        <Link href={href("movimientos")} className={tab(!byDay)} aria-current={!byDay ? "page" : undefined}>
          Movimientos por cuenta
        </Link>
      </nav>
      {byDay ? <DaybookView range={range} /> : <CashbookView range={range} account={isLedgerAccount(cuenta) ? cuenta : null} />}
      <TreasuryRecords range={range} canManage={can(session, "cashbook.manage")} />
    </div>
  );
}
