import { Button } from "@repo/ui/button";
import type {
  CredoStatsRange,
  SuperadminCredoApplication,
  SuperadminCredoStats,
} from "@/app/actions/superadmin";
import { Link } from "@/i18n/navigation.server";
import { ShopCommissionCard } from "./shop-commission";

const TZ = "Asia/Tbilisi";

const RANGES: Array<{ value: CredoStatsRange; label: string }> = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
];

const VARIANT_LABELS: Record<string, string> = {
  zero: "Dayavi (0%)",
  standard: "Credo installments",
};

const gel = (value: number) =>
  `₾${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const when = (value: string | null | undefined) =>
  value
    ? new Date(value).toLocaleString("en-GB", {
        timeZone: TZ,
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "—";

const day = (value: string) =>
  new Date(value).toLocaleDateString("en-GB", { timeZone: TZ, dateStyle: "medium" });

// YYYY-MM-DD in Tbilisi time, for the native date input.
const isoDay = (value: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(value));

function periodLabel({ range, period }: SuperadminCredoStats) {
  if (range === "day") return day(period.start);
  // The end is exclusive; show the last included day.
  const lastDay = new Date(new Date(period.end).getTime() - 1).toISOString();
  return `${day(period.start)} – ${day(lastDay)}`;
}

type Outcome = "approved" | "rejected" | "canceled" | "pending";

function outcomeOf(app: SuperadminCredoApplication): Outcome {
  if (app.approvedAt) return "approved";
  if (app.statusId === 6) return "rejected";
  if (app.statusId === 7) return "canceled";
  return "pending";
}

const OUTCOME_STYLES: Record<Outcome, string> = {
  approved: "bg-emerald-100 text-emerald-700",
  rejected: "bg-rose-100 text-rose-700",
  canceled: "bg-slate-200 text-slate-700",
  pending: "bg-amber-100 text-amber-700",
};

function StatusBadge({ app }: { app: SuperadminCredoApplication }) {
  const outcome = outcomeOf(app);
  const name = app.statusName ?? "Not checked yet";
  const wasApproved = outcome === "approved" && (app.statusId === 6 || app.statusId === 7);
  return (
    <span
      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${OUTCOME_STYLES[outcome]}`}
    >
      {wasApproved ? `${name} (was approved)` : name}
    </span>
  );
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="break-words text-slate-900">{value || "—"}</dd>
    </div>
  );
}

