CREATE TABLE "official_project_imports" (
	"project_key" text NOT NULL,
	"hipo_source_id" text NOT NULL,
	"sha256" text NOT NULL,
	"source_id" uuid,
	CONSTRAINT "official_project_imports_source_id_unique" UNIQUE("source_id")
);
--> statement-breakpoint
CREATE TABLE "official_projects" (
	"key" text PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "official_projects_workspace_id_unique" UNIQUE("workspace_id")
);
--> statement-breakpoint
ALTER TABLE "workspaces" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_threads" ADD COLUMN "official_project_key" text;--> statement-breakpoint
ALTER TABLE "official_project_imports" ADD CONSTRAINT "official_project_imports_project_key_official_projects_key_fk" FOREIGN KEY ("project_key") REFERENCES "public"."official_projects"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "official_project_imports" ADD CONSTRAINT "official_project_imports_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "official_projects" ADD CONSTRAINT "official_projects_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "official_project_imports_identity_idx" ON "official_project_imports" USING btree ("project_key","hipo_source_id");--> statement-breakpoint
ALTER TABLE "chat_threads" ADD CONSTRAINT "chat_threads_official_project_key_official_projects_key_fk" FOREIGN KEY ("official_project_key") REFERENCES "public"."official_projects"("key") ON DELETE no action ON UPDATE no action;