import type { ShopCommission } from "@/app/actions/superadmin";

const SOURCE_LABELS: Record<ShopCommission["sources"][number]["source"], string> = {
  zero: "Dayavi",
  standard: "Credo installments",
  keepz: "Keepz",
};

const gel = (value: number) =>
  `₾${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const percent = (rate: number) => `${+(rate * 100).toFixed(2)}%`;

// Buckets are Tbilisi local time without an offset; format them as-is (read as UTC).
const bucketDate = (bucket: string) => new Date(`${bucket}:00Z`);
const fmt = (bucket: string, options: Intl.DateTimeFormatOptions) =>
  bucketDate(bucket).toLocaleString("en-GB", { timeZone: "UTC", ...options });

function axisLabel(bucket: string, unit: ShopCommission["unit"]) {
  if (unit === "hour") return fmt(bucket, { hour: "2-digit", minute: "2-digit" });
  if (unit === "month") return fmt(bucket, { month: "short" });
  return fmt(bucket, { day: "numeric", month: "short" });
}

function tooltipLabel(bucket: string, unit: ShopCommission["unit"]) {
  if (unit === "hour") {
    return fmt(bucket, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  }
  if (unit === "month") return fmt(bucket, { month: "long", year: "numeric" });
  return fmt(bucket, { weekday: "short", day: "numeric", month: "short" });
}

// Show ~6 x-axis labels whatever the bucket count.
const labelEvery = (count: number) => Math.max(1, Math.ceil(count / 6));

const W = 1000;
const H = 220;
const PAD = { top: 16, right: 16, bottom: 28, left: 72 };

function CommissionChart({ commission }: { commission: ShopCommission }) {
  const { series, unit } = commission;
  const max = Math.max(...series.map((point) => point.commission), 0);
  const yMax = max > 0 ? max * 1.15 : 1;
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const slot = plotW / Math.max(series.length, 1);
  const x = (i: number) => PAD.left + slot * i + slot / 2;
  const y = (value: number) => PAD.top + plotH - (value / yMax) * plotH;
  const baseline = PAD.top + plotH;

  // Only buckets that have started; the rest of the axis stays empty.
  const drawn = series.flatMap((point, i) => (point.future ? [] : [{ ...point, i }]));
  const line = drawn.map(
    (point, k) => `${k === 0 ? "M" : "L"}${x(point.i)},${y(point.commission)}`,
  );
  const first = drawn[0]?.i ?? 0;
  const last = drawn[drawn.length - 1]?.i ?? 0;
  const area = `${line.join(" ")} L${x(last)},${baseline} L${x(first)},${baseline} Z`;
  const ticks = max > 0 ? [0, yMax / 2, yMax] : [0];
  const every = labelEvery(series.length);

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="h-auto w-full"
      role="img"
      aria-label={`Shop commission per ${unit}, total ${gel(commission.total)}`}
    >
      {ticks.map((tick) => (
        <g key={tick}>
          <line
            x1={PAD.left}
            x2={W - PAD.right}
            y1={y(tick)}
            y2={y(tick)}
            className="stroke-slate-200"
            strokeWidth={1}
          />
          <text
            x={PAD.left - 8}
            y={y(tick)}
            textAnchor="end"
            dominantBaseline="middle"
            className="fill-slate-500 text-[11px] tabular-nums"
          >
            {gel(tick)}
          </text>
        </g>
      ))}

      {drawn.length > 0 && <path d={area} className="fill-emerald-500/10" />}
      <path
        d={line.join(" ")}
        fill="none"
        className="stroke-emerald-600"
        strokeWidth={2}
        strokeLinejoin="round"
        strokeLinecap="round"
      />

      {series.map((point, i) => (
        <g key={point.bucket} className="group">
          {i % every === 0 && (
            <text
              x={x(i)}
              y={H - 8}
              textAnchor="middle"
              className="fill-slate-500 text-[11px] tabular-nums"
            >
              {axisLabel(point.bucket, unit)}
            </text>
          )}
          {point.commission > 0 && (
            <circle
              cx={x(i)}
              cy={y(point.commission)}
              r={4}
              className="fill-white stroke-emerald-600"
              strokeWidth={2}
            />
          )}
          {/* Hit target wider than the mark; native tooltip on hover/focus. */}
          <rect
            x={x(i) - slot / 2}
            y={PAD.top}
            width={slot}
            height={plotH}
            className="fill-transparent group-hover:fill-slate-900/5"
          >
            <title>{`${tooltipLabel(point.bucket, unit)}: ${point.future ? "not started yet" : gel(point.commission)}`}</title>
          </rect>
        </g>
      ))}
    </svg>
  );
}

export function ShopCommissionCard({ commission }: { commission: ShopCommission }) {
  const totals = commission.sources.reduce(
    (sum, row) => ({
      income: sum.income + row.income,
      bankFee: sum.bankFee + row.bankFee,
    }),
    { income: 0, bankFee: 0 },
  );

  return (
    <section className="space-y-4 rounded-xl border-2 border-emerald-600/70 p-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Shop commission</h3>
          <p className="text-xs text-slate-500">
            (income − bank fee) × {percent(commission.rate)}. Income is Credo-approved applications
            (not later cancelled) and completed Keepz orders. Hover a point for its value.
          </p>
        </div>
        <p className="text-3xl font-semibold tabular-nums text-slate-900">
          {gel(commission.total)}
        </p>
      </div>

      <CommissionChart commission={commission} />

      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead className="text-left text-xs text-slate-500">
            <tr>
              <th className="py-1.5 pr-4 font-medium">Source</th>
              <th className="py-1.5 pr-4 text-right font-medium">Income</th>
              <th className="py-1.5 pr-4 text-right font-medium">Bank fee</th>
              <th className="py-1.5 text-right font-medium">Shop commission</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 tabular-nums">
            {commission.sources.map((row) => (
              <tr key={row.source}>
                <td className="py-1.5 pr-4 text-slate-900">{SOURCE_LABELS[row.source]}</td>
                <td className="py-1.5 pr-4 text-right">{gel(row.income)}</td>
                <td className="py-1.5 pr-4 text-right text-slate-600">
                  {gel(row.bankFee)}{" "}
                  <span className="text-xs text-slate-400">({percent(row.bankFeeRate)})</span>
                </td>
                <td className="py-1.5 text-right">{gel(row.shopCommission)}</td>
              </tr>
            ))}
            <tr className="font-semibold text-slate-900">
              <td className="py-1.5 pr-4">Total</td>
              <td className="py-1.5 pr-4 text-right">{gel(totals.income)}</td>
              <td className="py-1.5 pr-4 text-right">{gel(totals.bankFee)}</td>
              <td className="py-1.5 text-right">{gel(commission.total)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
