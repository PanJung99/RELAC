ALTER TABLE "messages" ADD CONSTRAINT "messages_id_role_unique" UNIQUE("id","role");
--> statement-breakpoint
CREATE TABLE "speaking_assessments" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "speaking_assessments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"message_id" integer NOT NULL,
	"message_role" text DEFAULT 'user' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "speaking_assessments_message_id_unique" UNIQUE("message_id"),
	CONSTRAINT "speaking_assessments_user_check" CHECK ("speaking_assessments"."message_role" = 'user'),
	CONSTRAINT "speaking_assessments_status_check" CHECK (
    ("speaking_assessments"."status" = 'pending' AND "speaking_assessments"."completed_at" IS NULL) OR
    ("speaking_assessments"."status" IN ('completed', 'error') AND "speaking_assessments"."completed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "speaking_issues" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "speaking_issues_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"assessment_id" integer NOT NULL,
	"type" text NOT NULL,
	"category" text NOT NULL,
	"original" text NOT NULL,
	"replacement" text NOT NULL,
	"explanation" text NOT NULL,
	"corrected_sentence" text NOT NULL,
	CONSTRAINT "speaking_issues_category_check" CHECK (("speaking_issues"."type" = 'grammar' AND "speaking_issues"."category" IN ('tense', 'aspect', 'subject_verb_agreement', 'article', 'preposition', 'pronoun', 'plural', 'countability', 'word_order', 'verb_form', 'non_finite_verb', 'modal_verb', 'passive_voice', 'conditional', 'comparison', 'negation', 'question_form', 'conjunction', 'clause', 'sentence_structure', 'other')) OR ("speaking_issues"."type" = 'vocabulary' AND "speaking_issues"."category" IN ('word_choice', 'word_form', 'phrasal_verb', 'other')) OR ("speaking_issues"."type" = 'naturalness' AND "speaking_issues"."category" IN ('collocation', 'idiom', 'literal_translation', 'redundancy', 'other')) OR ("speaking_issues"."type" = 'clarity' AND "speaking_issues"."category" IN ('ambiguity', 'unclear_reference', 'logical_connection', 'other')))
);
--> statement-breakpoint
ALTER TABLE "speaking_assessments" ADD CONSTRAINT "speaking_assessments_user_message_fk" FOREIGN KEY ("message_id","message_role") REFERENCES "public"."messages"("id","role") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "speaking_issues" ADD CONSTRAINT "speaking_issues_assessment_id_speaking_assessments_id_fk" FOREIGN KEY ("assessment_id") REFERENCES "public"."speaking_assessments"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "speaking_assessments_created_at_idx" ON "speaking_assessments" USING btree ("created_at");
--> statement-breakpoint
CREATE INDEX "speaking_issues_assessment_idx" ON "speaking_issues" USING btree ("assessment_id");
--> statement-breakpoint
CREATE INDEX "speaking_issues_type_category_idx" ON "speaking_issues" USING btree ("type","category");
