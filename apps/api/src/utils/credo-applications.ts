import { carts, credoApplications, db, orders, tenants, users } from "@repo/db";
import { and, desc, eq, gte, isNotNull, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import {
  type CredoInstallmentStatusResult,
  fetchCredoInstallmentStatus,
} from "../integrations/credo-installments";
import { type CheckoutResult, completeCartCheckout } from "./cart-checkout";
import { logger } from "./logger";

export const CREDO_APPROVED_STATUS_IDS = new Set([3, 4, 12, 5]);
const CREDO_REJECTED_STATUS_ID = 6;
const CREDO_CANCELED_STATUS_ID = 7;
const CREDO_FINAL_STATUS_IDS = [5, CREDO_REJECTED_STATUS_ID, CREDO_CANCELED_STATUS_ID];
const SYNC_INTERVAL_MS = 10 * 60_000;
const SYNC_BATCH_SIZE = 50;

export const CREDO_STATS_RANGES = ["day", "week", "month", "year"] as const;
export type CredoStatsRange = (typeof CREDO_STATS_RANGES)[number];

// Tracking must never block or fail the checkout itself.
export async function recordCredoApplication(input: {
  orderCode: string;
  variant: "zero" | "standard";
  source: "cart" | "custom";
  cartId?: string;
  amount: number;
  request: Record<string, unknown>;
  response: unknown;
}) {
  try {
    await db
      .insert(credoApplications)
      .values({ ...input, amount: input.amount.toFixed(2) })
      .onConflictDoNothing();
  } catch (error) {
    logger.error("[Credo] Failed to record application", {
      orderCode: input.orderCode,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function saveCredoApplicationStatus(
  orderCode: string,
  status: CredoInstallmentStatusResult,
) {
  const a = credoApplications;
  const approved = CREDO_APPROVED_STATUS_IDS.has(status.statusId ?? 0);
  const statusName = status.statusName.slice(0, 64);
  try {
    await db
      .update(a)
      .set({
        statusId: status.statusId,
        statusName,
        statusRaw: status.raw ?? null,
        checkedAt: new Date(),
        // SET expressions read the old row, so this compares against the previous status.
        statusHistory: sql`case
          when ${a.statusId} is distinct from ${status.statusId}::int
            or ${a.statusName} is distinct from ${statusName}::text
          then ${a.statusHistory} || jsonb_build_array(jsonb_build_object(
            'statusId', ${status.statusId}::int, 'statusName', ${statusName}::text, 'at', now()))
          else ${a.statusHistory} end`,
        // "Ever approved": a later cancel keeps the original approval time.
        ...(approved ? { approvedAt: sql`coalesce(${credoApplications.approvedAt}, now())` } : {}),
      })
      .where(eq(credoApplications.orderCode, orderCode));
  } catch (error) {
    logger.error("[Credo] Failed to save application status", {
      orderCode,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function toInstallmentFlowStage(
  statusId: number | null,
  fallback: string | null,
): string | null {
  if (statusId === 5) return "completed";
  if (statusId === 12) return "pending";
  if (statusId === 3 || statusId === 4) return "approved";
  if (statusId === 6) return "rejected";
  if (statusId === 7) return "cancelled";
  return fallback;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The catalog items Credo approved (shipping/commission lines are not variants).
// Credo prices are in tetri.
export function credoSnapshotItems(request: unknown) {
  const products = (request as { products?: unknown } | null)?.products;
  if (!Array.isArray(products)) return undefined;
  const items = products.flatMap((product) => {
    const { id, amount, price } = (product ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || !UUID_PATTERN.test(id)) return [];
    if (typeof amount !== "number" || typeof price !== "number") return [];
    return [{ variantId: id, qty: amount, unitPrice: (price / 100).toFixed(2) }];
  });
  return items.length > 0 ? items : undefined;
}

const errorMessage = async (error: unknown) =>
  error instanceof Response
    ? `${error.status}: ${await error.text().catch(() => "")}`
    : error instanceof Error
      ? error.message
      : String(error);

async function setOrderError(orderCode: string, message: string | null) {
  await db
    .update(credoApplications)
    .set({ orderError: message })
    .where(
      and(
        eq(credoApplications.orderCode, orderCode),
        message === null ? isNotNull(credoApplications.orderError) : undefined,
      ),
    );
}

const hasOrders = async (orderCode: string) =>
  (
    await db
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.installmentOrderCode, orderCode))
      .limit(1)
  ).length > 0;

type CredoOrderSync = { checkoutCompleted: boolean; orders: CheckoutResult["orders"] | null };

// Mirror a Credo status onto local orders: create them on approval (from the basket Credo
// approved), complete them on 5, cancel them on 6/7. Failures are stored on the application
// as `order_error`, shown in superadmin, and retried by the sync.
async function syncCredoOrders(
  orderCode: string,
  status: CredoInstallmentStatusResult,
  fallbackCartId?: string,
): Promise<CredoOrderSync> {
  const existing = await db
    .select({
      id: orders.id,
      status: orders.status,
      installmentFlowStage: orders.installmentFlowStage,
      installmentStatusId: orders.installmentStatusId,
      installmentStatusName: orders.installmentStatusName,
    })
    .from(orders)
    .where(eq(orders.installmentOrderCode, orderCode));

  if (existing.length > 0) {
    let completed = false;
    for (const order of existing) {
      const unchanged =
        order.installmentStatusId === status.statusId &&
        order.installmentStatusName === status.statusName;
      if (!unchanged) {
        const patch: Partial<typeof orders.$inferInsert> = {
          installmentStatusId: status.statusId,
          installmentStatusName: status.statusName,
          installmentFlowStage: toInstallmentFlowStage(status.statusId, order.installmentFlowStage),
        };
        if (status.statusId === 5 && order.status !== "completed") {
          patch.status = "completed";
          patch.installmentDeliveredAt = new Date();
          patch.installmentVerificationCode = null;
        } else if (
          (status.statusId === CREDO_REJECTED_STATUS_ID ||
            status.statusId === CREDO_CANCELED_STATUS_ID) &&
          order.status !== "completed"
        ) {
          patch.status = "cancelled";
        }
        await db.update(orders).set(patch).where(eq(orders.id, order.id));
        completed ||= patch.status === "completed";
      }
      completed ||= order.status === "completed";
    }
    await setOrderError(orderCode, null);
    return { checkoutCompleted: completed, orders: null };
  }

  if (!CREDO_APPROVED_STATUS_IDS.has(status.statusId ?? 0)) {
    return { checkoutCompleted: false, orders: null };
  }

  const [application] = await db
    .select({ cartId: credoApplications.cartId, request: credoApplications.request })
    .from(credoApplications)
    .where(eq(credoApplications.orderCode, orderCode))
    .limit(1);
  const cartId = application?.cartId ?? fallbackCartId;
  // Custom checkout baskets are free-form (no catalog items), so there is no local order.
  if (!cartId) return { checkoutCompleted: false, orders: null };

  const [cart] = await db
    .select({ status: carts.status, userId: carts.userId })
    .from(carts)
    .where(eq(carts.id, cartId))
    .limit(1);
  if (cart?.status !== "open") {
    // A concurrent sync (status route + worker) may have just created the orders.
    if (await hasOrders(orderCode)) return { checkoutCompleted: true, orders: null };
    await setOrderError(
      orderCode,
      cart ? `Cart was already ${cart.status} before Credo approved` : "Cart no longer exists",
    );
    return { checkoutCompleted: false, orders: null };
  }

  const flowStage = toInstallmentFlowStage(status.statusId, "approved") ?? "approved";
  try {
    // The cart owner is passed as the acting user: the signed order code already ties this
    // application to the cart, and the sync has no request user.
    const result = await completeCartCheckout(cartId, cart.userId ?? null, {
      paymentMethod: "installments_credo",
      orderStatus: flowStage === "completed" ? "completed" : "approved",
      installmentOrderCode: orderCode,
      installmentStatusId: status.statusId,
      installmentStatusName: status.statusName,
      installmentFlowStage: flowStage,
      items: credoSnapshotItems(application?.request),
      allowOversell: true,
    });
    await setOrderError(orderCode, null);
    logger.info("[Credo] Created local orders for approved application", {
      orderCode,
      orders: result.orders.map((order) => order.orderId),
    });
    return { checkoutCompleted: true, orders: result.orders };
  } catch (error) {
    if (await hasOrders(orderCode)) return { checkoutCompleted: true, orders: null };
    const message = await errorMessage(error);
    await setOrderError(orderCode, message);
    logger.error("[Credo] Failed to create orders for approved application", {
      orderCode,
      error: message,
    });
    return { checkoutCompleted: false, orders: null };
  }
}

// Single entry point for any Credo status we learn (status route or background sync).
export async function applyCredoStatus(
  orderCode: string,
  status: CredoInstallmentStatusResult,
  fallbackCartId?: string,
): Promise<CredoOrderSync> {
  await saveCredoApplicationStatus(orderCode, status);
  return syncCredoOrders(orderCode, status, fallbackCartId);
}

export async function syncOpenCredoApplications() {
  const a = credoApplications;
  // Lightweight: one indexed query per tick, then at most SYNC_BATCH_SIZE status calls.
  // Each application is re-checked less often as it ages (Credo usually decides within
  // hours), never-submitted applications stop after 3 days, and everything stops after
  // 30 days unless an approved application still has no local order.
  const due = sql`(${a.checkedAt} is null or ${a.checkedAt} < now() - case
    when ${a.createdAt} > now() - interval '2 hours' then interval '10 minutes'
    when ${a.createdAt} > now() - interval '2 days' then interval '1 hour'
    else interval '6 hours' end)`;
  const neverSubmitted = sql`(${a.statusId} is null and ${a.approvedAt} is null and ${a.createdAt} < now() - interval '3 days')`;
  const rows = await db
    .select({ orderCode: a.orderCode })
    .from(a)
    .where(
      and(
        gte(a.createdAt, sql`now() - interval '30 days'`),
        or(
          isNull(a.statusId),
          notInArray(a.statusId, CREDO_FINAL_STATUS_IDS),
          isNotNull(a.orderError),
        ),
        sql`not ${neverSubmitted}`,
        due,
      ),
    )
    .orderBy(sql`${a.checkedAt} asc nulls first`)
    .limit(SYNC_BATCH_SIZE);

  for (const { orderCode } of rows) {
    try {
      await applyCredoStatus(orderCode, await fetchCredoInstallmentStatus(orderCode));
    } catch (error) {
      // Count the attempt so a failing application waits its normal backoff.
      await db
        .update(a)
        .set({ checkedAt: new Date() })
        .where(eq(a.orderCode, orderCode))
        .catch(() => {});
      logger.debug("[Credo] Status sync failed", {
        orderCode,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

// ponytail: no cross-instance lock; production runs one API instance. Add an advisory lock
// (see auction closer) if the API is scaled out, otherwise Credo gets polled twice.
export function startCredoApplicationSync() {
  let inFlight = false;
  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      await syncOpenCredoApplications();
    } catch (error) {
      logger.error("[Credo] Application sync tick failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      inFlight = false;
    }
  };
  setTimeout(() => void tick(), 30_000);
  setInterval(() => void tick(), SYNC_INTERVAL_MS);
}

// Shop commission = (income - bank fee) x 2.5%. Bank fees: Dayavi 0%, Credo installments 3%,
// Keepz (card and installments) 3%.
export const SHOP_COMMISSION_RATE = 0.025;
export const BANK_FEE_RATES = { zero: 0, standard: 0.03, keepz: 0.03 } as const;
const KEEPZ_PAYMENT_METHODS = ["card_keepz", "installments_keepz"];
// Chart resolution per period.
const BUCKET_UNIT: Record<CredoStatsRange, string> = {
  day: "hour",
  week: "day",
  month: "day",
  year: "month",
};

type IncomeBucket = {
  bucket: string;
  future: boolean;
  zero: number;
  standard: number;
  keepz: number;
};

// Income per bucket:
// - Credo: approved applications opened in the period (same cohort as the Approved card),
//   excluding ones Credo later rejected or cancelled.
// - Keepz: completed Keepz orders created in the period (the order is created when paid).
async function getShopCommission(
  range: CredoStatsRange,
  start: ReturnType<typeof sql>,
  end: ReturnType<typeof sql>,
) {
  const a = credoApplications;
  const tz = sql.raw("'Asia/Tbilisi'");
  const unit = BUCKET_UNIT[range];
  const step = `1 ${unit}`;
  // orders.created_at has no time zone; it was written with the DB session's zone.
  const orderTime = sql`(${orders.createdAt} at time zone current_setting('TimeZone'))`;
  // Buckets are generated in Tbilisi local time so month steps never drift.
  const result = await db.execute<IncomeBucket>(sql`
    with buckets as (
      select generate_series(
        ${start} at time zone ${tz},
        (${end} at time zone ${tz}) - ${step}::interval,
        ${step}::interval
      ) as bucket
    ), credo as (
      select date_trunc(${unit}, ${a.createdAt} at time zone ${tz}) as bucket,
        sum(${a.amount}) filter (where ${a.variant} = 'zero') as zero,
        sum(${a.amount}) filter (where ${a.variant} = 'standard') as standard
      from ${a}
      where ${a.createdAt} >= ${start} and ${a.createdAt} < ${end}
        and ${a.approvedAt} is not null
        and ${a.statusId} is distinct from ${CREDO_REJECTED_STATUS_ID}
        and ${a.statusId} is distinct from ${CREDO_CANCELED_STATUS_ID}
      group by 1
    ), keepz as (
      select date_trunc(${unit}, ${orderTime} at time zone ${tz}) as bucket,
        sum(${orders.total}) as keepz
      from ${orders}
      where ${orders.paymentMethod} in (${sql.join(
        KEEPZ_PAYMENT_METHODS.map((method) => sql`${method}`),
        sql`, `,
      )})
        and ${orders.status} = 'completed'
        and ${orderTime} >= ${start} and ${orderTime} < ${end}
      group by 1
    )
    select to_char(buckets.bucket, 'YYYY-MM-DD"T"HH24:MI') as bucket,
      buckets.bucket > (now() at time zone ${tz}) as future,
      coalesce(credo.zero, 0)::float8 as zero,
      coalesce(credo.standard, 0)::float8 as standard,
      coalesce(keepz.keepz, 0)::float8 as keepz
    from buckets
    left join credo on credo.bucket = buckets.bucket
    left join keepz on keepz.bucket = buckets.bucket
    order by buckets.bucket
  `);

  const net = (row: Pick<IncomeBucket, "zero" | "standard" | "keepz">) =>
    row.zero * (1 - BANK_FEE_RATES.zero) +
    row.standard * (1 - BANK_FEE_RATES.standard) +
    row.keepz * (1 - BANK_FEE_RATES.keepz);
  const round = (value: number) => Math.round(value * 100) / 100;

  const series = result.rows.map((row) => ({
    bucket: row.bucket,
    // Buckets that haven't started yet: on the axis, but not drawn as zero.
    future: row.future,
    commission: round(net(row) * SHOP_COMMISSION_RATE),
  }));
  const income = result.rows.reduce(
    (sum, row) => ({
      zero: sum.zero + row.zero,
      standard: sum.standard + row.standard,
      keepz: sum.keepz + row.keepz,
    }),
    { zero: 0, standard: 0, keepz: 0 },
  );
  const sources = (["zero", "standard", "keepz"] as const).map((source) => {
    const bankFee = income[source] * BANK_FEE_RATES[source];
    return {
      source,
      income: round(income[source]),
      bankFeeRate: BANK_FEE_RATES[source],
      bankFee: round(bankFee),
      shopCommission: round((income[source] - bankFee) * SHOP_COMMISSION_RATE),
    };
  });

  return {
    unit,
    rate: SHOP_COMMISSION_RATE,
    total: round(net(income) * SHOP_COMMISSION_RATE),
    sources,
    series,
  };
}

// Applications opened in one Tbilisi day/week/month/year (the current one, or the one
// containing `date`), with what Credo decided. Decisions may arrive days after opening.
const APPLICATION_LIST_LIMIT = 500;

export async function getCredoApplicationStats(range: CredoStatsRange, date?: string) {
  const a = credoApplications;
  const tz = sql.raw("'Asia/Tbilisi'");
  const anchor = date ? sql`${`${date} 12:00:00+04`}::timestamptz` : sql`now()`;
  const start = sql`date_trunc(${range}, ${anchor}, ${tz})`;
  const end = sql`((${start} at time zone ${tz}) + ${`1 ${range}`}::interval) at time zone ${tz}`;
  const inRange = and(gte(a.createdAt, start), lt(a.createdAt, end));

  const isApproved = sql`${a.approvedAt} is not null`;
  const isRejected = sql`${a.approvedAt} is null and ${a.statusId} = ${CREDO_REJECTED_STATUS_ID}`;
  const isCanceled = sql`${a.approvedAt} is null and ${a.statusId} = ${CREDO_CANCELED_STATUS_ID}`;
  const isPending = sql`${a.approvedAt} is null and ${a.statusId} is distinct from ${CREDO_REJECTED_STATUS_ID} and ${a.statusId} is distinct from ${CREDO_CANCELED_STATUS_ID}`;
  const count = (where: ReturnType<typeof sql>) =>
    sql<number>`(count(*) filter (where ${where}))::int`;
  const amount = (where: ReturnType<typeof sql>) =>
    sql<number>`(coalesce(sum(${a.amount}) filter (where ${where}), 0))::float8`;
  const all = sql`true`;

  const [[period], [total], applications, commission] = await Promise.all([
    db
      .select({
        // ISO 8601 with offset, safe for JS Date parsing.
        start: sql<string>`to_json(${start}) #>> '{}'`,
        end: sql<string>`to_json(${end}) #>> '{}'`,
      })
      .from(sql`(select 1) as one`),
    db
      .select({
        opened: count(all),
        openedAmount: amount(all),
        approved: count(isApproved),
        approvedAmount: amount(isApproved),
        rejected: count(isRejected),
        rejectedAmount: amount(isRejected),
        canceled: count(isCanceled),
        canceledAmount: amount(isCanceled),
        pending: count(isPending),
        // Approved cart applications that still have no local order (needs attention).
        approvedWithoutOrder: count(
          sql`${isApproved} and ${a.cartId} is not null and not exists (select 1 from ${orders} where ${orders.installmentOrderCode} = ${a.orderCode})`,
        ),
        pendingAmount: amount(isPending),
      })
      .from(a)
      .where(inRange),
    db
      .select({
        orderCode: a.orderCode,
        variant: a.variant,
        source: a.source,
        cartId: a.cartId,
        accountEmail: users.email,
        amount: sql<number>`${a.amount}::float8`,
        statusId: a.statusId,
        statusName: a.statusName,
        statusHistory: a.statusHistory,
        statusRaw: a.statusRaw,
        request: a.request,
        response: a.response,
        approvedAt: a.approvedAt,
        orderError: a.orderError,
        orders: sql<
          Array<{
            id: string;
            status: string | null;
            total: string;
            shopSlug: string;
            shopName: string;
          }>
        >`coalesce((
          select json_agg(json_build_object(
            'id', o.id, 'status', o.status, 'total', o.total,
            'shopSlug', t.shop_slug, 'shopName', t.name) order by t.name)
          from ${orders} o join ${tenants} t on t.id = o.tenant_id
          where o.installment_order_code = ${a.orderCode}
        ), '[]'::json)`,
        checkedAt: a.checkedAt,
        createdAt: a.createdAt,
      })
      .from(a)
      .leftJoin(carts, eq(carts.id, a.cartId))
      .leftJoin(users, eq(users.id, carts.userId))
      .where(inRange)
      .orderBy(desc(a.createdAt))
      .limit(APPLICATION_LIST_LIMIT),
    getShopCommission(range, start, end),
  ]);

  return {
    range,
    period,
    total,
    applications,
    applicationsTruncated: applications.length === APPLICATION_LIST_LIMIT,
    commission,
  };
}
