CREATE TABLE "departments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"code" text,
	"parent_id" uuid,
	"head_employee_id" uuid,
	"branch_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "departments_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "designations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"title" text NOT NULL,
	"level" integer,
	"reports_to_designation_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "designations_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "employee_emergency_contacts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"name" text NOT NULL,
	"relationship" text NOT NULL,
	"phone" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_emergency_contacts_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "employees" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"employee_no" text NOT NULL,
	"first_name" text NOT NULL,
	"last_name" text NOT NULL,
	"full_name" text NOT NULL,
	"nic" text,
	"dob" date,
	"gender" text,
	"marital_status" text,
	"email" text,
	"phone" text,
	"address" text,
	"photo_file_id" uuid,
	"department_id" uuid,
	"designation_id" uuid,
	"branch_id" uuid,
	"manager_employee_id" uuid,
	"employment_type" text NOT NULL,
	"joined_on" date NOT NULL,
	"probation_ends_on" date,
	"confirmed_on" date,
	"status" text DEFAULT 'active' NOT NULL,
	"left_on" date,
	"bank_name" text,
	"bank_branch" text,
	"bank_account_no" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employees_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "employees_tenant_employee_no_key" UNIQUE("tenant_id","employee_no"),
	CONSTRAINT "employees_status_check" CHECK (status in ('active', 'on_notice', 'resigned', 'terminated', 'retired')),
	CONSTRAINT "employees_employment_type_check" CHECK (employment_type in ('permanent', 'contract', 'probation', 'intern', 'casual')),
	CONSTRAINT "employees_gender_check" CHECK (gender is null or gender in ('male', 'female', 'other')),
	CONSTRAINT "employees_marital_status_check" CHECK (marital_status is null or marital_status in ('single', 'married', 'divorced', 'widowed')),
	CONSTRAINT "employees_left_on_check" CHECK ("employees"."left_on" is null or "employees"."left_on" >= "employees"."joined_on"),
	CONSTRAINT "employees_not_own_manager_check" CHECK ("employees"."manager_employee_id" <> "employees"."id")
);
--> statement-breakpoint
CREATE TABLE "employee_documents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"type" text NOT NULL,
	"file_id" uuid NOT NULL,
	"title" text NOT NULL,
	"visible_to_employee" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_documents_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "employee_documents_type_check" CHECK (type in ('nic_copy', 'contract', 'certificate', 'cv', 'other'))
);
--> statement-breakpoint
CREATE TABLE "employment_history" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"effective_on" date NOT NULL,
	"change_type" text NOT NULL,
	"from" jsonb,
	"to" jsonb,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employment_history_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "employment_history_change_type_check" CHECK (change_type in ('join', 'promotion', 'transfer', 'status', 'confirmation', 'exit'))
);
--> statement-breakpoint
CREATE TABLE "lifecycle_cases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"type" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"notice_date" date,
	"last_working_day" date,
	"reason" text,
	"checklist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"completed_at" timestamp with time zone,
	"exit_status" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lifecycle_cases_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "lifecycle_cases_type_check" CHECK (type in ('onboarding', 'resignation', 'termination')),
	CONSTRAINT "lifecycle_cases_status_check" CHECK (status in ('open', 'completed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "hrm_counters" (
	"tenant_id" uuid NOT NULL,
	"key" text NOT NULL,
	"value" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hrm_counters_tenant_id_key_pk" PRIMARY KEY("tenant_id","key")
);
--> statement-breakpoint
ALTER TABLE "departments" ADD CONSTRAINT "departments_parent_fk" FOREIGN KEY ("tenant_id","parent_id") REFERENCES "public"."departments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "departments" ADD CONSTRAINT "departments_head_fk" FOREIGN KEY ("tenant_id","head_employee_id") REFERENCES "public"."employees"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "designations" ADD CONSTRAINT "designations_reports_to_fk" FOREIGN KEY ("tenant_id","reports_to_designation_id") REFERENCES "public"."designations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_emergency_contacts" ADD CONSTRAINT "employee_emergency_contacts_employee_fk" FOREIGN KEY ("tenant_id","employee_id") REFERENCES "public"."employees"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_department_fk" FOREIGN KEY ("tenant_id","department_id") REFERENCES "public"."departments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_designation_fk" FOREIGN KEY ("tenant_id","designation_id") REFERENCES "public"."designations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_manager_fk" FOREIGN KEY ("tenant_id","manager_employee_id") REFERENCES "public"."employees"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_documents" ADD CONSTRAINT "employee_documents_employee_fk" FOREIGN KEY ("tenant_id","employee_id") REFERENCES "public"."employees"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employment_history" ADD CONSTRAINT "employment_history_employee_fk" FOREIGN KEY ("tenant_id","employee_id") REFERENCES "public"."employees"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lifecycle_cases" ADD CONSTRAINT "lifecycle_cases_employee_fk" FOREIGN KEY ("tenant_id","employee_id") REFERENCES "public"."employees"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "departments_tenant_name_uniq" ON "departments" USING btree ("tenant_id",lower("name"));--> statement-breakpoint
CREATE INDEX "departments_tenant_parent_idx" ON "departments" USING btree ("tenant_id","parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "designations_tenant_title_uniq" ON "designations" USING btree ("tenant_id",lower("title"));--> statement-breakpoint
CREATE INDEX "employee_emergency_contacts_employee_idx" ON "employee_emergency_contacts" USING btree ("tenant_id","employee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "employees_tenant_nic_uniq" ON "employees" USING btree ("tenant_id",lower("nic")) WHERE "employees"."nic" is not null;--> statement-breakpoint
CREATE INDEX "employees_tenant_department_idx" ON "employees" USING btree ("tenant_id","department_id");--> statement-breakpoint
CREATE INDEX "employees_tenant_status_idx" ON "employees" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE INDEX "employee_documents_employee_idx" ON "employee_documents" USING btree ("tenant_id","employee_id");--> statement-breakpoint
CREATE INDEX "employment_history_employee_idx" ON "employment_history" USING btree ("tenant_id","employee_id","effective_on");--> statement-breakpoint
CREATE INDEX "lifecycle_cases_employee_idx" ON "lifecycle_cases" USING btree ("tenant_id","employee_id");