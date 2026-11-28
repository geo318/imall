// Manual check against a THROWAWAY database with the full schema pushed (it inserts
// shops, products, carts and orders):
//   DATABASE_URL=... bun --env-file=../../.env src/__tests__/credo-applications.check.ts
import assert from "node:assert";
import {
  cartItems,
  carts,
  credoApplications,
  db,
  orderItems,
  orders,
  products,
  tenants,
  variants,
} from "@repo/db";
import { eq, inArray, like, sql } from "drizzle-orm";
import {
  applyCredoStatus,
  getCredoApplicationStats,
  recordCredoApplication,
  saveCredoApplicationStatus,
  syncOpenCredoApplications,
} from "../utils/credo-applications";

const code = (n: number) => `TEST-CHECK-${n}`;
const cleanup = async () => {
  const testOrders = db
    .select({ id: orders.id })
    .from(orders)
    .where(like(orders.installmentOrderCode, "TEST-CHECK-%"));
  await db.delete(orderItems).where(inArray(orderItems.orderId, testOrders));
  await db.delete(orders).where(like(orders.installmentOrderCode, "TEST-CHECK-%"));
  await db.delete(credoApplications).where(like(credoApplications.orderCode, "TEST-CHECK-%"));
};
const record = (n: number, variant: "zero" | "standard") =>
  recordCredoApplication({
    orderCode: code(n),
    variant,
    source: "cart",
    amount: 100,
    request: {
      clientFullName: `Customer ${n}`,
      products: [{ title: "Phone", amount: 1, price: 10000 }],
    },
    response: { data: { URL: "https://credo.example/app" } },
  });
const mine = <T extends { orderCode: string }>(list: T[]) =>
  list.filter((app) => app.orderCode.startsWith("TEST-CHECK-"));

await cleanup();
const before = await getCredoApplicationStats("day");
for (const n of [1, 2, 3, 4]) await record(n, n < 3 ? "zero" : "standard");
await record(1, "zero"); // duplicate ignored
await saveCredoApplicationStatus(code(1), {
  statusId: 3,
  statusName: "APPROVED",
  raw: { data: 3 },
});
await saveCredoApplicationStatus(code(1), {
  statusId: 3,
  statusName: "APPROVED",
  raw: { data: 3 },
}); // no new history entry
await saveCredoApplicationStatus(code(1), {
  statusId: 7,
  statusName: "CANCELED",
  raw: { data: 7 },
});
await saveCredoApplicationStatus(code(2), {
  statusId: 6,
  statusName: "REJECTED",
  raw: { data: 6 },
});
await saveCredoApplicationStatus(code(3), {
  statusId: 12,
  statusName: "DOCUMENT_ASSIGNED",
  raw: { data: 12 },
});

const after = await getCredoApplicationStats("day");
assert(after.total && before.total);
const d = (k: keyof NonNullable<typeof after.total>) =>
  (after.total?.[k] ?? 0) - (before.total?.[k] ?? 0);
assert.equal(d("opened"), 4);
assert.equal(d("approved"), 2, "approved, including approved-then-canceled");
assert.equal(d("rejected"), 1);
assert.equal(d("canceled"), 0);
assert.equal(d("pending"), 1);
assert.equal(d("approvedAmount"), 200);
assert.equal(d("rejectedAmount"), 100);

const list = mine(after.applications);
assert.equal(list.length, 4);
const one = list.find((app) => app.orderCode === code(1));
assert(one?.approvedAt && one.statusId === 7, "approval kept after cancel");
assert.deepEqual(
  (one.statusHistory as Array<{ statusName: string }>).map((h) => h.statusName),
  ["APPROVED", "CANCELED"],
);
assert.deepEqual(one.statusRaw, { data: 7 });
assert.equal((one.request as { clientFullName: string }).clientFullName, "Customer 1");
assert(one.response, "Credo create response stored");
assert(after.period?.start && after.period.end, "period returned");

// A past day only shows that day's applications.
await db
  .update(credoApplications)
  .set({ createdAt: new Date("2026-01-15T10:00:00+04:00") })
  .where(eq(credoApplications.orderCode, code(4)));
const pastDay = mine((await getCredoApplicationStats("day", "2026-01-15")).applications);
assert.deepEqual(
  pastDay.map((app) => app.orderCode),
  [code(4)],
);
assert.equal(mine((await getCredoApplicationStats("day", "2026-01-16")).applications).length, 0);
assert.equal(mine((await getCredoApplicationStats("month", "2026-01-31")).applications).length, 1);
await getCredoApplicationStats("week");
await getCredoApplicationStats("year");

