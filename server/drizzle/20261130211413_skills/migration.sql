CREATE TABLE "file_blobs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"sha256" text NOT NULL,
	"content" bytea NOT NULL,
	"size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skill_files" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"skill_id" uuid NOT NULL,
	"path" text NOT NULL,
	"blob_id" uuid
);
--> statement-breakpoint
CREATE TABLE "skill_sources" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"skill_id" uuid NOT NULL,
	"repo" text NOT NULL,
	"ref" text,
	"path" text,
	"commit" text,
	"synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skill_version_files" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"version_id" uuid NOT NULL,
	"path" text NOT NULL,
	"blob_id" uuid
);
--> statement-breakpoint
CREATE TABLE "skill_versions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"skill_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"format" text NOT NULL,
	"description" text NOT NULL,
	"body" text NOT NULL,
	"tags" jsonb NOT NULL,
	"frontmatter" json NOT NULL,
	"change" text NOT NULL,
	"saved_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ck_skill_versions_format" CHECK ("format" in ('file', 'dir'))
);
--> statement-breakpoint
CREATE TABLE "skills" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"name" text NOT NULL,
	"format" text DEFAULT 'file' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"tags" jsonb DEFAULT '[]' NOT NULL,
	"frontmatter" json DEFAULT '{}' NOT NULL,
	"global" boolean DEFAULT true NOT NULL,
	"read_only" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"change" text DEFAULT 'created' NOT NULL,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_skills_format" CHECK ("format" in ('file', 'dir'))
);
--> statement-breakpoint
DROP INDEX "uq_skill_usage_skill_name";--> statement-breakpoint
DROP INDEX "uq_workspace_skills_workspace_id_skill_name";--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "skills_imported_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "skill_usage" ADD COLUMN "skill_id" uuid;--> statement-breakpoint
ALTER TABLE "workspace_skills" ADD COLUMN "skill_id" uuid;--> statement-breakpoint
-- Memberships and usage named skills, which were files. Each name gets a placeholder skill, which the first start fills
-- from its file, or removes when there is none.
INSERT INTO "skills" ("name") SELECT "skill_name" FROM "workspace_skills" UNION SELECT "skill_name" FROM "skill_usage";--> statement-breakpoint
UPDATE "workspace_skills" SET "skill_id" = "skills"."id" FROM "skills" WHERE "skills"."name" = "workspace_skills"."skill_name";--> statement-breakpoint
UPDATE "skill_usage" SET "skill_id" = "skills"."id" FROM "skills" WHERE "skills"."name" = "skill_usage"."skill_name";--> statement-breakpoint
ALTER TABLE "workspace_skills" ALTER COLUMN "skill_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "skill_usage" ALTER COLUMN "skill_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "skill_usage" DROP COLUMN "skill_name";--> statement-breakpoint
ALTER TABLE "workspace_skills" DROP COLUMN "skill_name";--> statement-breakpoint
CREATE UNIQUE INDEX "uq_file_blobs_sha256" ON "file_blobs" ("sha256");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_skill_files_skill_id_path" ON "skill_files" ("skill_id","path");--> statement-breakpoint
CREATE INDEX "idx_skill_files_blob_id" ON "skill_files" ("blob_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_skill_sources_skill_id" ON "skill_sources" ("skill_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_skill_usage_skill_id" ON "skill_usage" ("skill_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_skill_version_files_version_id_path" ON "skill_version_files" ("version_id","path");--> statement-breakpoint
CREATE INDEX "idx_skill_version_files_blob_id" ON "skill_version_files" ("blob_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_skill_versions_skill_id_version" ON "skill_versions" ("skill_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_skills_name" ON "skills" ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_workspace_skills_workspace_id_skill_id" ON "workspace_skills" ("workspace_id","skill_id");--> statement-breakpoint
CREATE INDEX "idx_workspace_skills_skill_id" ON "workspace_skills" ("skill_id");--> statement-breakpoint
ALTER TABLE "skill_files" ADD CONSTRAINT "skill_files_skill_id_skills_id_fkey" FOREIGN KEY ("skill_id") REFERENCES "skills"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "skill_files" ADD CONSTRAINT "skill_files_blob_id_file_blobs_id_fkey" FOREIGN KEY ("blob_id") REFERENCES "file_blobs"("id");--> statement-breakpoint
ALTER TABLE "skill_sources" ADD CONSTRAINT "skill_sources_skill_id_skills_id_fkey" FOREIGN KEY ("skill_id") REFERENCES "skills"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "skill_usage" ADD CONSTRAINT "skill_usage_skill_id_skills_id_fkey" FOREIGN KEY ("skill_id") REFERENCES "skills"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "skill_version_files" ADD CONSTRAINT "skill_version_files_version_id_skill_versions_id_fkey" FOREIGN KEY ("version_id") REFERENCES "skill_versions"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "skill_version_files" ADD CONSTRAINT "skill_version_files_blob_id_file_blobs_id_fkey" FOREIGN KEY ("blob_id") REFERENCES "file_blobs"("id");--> statement-breakpoint
ALTER TABLE "skill_versions" ADD CONSTRAINT "skill_versions_skill_id_skills_id_fkey" FOREIGN KEY ("skill_id") REFERENCES "skills"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_skills" ADD CONSTRAINT "workspace_skills_skill_id_skills_id_fkey" FOREIGN KEY ("skill_id") REFERENCES "skills"("id") ON DELETE CASCADE;