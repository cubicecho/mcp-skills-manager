ALTER TABLE "skill_files" ADD COLUMN "executable" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "skill_version_files" ADD COLUMN "executable" boolean DEFAULT false NOT NULL;