// Sync polls only open applications from the last 30 days: 3 (status 12) yes; 1, 2 are
// final (7, 6) and 4 is now dated January, so they are skipped.
const polled: string[] = [];
globalThis.fetch = (async (url: string) => {
  polled.push(new URL(url).searchParams.get("orderCode") ?? "");
  return new Response(JSON.stringify({ data: 5, message: "ok" }), { status: 200 });
}) as typeof fetch;
// Make 3 due now (it was just checked); backoff timing is covered further down.
await db
  .update(credoApplications)
  .set({ checkedAt: null })
  .where(eq(credoApplications.orderCode, code(3)));
await syncOpenCredoApplications();
assert.deepEqual(polled.filter((c) => c.startsWith("TEST-CHECK-")).sort(), [code(3)]);
const [synced] = await db
  .select()
  .from(credoApplications)
  .where(eq(credoApplications.orderCode, code(3)));
assert(synced?.statusId === 5 && synced.approvedAt, "sync marks approved");

await cleanup();

// ---- Local orders on approval -------------------------------------------------------
const rand = crypto.randomUUID().slice(0, 8);
const [shopA, shopB] = await db
  .insert(tenants)
  .values([
    { shopSlug: `check-a-${rand}`, name: "Check A" },
    { shopSlug: `check-b-${rand}`, name: "Check B" },
  ])
  .returning({ id: tenants.id });
assert(shopA && shopB);
const makeVariant = async (tenantId: string, price: string) => {
  const [product] = await db
    .insert(products)
    .values({
      tenantId,
      slug: `p-${crypto.randomUUID().slice(0, 8)}`,
      title: "Phone",
      category: "phones",
    })
    .returning({ id: products.id });
  const [variant] = await db
    .insert(variants)
    .values({ tenantId, productId: product!.id, price, currency: "GEL" })
    .returning({ id: variants.id });
  return variant!.id;
};
const vA = await makeVariant(shopA.id, "500.00");
const vB = await makeVariant(shopB.id, "80.00");
const makeCart = async (items: Array<[string, string, number]>) => {
  const [cart] = await db.insert(carts).values({}).returning({ id: carts.id });
  await db
    .insert(cartItems)
    .values(
      items.map(([variantId, tenantId, qty]) => ({ cartId: cart!.id, variantId, tenantId, qty })),
    );
  return cart!.id;
};
const credoProduct = (id: string, amount: number, price: number) => ({
  id,
  title: "x",
  amount,
  price,
  type: 0,
});
const openApp = (n: number, cartId: string, products: unknown[]) =>
  recordCredoApplication({
    orderCode: code(n),
    variant: "zero",
    source: "cart",
    cartId,
    amount: 1,
    request: { products },
    response: null,
  });
const ordersOf = (n: number) =>
  db
    .select()
    .from(orders)
    .where(eq(orders.installmentOrderCode, code(n)));
const appRow = async (n: number) =>
  (
    await db
      .select()
      .from(credoApplications)
      .where(eq(credoApplications.orderCode, code(n)))
  )[0];

// 10: multi-shop cart; the customer added an extra item after opening the application.
// Orders follow Credo's basket (snapshot), one per shop, same code; no stock (oversell allowed).
const cart10 = await makeCart([
  [vA, shopA.id, 1],
  [vB, shopB.id, 1],
]);
await openApp(10, cart10, [
  credoProduct(vA, 2, 49900),
  credoProduct(vB, 1, 8000),
  credoProduct("shipping-abc", 1, 1000),
]);
await db.insert(cartItems).values({ cartId: cart10, variantId: vB, tenantId: shopB.id, qty: 5 });
assert.equal(
  (await applyCredoStatus(code(10), { statusId: 2, statusName: "SENT", raw: null }))
    .checkoutCompleted,
  false,
);
assert.equal((await ordersOf(10)).length, 0, "no order before approval");
const approved10 = await applyCredoStatus(code(10), {
  statusId: 3,
  statusName: "APPROVED",
  raw: null,
});
assert.equal(approved10.checkoutCompleted, true);
const orders10 = await ordersOf(10);
assert.equal(orders10.length, 2, "one order per shop under the same code");
assert(
  orders10.every(
    (o) =>
      o.status === "approved" &&
      o.paymentMethod === "installments_credo" &&
      o.installmentFlowStage === "approved",
  ),
);
const items10 = await db
  .select()
  .from(orderItems)
  .where(
    inArray(
      orderItems.orderId,
      orders10.map((o) => o.id),
    ),
  );
