CREATE TABLE IF NOT EXISTS "credo_applications" (
	"order_code" varchar(64) PRIMARY KEY NOT NULL,
	"variant" varchar(16) NOT NULL,
	"source" varchar(16) NOT NULL,
	"cart_id" uuid,
	"amount" numeric(12, 2) NOT NULL,
	"status_id" integer,
	"status_name" varchar(64),
	"request" jsonb,
	"response" jsonb,
	"status_raw" jsonb,
	"status_history" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"approved_at" timestamp with time zone,
	"order_error" text,
	"checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "credo_applications_created_at_idx" ON "credo_applications" ("created_at");
