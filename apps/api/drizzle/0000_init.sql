CREATE TABLE "checkpoints" (
	"tree_size" bigint PRIMARY KEY NOT NULL,
	"root_hash" "bytea" NOT NULL,
	"timestamp" timestamp (3) with time zone NOT NULL,
	"sequencer_sig" text NOT NULL,
	"cosignatures" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"committed" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "intents" (
	"intent_id" text PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"seq" bigint,
	"key_id" text NOT NULL,
	"reject_code" text,
	"reject_detail" jsonb,
	"submitted_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "intents_status" CHECK ("intents"."status" in ('pending', 'committed', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "kyc_files" (
	"id" text PRIMARY KEY NOT NULL,
	"member_id" text NOT NULL,
	"sha256" text NOT NULL,
	"mime" text NOT NULL,
	"bytes_enc" "bytea" NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "log_entries" (
	"seq" bigint PRIMARY KEY NOT NULL,
	"entry_jcs" text NOT NULL,
	"leaf_hash" "bytea" NOT NULL,
	"kind" text NOT NULL,
	"intent_id" text NOT NULL,
	"key_id" text NOT NULL,
	"account_ref" text,
	"proposal_seq" bigint,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "log_entries_intent_id_unique" UNIQUE("intent_id")
);
--> statement-breakpoint
CREATE TABLE "log_meta" (
	"id" integer PRIMARY KEY NOT NULL,
	"log_id" text NOT NULL,
	"committed_size" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "log_meta_singleton" CHECK ("log_meta"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "members" (
	"id" text PRIMARY KEY NOT NULL,
	"member_no" text NOT NULL,
	"full_name" text NOT NULL,
	"full_name_ne" text,
	"nid_enc" "bytea" NOT NULL,
	"nid_hmac" "bytea" NOT NULL,
	"phone_enc" "bytea",
	"address" text,
	"dob" date,
	"kyc_doc_hash" text NOT NULL,
	"account_ref" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "members_member_no_unique" UNIQUE("member_no"),
	CONSTRAINT "members_nid_hmac_unique" UNIQUE("nid_hmac"),
	CONSTRAINT "members_account_ref_unique" UNIQUE("account_ref")
);
--> statement-breakpoint
CREATE TABLE "pii_access_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"staff_id" text NOT NULL,
	"member_id" text NOT NULL,
	"action" text NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "related_parties" (
	"id" text PRIMARY KEY NOT NULL,
	"insider_staff_id" text NOT NULL,
	"member_id" text NOT NULL,
	"relationship" text NOT NULL,
	"declared_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"declared_by" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"staff_id" text NOT NULL,
	"csrf_token" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"ip" text,
	"user_agent" text
);
--> statement-breakpoint
CREATE TABLE "staff" (
	"id" text PRIMARY KEY NOT NULL,
	"username" text NOT NULL,
	"password_hash" text NOT NULL,
	"display_name" text NOT NULL,
	"role" text NOT NULL,
	"org_id" text DEFAULT 'COOP' NOT NULL,
	"branch_id" text,
	"person_id" text NOT NULL,
	"key_id" text,
	"public_key" text,
	"pending_public_key" text,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_username_unique" UNIQUE("username"),
	CONSTRAINT "staff_key_id_unique" UNIQUE("key_id"),
	CONSTRAINT "staff_role" CHECK ("staff"."role" in ('TELLER', 'MANAGER', 'BOARD'))
);
--> statement-breakpoint
CREATE TABLE "witness_status" (
	"witness_id" text PRIMARY KEY NOT NULL,
	"last_size" bigint,
	"last_root" "bytea",
	"last_seen" timestamp (3) with time zone,
	"status" text,
	"last_error" jsonb
);
--> statement-breakpoint
ALTER TABLE "kyc_files" ADD CONSTRAINT "kyc_files_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "related_parties" ADD CONSTRAINT "related_parties_insider_staff_id_staff_id_fk" FOREIGN KEY ("insider_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "related_parties" ADD CONSTRAINT "related_parties_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "related_parties" ADD CONSTRAINT "related_parties_declared_by_staff_id_fk" FOREIGN KEY ("declared_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;