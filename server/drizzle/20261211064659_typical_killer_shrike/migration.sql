ALTER TABLE "settings" ADD COLUMN "search_auto_load" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "loader_instructions" boolean DEFAULT true NOT NULL;