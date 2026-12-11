CREATE TABLE "model_requests" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "model_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"request_id" text NOT NULL,
	"kind" text NOT NULL,
	"conversation_id" integer NOT NULL,
	"message_id" integer,
	"base_url" text NOT NULL,
	"model" text NOT NULL,
	"status" text NOT NULL,
	"request" jsonb NOT NULL,
	"response" jsonb,
	"error" jsonb,
	"finish_reason" text,
	"input_quantity" numeric(24, 6),
	"input_unit" text,
	"output_quantity" numeric(24, 6),
	"output_unit" text,
	"cached_input_quantity" numeric(24, 6),
	"raw_usage" jsonb,
	"duration_ms" integer,
	"created_at" timestamp with time zone NOT NULL,
	"first_chunk_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "model_requests_kind_check" CHECK ("model_requests"."kind" IN ('llm', 'asr', 'tts')),
	CONSTRAINT "model_requests_status_check" CHECK ("model_requests"."status" IN ('pending', 'completed', 'error')),
	CONSTRAINT "model_requests_input_check" CHECK ("model_requests"."input_quantity" IS NULL OR
    ("model_requests"."input_quantity" >= 0 AND "model_requests"."input_quantity" < 'Infinity'::numeric AND "model_requests"."input_unit" IS NOT NULL)),
	CONSTRAINT "model_requests_output_check" CHECK ("model_requests"."output_quantity" IS NULL OR
    ("model_requests"."output_quantity" >= 0 AND "model_requests"."output_quantity" < 'Infinity'::numeric AND "model_requests"."output_unit" IS NOT NULL)),
	CONSTRAINT "model_requests_cached_input_check" CHECK ("model_requests"."cached_input_quantity" IS NULL OR
    ("model_requests"."cached_input_quantity" >= 0 AND "model_requests"."input_quantity" IS NOT NULL AND "model_requests"."cached_input_quantity" <= "model_requests"."input_quantity"))
);
--> statement-breakpoint
ALTER TABLE "model_requests" ADD CONSTRAINT "model_requests_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_requests" ADD CONSTRAINT "model_requests_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "model_requests_request_id_idx" ON "model_requests" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "model_requests_message_id_idx" ON "model_requests" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "model_requests_created_at_idx" ON "model_requests" USING btree ("created_at");
