CREATE TABLE "settings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"singleton" boolean DEFAULT true NOT NULL,
	"port" integer DEFAULT 3000 NOT NULL,
	"auth_token" text,
	"auth_enabled" boolean DEFAULT true NOT NULL,
	"authoring_enabled" boolean DEFAULT true NOT NULL,
	"disabled_authoring_tools" jsonb DEFAULT '[]' NOT NULL,
	"skill_tool_mode" text DEFAULT 'per-skill' NOT NULL,
	"http_live_updates" boolean DEFAULT false NOT NULL,
	"lan_advertise" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_settings_singleton" CHECK ("singleton"),
	CONSTRAINT "ck_settings_skill_tool_mode" CHECK ("skill_tool_mode" in ('per-skill', 'loader'))
);
--> statement-breakpoint
CREATE TABLE "skill_usage" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"skill_name" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"last_used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "workspace_skills" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"skill_name" text NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"description" text,
	"skill_tool_mode" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_workspaces_skill_tool_mode" CHECK ("skill_tool_mode" in ('per-skill', 'loader'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uq_settings_singleton" ON "settings" ("singleton");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_skill_usage_skill_name" ON "skill_usage" ("skill_name");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_workspace_skills_workspace_id_skill_name" ON "workspace_skills" ("workspace_id","skill_name");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_workspaces_slug" ON "workspaces" ("slug");--> statement-breakpoint
ALTER TABLE "workspace_skills" ADD CONSTRAINT "workspace_skills_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;