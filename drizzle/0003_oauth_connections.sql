CREATE TABLE "oauth_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clientId" text NOT NULL,
	"resource" text NOT NULL,
	"scope" text NOT NULL,
	"redirect" text NOT NULL,
	"challenge" text NOT NULL,
	"codeHash" text NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL,
	"expires" timestamp with time zone NOT NULL,
	"accessHash" text,
	"accessExpires" timestamp with time zone,
	CONSTRAINT "oauth_grants_codeHash_unique" UNIQUE("codeHash"),
	CONSTRAINT "oauth_grants_accessHash_unique" UNIQUE("accessHash")
);
--> statement-breakpoint
CREATE TABLE "oauth_clients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"redirects" text[] NOT NULL,
	"method" text NOT NULL,
	"secretHash" text,
	"created" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_refresh_tokens" (
	"hash" text PRIMARY KEY NOT NULL,
	"grantId" uuid NOT NULL,
	"used" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "oauth_refresh_tokens" ADD CONSTRAINT "oauth_refresh_tokens_grantId_oauth_grants_id_fk" FOREIGN KEY ("grantId") REFERENCES "public"."oauth_grants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "grant_expiry" ON "oauth_grants" USING btree ("expires");--> statement-breakpoint
CREATE INDEX "refresh_grant" ON "oauth_refresh_tokens" USING btree ("grantId");