assert.deepEqual(
  items10.map((i) => `${i.variantId === vA ? "A" : "B"}:${i.qty}:${i.unitPrice}`).sort(),
  ["A:2:499.00", "B:1:80.00"],
  "Credo-approved basket, not the modified cart",
);
assert.equal((await db.select().from(carts).where(eq(carts.id, cart10)))[0]?.status, "completed");
await applyCredoStatus(code(10), { statusId: 3, statusName: "APPROVED", raw: null });
assert.equal((await ordersOf(10)).length, 2, "idempotent");
await applyCredoStatus(code(10), { statusId: 12, statusName: "DOCUMENT_ASSIGNED", raw: null });
assert(
  (await ordersOf(10)).every(
    (o) => o.installmentFlowStage === "pending" && o.status === "approved",
  ),
);
await applyCredoStatus(code(10), { statusId: 5, statusName: "CLOSED_SUCCESSFULLY", raw: null });
assert((await ordersOf(10)).every((o) => o.status === "completed" && o.installmentDeliveredAt));
await applyCredoStatus(code(10), { statusId: 7, statusName: "CANCELED", raw: null });
assert(
  (await ordersOf(10)).every((o) => o.status === "completed"),
  "completed orders are never cancelled",
);

// 11: approved, then cancelled by Credo -> orders cancelled.
const cart11 = await makeCart([[vA, shopA.id, 1]]);
await openApp(11, cart11, [credoProduct(vA, 1, 50000)]);
await applyCredoStatus(code(11), { statusId: 4, statusName: "LATEST_APPROVED", raw: null });
await applyCredoStatus(code(11), { statusId: 7, statusName: "CANCELED", raw: null });
assert(
  (await ordersOf(11)).every(
    (o) => o.status === "cancelled" && o.installmentFlowStage === "cancelled",
  ),
);

// 12: approved, but the cart was already checked out another way -> no double order, error recorded.
const cart12 = await makeCart([[vA, shopA.id, 1]]);
await openApp(12, cart12, [credoProduct(vA, 1, 50000)]);
await db.update(carts).set({ status: "completed" }).where(eq(carts.id, cart12));
const result12 = await applyCredoStatus(code(12), {
  statusId: 3,
  statusName: "APPROVED",
  raw: null,
});
assert.equal(result12.checkoutCompleted, false);
assert.equal((await ordersOf(12)).length, 0);
assert.match((await appRow(12))?.orderError ?? "", /already completed/);

// 13: approved basket points at a variant that was deleted -> error recorded; fixed on retry.
const cart13 = await makeCart([[vA, shopA.id, 1]]);
await openApp(13, cart13, [credoProduct(crypto.randomUUID(), 1, 50000)]);
await applyCredoStatus(code(13), { statusId: 3, statusName: "APPROVED", raw: null });
assert.match((await appRow(13))?.orderError ?? "", /no longer exists/);
assert.equal(
  (await db.select().from(carts).where(eq(carts.id, cart13)))[0]?.status,
  "open",
  "rolled back",
);
await db
  .update(credoApplications)
  .set({ request: { products: [credoProduct(vA, 1, 50000)] } })
  .where(eq(credoApplications.orderCode, code(13)));
await applyCredoStatus(code(13), { statusId: 3, statusName: "APPROVED", raw: null });
assert.equal((await ordersOf(13)).length, 1);
assert.equal((await appRow(13))?.orderError, null, "error cleared once the order exists");

// 14: custom checkout (no cart) -> nothing to create, no error.
await recordCredoApplication({
  orderCode: code(14),
  variant: "zero",
  source: "custom",
  amount: 1,
  request: {},
  response: null,
});
await applyCredoStatus(code(14), { statusId: 3, statusName: "APPROVED", raw: null });
assert.equal((await appRow(14))?.orderError, null);

// The superadmin list shows each application's orders and flags approvals with no order.
const listed = await getCredoApplicationStats("day");
const row10 = listed.applications.find((app) => app.orderCode === code(10));
assert.deepEqual(
  row10?.orders.map((o) => o.shopName),
  ["Check A", "Check B"],
);
assert(row10?.orders.every((o) => o.status === "completed" && o.shopSlug.startsWith("check-")));
assert.match(
  listed.applications.find((app) => app.orderCode === code(12))?.orderError ?? "",
  /already/,
);
assert.equal(listed.total?.approvedWithoutOrder, 1, "only 12 (custom 14 has no cart)");

