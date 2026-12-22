CREATE TABLE "books" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"author" text DEFAULT '' NOT NULL,
	"cover" text,
	"state" text DEFAULT 'queued' NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL,
	"error" text,
	"length" integer DEFAULT 0 NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"chapter" text DEFAULT 'Not started' NOT NULL,
	"phrase" text DEFAULT '' NOT NULL,
	"synced" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "chunks" (
	"bookId" uuid NOT NULL,
	"start" integer NOT NULL,
	"chapter" text NOT NULL,
	"body" text NOT NULL,
	"embedding" vector(1024),
	CONSTRAINT "chunks_bookId_start_pk" PRIMARY KEY("bookId","start")
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bookId" uuid NOT NULL,
	"kind" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available" timestamp with time zone DEFAULT now() NOT NULL,
	"lease" uuid,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bookId" uuid NOT NULL,
	"body" text NOT NULL,
	"position" integer NOT NULL,
	"chapter" text NOT NULL,
	"source" text DEFAULT 'reader' NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL,
	"updated" timestamp with time zone DEFAULT now() NOT NULL,
	"embedding" vector(1024)
);
--> statement-breakpoint
CREATE TABLE "tokens" (
	"hash" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL,
	"expires" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "chunks" ADD CONSTRAINT "chunks_bookId_books_id_fk" FOREIGN KEY ("bookId") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_bookId_books_id_fk" FOREIGN KEY ("bookId") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_bookId_books_id_fk" FOREIGN KEY ("bookId") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "passage_fts" ON "chunks" USING gin (to_tsvector('simple', "body"));--> statement-breakpoint
CREATE INDEX "queue" ON "jobs" USING btree ("available");--> statement-breakpoint
CREATE INDEX "timeline" ON "notes" USING btree ("bookId","position");