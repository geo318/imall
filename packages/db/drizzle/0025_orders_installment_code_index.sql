-- A multi-shop cart creates one order per shop under the same bank order code.
DROP INDEX IF EXISTS "orders_installment_order_code_unique";
CREATE INDEX IF NOT EXISTS "orders_installment_order_code_idx" ON "orders" ("installment_order_code");
