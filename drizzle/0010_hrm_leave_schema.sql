CREATE TABLE "leave_balances" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"leave_type_id" uuid NOT NULL,
	"year" smallint NOT NULL,
	"entitled" numeric(5, 1) DEFAULT '0' NOT NULL,
	"taken" numeric(5, 1) DEFAULT '0' NOT NULL,
	"adjusted" numeric(5, 1) DEFAULT '0' NOT NULL,
	"carried" numeric(5, 1) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_balances_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "leave_balances_employee_type_year_key" UNIQUE("tenant_id","employee_id","leave_type_id","year"),
	CONSTRAINT "leave_balances_year_check" CHECK (year between 2000 and 2100),
	CONSTRAINT "leave_balances_entitled_check" CHECK (entitled >= 0),
	CONSTRAINT "leave_balances_taken_check" CHECK (taken >= 0),
	CONSTRAINT "leave_balances_carried_check" CHECK (carried >= 0)
);
--> statement-breakpoint
CREATE TABLE "leave_policies" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"leave_type_id" uuid NOT NULL,
	"employment_type" text,
	"min_tenure_months" smallint DEFAULT 0 NOT NULL,
	"days" numeric(4, 1) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_policies_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "leave_policies_employment_type_check" CHECK (employment_type is null or employment_type in ('permanent', 'contract', 'probation', 'intern', 'casual')),
	CONSTRAINT "leave_policies_min_tenure_months_check" CHECK (min_tenure_months >= 0),
	CONSTRAINT "leave_policies_days_check" CHECK (days >= 0)
);
--> statement-breakpoint
CREATE TABLE "leave_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"leave_type_id" uuid NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"half_day_part" text,
	"days" numeric(4, 1) NOT NULL,
	"reason" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"cancelled_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_requests_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "leave_requests_dates_check" CHECK (to_date >= from_date),
	CONSTRAINT "leave_requests_half_day_part_check" CHECK (half_day_part is null or half_day_part in ('first', 'second')),
	CONSTRAINT "leave_requests_half_day_single_check" CHECK (half_day_part is null or from_date = to_date),
	CONSTRAINT "leave_requests_days_check" CHECK (days > 0),
	CONSTRAINT "leave_requests_reason_check" CHECK (reason is null or char_length(reason) <= 500),
	CONSTRAINT "leave_requests_status_check" CHECK (status in ('pending', 'approved', 'rejected', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "leave_types" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"code" text NOT NULL,
	"paid" boolean DEFAULT true NOT NULL,
	"accrual_method" text DEFAULT 'annual' NOT NULL,
	"annual_days" numeric(4, 1) DEFAULT '0' NOT NULL,
	"carry_forward_max" numeric(4, 1) DEFAULT '0' NOT NULL,
	"requires_document_after_days" smallint,
	"half_day_allowed" boolean DEFAULT false NOT NULL,
	"allow_negative" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_types_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "leave_types_name_check" CHECK (char_length(name) between 1 and 60),
	CONSTRAINT "leave_types_code_check" CHECK (code ~ '^[A-Za-z0-9_]{1,20}$'),
	CONSTRAINT "leave_types_accrual_method_check" CHECK (accrual_method in ('annual', 'prorated')),
	CONSTRAINT "leave_types_annual_days_check" CHECK (annual_days >= 0),
	CONSTRAINT "leave_types_carry_forward_max_check" CHECK (carry_forward_max >= 0),
	CONSTRAINT "leave_types_requires_document_after_days_check" CHECK (requires_document_after_days is null or requires_document_after_days >= 0)
);
--> statement-breakpoint
CREATE TABLE "holidays" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"holiday_date" date NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "holidays_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "holidays_name_check" CHECK (char_length(name) between 1 and 100),
	CONSTRAINT "holidays_type_check" CHECK (type in ('public', 'mercantile', 'poya', 'company'))
);
--> statement-breakpoint
CREATE TABLE "hrm_settings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"weekly_off_days" smallint[] DEFAULT '{6,7}'::smallint[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hrm_settings_tenant_key" UNIQUE("tenant_id"),
	CONSTRAINT "hrm_settings_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "hrm_settings_weekly_off_days_check" CHECK (weekly_off_days <@ array[1,2,3,4,5,6,7]::smallint[])
);
--> statement-breakpoint
CREATE TABLE "approval_steps" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"step_no" smallint DEFAULT 1 NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"actor_employee_id" uuid,
	"decision" text NOT NULL,
	"note" text,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_steps_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "approval_steps_entity_type_check" CHECK (entity_type in ('leave_request')),
	CONSTRAINT "approval_steps_decision_check" CHECK (decision in ('approved', 'rejected', 'cancelled', 'submitted'))
);
--> statement-breakpoint
ALTER TABLE "leave_balances" ADD CONSTRAINT "leave_balances_employee_fk" FOREIGN KEY ("tenant_id","employee_id") REFERENCES "public"."employees"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_balances" ADD CONSTRAINT "leave_balances_leave_type_fk" FOREIGN KEY ("tenant_id","leave_type_id") REFERENCES "public"."leave_types"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_policies" ADD CONSTRAINT "leave_policies_leave_type_fk" FOREIGN KEY ("tenant_id","leave_type_id") REFERENCES "public"."leave_types"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_employee_fk" FOREIGN KEY ("tenant_id","employee_id") REFERENCES "public"."employees"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_leave_type_fk" FOREIGN KEY ("tenant_id","leave_type_id") REFERENCES "public"."leave_types"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_actor_employee_fk" FOREIGN KEY ("tenant_id","actor_employee_id") REFERENCES "public"."employees"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "leave_policies_rule_uniq" ON "leave_policies" USING btree ("tenant_id","leave_type_id",coalesce("employment_type", ''),"min_tenure_months");--> statement-breakpoint
CREATE INDEX "leave_requests_employee_from_idx" ON "leave_requests" USING btree ("tenant_id","employee_id","from_date");--> statement-breakpoint
CREATE INDEX "leave_requests_status_idx" ON "leave_requests" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "leave_types_tenant_code_uniq" ON "leave_types" USING btree ("tenant_id",lower("code"));--> statement-breakpoint
CREATE UNIQUE INDEX "holidays_tenant_date_name_uniq" ON "holidays" USING btree ("tenant_id","holiday_date",lower("name"));--> statement-breakpoint
CREATE INDEX "approval_steps_entity_idx" ON "approval_steps" USING btree ("tenant_id","entity_type","entity_id");