function Json({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="space-y-1">
      <p className="text-xs text-slate-500">{label}</p>
      <pre className="max-h-48 overflow-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">
        {value === null || value === undefined ? "—" : JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}

// Approved cart applications must have local orders; anything else needs attention.
function OrderBadge({ app }: { app: SuperadminCredoApplication }) {
  if (app.orders.length > 0) {
    return (
      <span className="text-xs font-medium text-emerald-700">
        {app.orders.length === 1 ? "1 order" : `${app.orders.length} orders`}
      </span>
    );
  }
  if (app.approvedAt && app.cartId) {
    return <span className="text-xs font-semibold text-rose-700">No order</span>;
  }
  return <span className="text-xs text-slate-400">—</span>;
}

function LocalOrders({ app }: { app: SuperadminCredoApplication }) {
  let content: React.ReactNode;
  if (app.orders.length > 0) {
    content = (
      <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
        {app.orders.map((order) => (
          <li
            key={order.id}
            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
          >
            <Link
              href={`/admin/${order.shopSlug}/orders`}
              className="font-medium text-emerald-700 hover:underline"
            >
              {order.shopName}
            </Link>
            <span className="font-mono text-xs text-slate-500">{order.id}</span>
            <span className="text-slate-700">{order.status ?? "—"}</span>
            <span className="tabular-nums">{gel(Number(order.total))}</span>
          </li>
        ))}
      </ul>
    );
  } else if (app.orderError) {
    content = (
      <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">
        Credo approved this application, but no order was created: {app.orderError}. The sync keeps
        retrying. If the customer already paid another way, cancel or refund with Credo.
      </p>
    );
  } else if (!app.cartId) {
    content = (
      <p className="text-slate-600">
        Custom checkout basket (not catalog items), so no local order is created.
      </p>
    );
  } else if (app.approvedAt) {
    content = <p className="text-rose-700">Approved; the order is created on the next sync.</p>;
  } else {
    content = <p className="text-slate-600">Created automatically once Credo approves.</p>;
  }
  return (
    <div className="space-y-1">
      <p className="text-xs text-slate-500">Local orders</p>
      {content}
    </div>
  );
}

function ApplicationRow({ app }: { app: SuperadminCredoApplication }) {
  const request = app.request ?? {};
  const meta = request.meta ?? {};
  return (
    <details className="group border-b border-slate-100 last:border-b-0">
      <summary className="grid cursor-pointer list-none grid-cols-2 gap-x-4 gap-y-1 px-2 py-3 text-sm hover:bg-slate-50 md:grid-cols-[10rem_1fr_10rem_7rem_12rem_5rem]">
        <span className="tabular-nums text-slate-600">{when(app.createdAt)}</span>
        <span className="truncate font-medium text-slate-900">
          {request.clientFullName ?? "—"}
          {request.mobile && (
            <span className="ml-2 font-normal text-slate-500">{request.mobile}</span>
          )}
        </span>
        <span className="text-slate-600">{VARIANT_LABELS[app.variant] ?? app.variant}</span>
        <span className="tabular-nums font-semibold text-slate-900 md:text-right">
          {gel(app.amount)}
        </span>
        <span>
          <StatusBadge app={app} />
        </span>
        <span>
          <OrderBadge app={app} />
        </span>
      </summary>

      <div className="space-y-4 bg-slate-50 px-4 py-4 text-sm">
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field
            label="Order code"
            value={<span className="font-mono text-xs">{app.orderCode}</span>}
          />
          <Field
            label="Cart ID"
            value={app.cartId && <span className="font-mono text-xs">{app.cartId}</span>}
          />
          <Field
            label="Source"
            value={app.source === "custom" ? "Custom checkout" : "Cart checkout"}
          />
          <Field label="Credo shop ID" value={request.merchantId} />
          <Field label="Customer" value={request.clientFullName} />
          <Field label="Mobile" value={request.mobile} />
          <Field label="Email" value={request.email} />
          <Field label="Address" value={request.factAddress} />
          <Field label="iMall account" value={app.accountEmail} />
          <Field
            label="Shop"
            value={[meta.mediatorShopName, meta.mediatorShopNumber].filter(Boolean).join(" #")}
          />
          <Field
            label="Term"
            value={request.installmentLength ? `${request.installmentLength} months` : null}
          />
          <Field label="Amount" value={gel(app.amount)} />
          <Field label="Approved at" value={app.approvedAt && when(app.approvedAt)} />
          <Field label="Last checked with Credo" value={app.checkedAt && when(app.checkedAt)} />
        </dl>

        {request.products && request.products.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs text-slate-500">Items sent to Credo</p>
            <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
              {request.products.map((item) => (
                <li key={item.id} className="flex justify-between gap-4 px-3 py-2">
                  <span>
                    {item.title} × {item.amount}
                  </span>
                  <span className="tabular-nums">{gel((item.price * item.amount) / 100)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <LocalOrders app={app} />

        <div className="space-y-1">
          <p className="text-xs text-slate-500">Credo status history</p>
          {app.statusHistory.length === 0 ? (
            <p className="text-slate-600">No status received from Credo yet.</p>
          ) : (
            <ol className="space-y-1">
              {app.statusHistory.map((entry) => (
                <li key={`${entry.at}-${entry.statusName}`} className="flex gap-3">
                  <span className="w-44 shrink-0 tabular-nums text-slate-600">
                    {when(entry.at)}
                  </span>
                  <span className="font-medium">
                    {entry.statusName}
                    {entry.statusId !== null && (
                      <span className="ml-1 font-normal text-slate-500">({entry.statusId})</span>
                    )}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>

        <div className="grid gap-3 lg:grid-cols-2">
          <Json label="Credo reply when the application was opened" value={app.response} />
          <Json label="Latest Credo status reply" value={app.statusRaw} />
        </div>
      </div>
    </details>
  );
}

export function CredoStats({ stats, date }: { stats: SuperadminCredoStats; date?: string }) {
  const { total } = stats;
  const summary = [
    { label: "Opened", count: total.opened, amount: total.openedAmount, tone: "text-slate-900" },
    {
      label: "Approved",
      count: total.approved,
      amount: total.approvedAmount,
      tone: "text-emerald-700",
    },
    {
      label: "Rejected",
      count: total.rejected,
      amount: total.rejectedAmount,
      tone: "text-rose-700",
    },
    {
      label: "Canceled",
      count: total.canceled,
      amount: total.canceledAmount,
      tone: "text-slate-700",
    },
    {
      label: "Awaiting decision",
      count: total.pending,
      amount: total.pendingAmount,
      tone: "text-amber-700",
    },
  ];

  return (
    <section className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Credo installments</h2>
          <p className="text-sm text-slate-600">
            {periodLabel(stats)} · applications opened in this period, Tbilisi time
          </p>
        </div>
        <form method="get" className="flex flex-wrap items-end gap-2 text-sm">
          <label className="space-y-1">
            <span className="block text-xs text-slate-500">Period</span>
            <select
              name="range"
              defaultValue={stats.range}
              className="h-9 rounded-md border border-slate-300 bg-white px-2"
            >
              {RANGES.map((range) => (
                <option key={range.value} value={range.value}>
                  {range.label}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="block text-xs text-slate-500">Containing date</span>
            <input
              type="date"
              name="date"
              defaultValue={date ?? isoDay(stats.period.start)}
              className="h-9 rounded-md border border-slate-300 bg-white px-2"
            />
          </label>
          <Button type="submit" size="sm">
            Show
          </Button>
        </form>
      </div>

      <dl className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {summary.map((item) => (
          <div key={item.label} className="rounded-xl bg-slate-50 px-4 py-3">
            <dt className="text-xs font-medium text-slate-500">{item.label}</dt>
            <dd className={`mt-1 text-2xl font-semibold tabular-nums ${item.tone}`}>
              {item.count}
            </dd>
            <dd className="text-sm tabular-nums text-slate-600">{gel(item.amount)}</dd>
          </div>
        ))}
      </dl>

      <ShopCommissionCard commission={stats.commission} />

      {total.approvedWithoutOrder > 0 && (
        <p className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {total.approvedWithoutOrder} approved{" "}
          {total.approvedWithoutOrder === 1 ? "application has" : "applications have"} no local
          order. Rows marked "No order" below show why.
        </p>
      )}

      {stats.applications.length === 0 ? (
        <p className="text-sm text-slate-500">No Credo applications opened in this period.</p>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-slate-500">
            {stats.applicationsTruncated
              ? `Showing the latest ${stats.applications.length} of ${total.opened}. Pick a shorter period to see all.`
              : `${stats.applications.length} applications. Click a row for every detail Credo and checkout gave us.`}
          </p>
          <div className="rounded-xl border border-slate-200">
            {stats.applications.map((app) => (
              <ApplicationRow key={app.orderCode} app={app} />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