// Polling backoff: only due applications are fetched.
await cleanup();
const backoff = async (
  n: number,
  createdAgo: string,
  checkedAgo: string | null,
  statusId: number | null,
) => {
  await recordCredoApplication({
    orderCode: code(n),
    variant: "zero",
    source: "custom",
    amount: 1,
    request: {},
    response: null,
  });
  await db
    .update(credoApplications)
    .set({
      createdAt: sql`now() - ${createdAgo}::interval`,
      checkedAt: checkedAgo ? sql`now() - ${checkedAgo}::interval` : null,
      statusId,
    })
    .where(eq(credoApplications.orderCode, code(n)));
};
await backoff(20, "30 minutes", "5 minutes", 2); // fresh, checked recently -> skip
await backoff(21, "30 minutes", "11 minutes", 2); // fresh, 10-min interval passed -> due
await backoff(22, "1 day", "30 minutes", 2); // < 2 days, hourly -> skip
await backoff(23, "1 day", "61 minutes", 2); // -> due
await backoff(24, "10 days", "2 hours", 2); // old, every 6h -> skip
await backoff(25, "10 days", "7 hours", 2); // -> due
await backoff(26, "4 days", null, null); // never submitted for 3+ days -> stop
await backoff(27, "40 days", null, 2); // past 30 days -> stop
await backoff(28, "5 days", "7 hours", 6); // final -> stop
polled.length = 0;
await syncOpenCredoApplications();
assert.deepEqual(polled.filter((c) => c.startsWith("TEST-CHECK-")).sort(), [
  code(21),
  code(23),
  code(25),
]);
polled.length = 0;
await syncOpenCredoApplications();
assert.equal(
  polled.filter((c) => c.startsWith("TEST-CHECK-")).length,
  0,
  "nothing due right after a tick",
);

// A failed Credo call still counts as an attempt (no hammering every tick).
await backoff(29, "30 minutes", "11 minutes", 2);
globalThis.fetch = (async () => {
  throw new Error("network down");
}) as unknown as typeof fetch;
await syncOpenCredoApplications();
const [failed] = await db
  .select()
  .from(credoApplications)
  .where(eq(credoApplications.orderCode, code(29)));
assert(failed?.checkedAt && Date.now() - failed.checkedAt.getTime() < 60_000);

await cleanup();

// ---- Shop commission: (income - bank fee) x 2.5% ------------------------------------
const commissionBefore = (await getCredoApplicationStats("day")).commission;
const approvedApp = async (
  n: number,
  variant: "zero" | "standard",
  amount: number,
  statuses: number[],
) => {
  await recordCredoApplication({
    orderCode: code(n),
    variant,
    source: "custom",
    amount,
    request: {},
    response: null,
  });
  for (const statusId of statuses)
    await saveCredoApplicationStatus(code(n), { statusId, statusName: `S${statusId}`, raw: null });
};
await approvedApp(30, "zero", 1000, [3]); // Dayavi, 0% bank fee
await approvedApp(31, "standard", 2000, [3, 12]); // Credo, 3%
await approvedApp(32, "standard", 500, [3, 7]); // approved then cancelled -> no income
await approvedApp(33, "standard", 700, [2]); // not approved -> no income
await db.insert(orders).values([
  {
    tenantId: shopA.id,
    paymentMethod: "card_keepz",
    status: "completed",
    total: "300.00",
    installmentOrderCode: code(34),
  },
  {
    tenantId: shopB.id,
    paymentMethod: "installments_keepz",
    status: "completed",
    total: "100.00",
    installmentOrderCode: code(34),
  },
  {
    tenantId: shopA.id,
    paymentMethod: "card_keepz",
    status: "pending",
    total: "999.00",
    installmentOrderCode: code(35),
  },
]);
const commission = (await getCredoApplicationStats("day")).commission;
const delta = (source: "zero" | "standard" | "keepz") =>
  (commission.sources.find((x) => x.source === source)?.income ?? 0) -
  (commissionBefore.sources.find((x) => x.source === source)?.income ?? 0);
assert.equal(delta("zero"), 1000);
assert.equal(delta("standard"), 2000);
assert.equal(delta("keepz"), 400, "completed Keepz orders only");
// (1000 + 2000 x 0.97 + 400 x 0.97) x 0.025 = 83.20
assert.equal(Math.round((commission.total - commissionBefore.total) * 100) / 100, 83.2);
assert.equal(commission.series.length, 24, "hourly buckets for a day");
assert.equal(
  Math.round(commission.series.reduce((sum, b) => sum + b.commission, 0) * 100) / 100,
  commission.total,
  "series adds up to the total",
);
assert.equal((await getCredoApplicationStats("week")).commission.series.length, 7);
assert.equal((await getCredoApplicationStats("month", "2026-02-10")).commission.series.length, 28);
const yearSeries = (await getCredoApplicationStats("year", "2026-06-01")).commission.series;
assert.deepEqual(
  yearSeries.map((b) => b.bucket),
  Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}-01T00:00`),
  "month buckets never drift",
);
await cleanup();
console.log("ok");
process.exit(0);
