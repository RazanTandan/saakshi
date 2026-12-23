CREATE TABLE "account_index" (
	"account_ref" text NOT NULL,
	"seq" bigint NOT NULL,
	CONSTRAINT "account_index_account_ref_seq_pk" PRIMARY KEY("account_ref","seq")
);
--> statement-breakpoint
CREATE TABLE "alerts" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"severity" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"acknowledged" boolean DEFAULT false NOT NULL,
	CONSTRAINT "alerts_severity" CHECK ("alerts"."severity" in ('info', 'warning', 'critical'))
);
--> statement-breakpoint
CREATE TABLE "checkpoints" (
	"tree_size" bigint PRIMARY KEY NOT NULL,
	"root_hash" "bytea" NOT NULL,
	"timestamp" timestamp (3) with time zone NOT NULL,
	"sequencer_sig" text NOT NULL,
	"my_cosignature" jsonb,
	"all_cosignatures" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"committed" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "entries" (
	"seq" bigint PRIMARY KEY NOT NULL,
	"entry_jcs" text NOT NULL,
	"leaf_hash" "bytea" NOT NULL,
	"checkpoint_size" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "peer_heads" (
	"peer_id" text PRIMARY KEY NOT NULL,
	"tree_size" bigint,
	"root_hash" "bytea",
	"checkpoint" jsonb,
	"seen_at" timestamp (3) with time zone
);
--> statement-breakpoint
CREATE TABLE "pending_vetoes" (
	"proposal_seq" bigint PRIMARY KEY NOT NULL,
	"entry_json" jsonb NOT NULL,
	"received_at" timestamp (3) with time zone NOT NULL,
	"sequenced" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "witness_meta" (
	"id" integer PRIMARY KEY NOT NULL,
	"witness_id" text NOT NULL,
	"genesis_hash" "bytea",
	"status" text NOT NULL,
	CONSTRAINT "witness_meta_singleton" CHECK ("witness_meta"."id" = 1)
);
