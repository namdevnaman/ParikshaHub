CREATE SCHEMA "application";
--> statement-breakpoint
CREATE SCHEMA "payment";
--> statement-breakpoint
CREATE SCHEMA "examination";
--> statement-breakpoint
CREATE SCHEMA "assessment";
--> statement-breakpoint
CREATE SCHEMA "result";
--> statement-breakpoint
CREATE SCHEMA "notification";
--> statement-breakpoint
CREATE SCHEMA "platform";
--> statement-breakpoint
CREATE TYPE "application"."application_status" AS ENUM('DRAFT', 'SUBMITTED', 'PAYMENT_PENDING', 'CONFIRMED', 'ALLOCATED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "application"."user_role" AS ENUM('CANDIDATE', 'EXAM_ADMIN', 'FINANCE', 'SCANNING_OPERATOR', 'REVIEWER', 'SUBJECT_EXPERT', 'RESULT_ADMIN', 'DEPARTMENT', 'HELPDESK');--> statement-breakpoint
CREATE TYPE "application"."waiver_status" AS ENUM('NONE', 'PENDING', 'APPROVED', 'REJECTED');--> statement-breakpoint
CREATE TYPE "payment"."obligation_purpose" AS ENUM('EXAM_FEE', 'OBJECTION_FEE');--> statement-breakpoint
CREATE TYPE "payment"."obligation_status" AS ENUM('PENDING', 'PAID', 'WAIVED', 'REFUNDED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "payment"."payment_status" AS ENUM('INITIATED', 'PENDING', 'SUCCESS', 'FAILED');--> statement-breakpoint
CREATE TYPE "payment"."refund_status" AS ENUM('PENDING', 'SUCCESS', 'FAILED');--> statement-breakpoint
CREATE TYPE "examination"."admit_card_status" AS ENUM('PENDING', 'PROCESSING', 'READY', 'SUPERSEDED', 'REVOKED', 'FAILED');--> statement-breakpoint
CREATE TYPE "examination"."allocation_run_status" AS ENUM('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'SHORTAGE');--> statement-breakpoint
CREATE TYPE "examination"."attendance_status" AS ENUM('PRESENT', 'ABSENT');--> statement-breakpoint
CREATE TYPE "examination"."card_job_status" AS ENUM('PENDING', 'PROCESSING', 'DONE', 'FAILED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "examination"."centre_status" AS ENUM('ACTIVE', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "assessment"."batch_status" AS ENUM('RECEIVED', 'PROCESSING', 'COMPLETED', 'PARTIAL');--> statement-breakpoint
CREATE TYPE "assessment"."answer_key_status" AS ENUM('DRAFT', 'PROVISIONAL', 'FINAL', 'SUPERSEDED');--> statement-breakpoint
CREATE TYPE "assessment"."objection_status" AS ENUM('SUBMITTED', 'PAYMENT_CONFIRMED', 'UNDER_REVIEW', 'REJECTED', 'UPHELD', 'REFUND_PENDING', 'REFUNDED');--> statement-breakpoint
CREATE TYPE "assessment"."scoring_run_status" AS ENUM('PENDING', 'RUNNING', 'COMPLETED', 'FAILED');--> statement-breakpoint
CREATE TYPE "assessment"."sheet_status" AS ENUM('UPLOADING', 'RECEIVED', 'VALIDATING', 'EXTRACTED', 'SCORED', 'MANUAL_REVIEW', 'QUARANTINED', 'FLAGGED');--> statement-breakpoint
CREATE TYPE "assessment"."upload_status" AS ENUM('UPLOADING', 'RECEIVED', 'FAILED', 'ABORTED');--> statement-breakpoint
CREATE TYPE "result"."normalisation_status" AS ENUM('DRAFT', 'ACTIVE', 'SUPERSEDED');--> statement-breakpoint
CREATE TYPE "result"."revision_status" AS ENUM('DRAFT', 'SCHEDULED', 'PUBLISHED', 'SUPERSEDED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "notification"."channel" AS ENUM('SMS', 'WHATSAPP');--> statement-breakpoint
CREATE TYPE "notification"."delivery_status" AS ENUM('PENDING', 'SENT', 'DELIVERED', 'FAILED', 'UNCONFIRMED');--> statement-breakpoint
CREATE TYPE "notification"."webhook_status" AS ENUM('PENDING', 'SENT', 'DELIVERED', 'FAILED', 'DEAD');--> statement-breakpoint
CREATE SEQUENCE "application"."application_no_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "application"."outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"type" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"payload" jsonb NOT NULL,
	"correlation_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "application"."application_preferences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"district_id" uuid NOT NULL,
	"district_name" text NOT NULL,
	"priority" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "application"."processed_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "application"."application_status_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"status" "application"."application_status" NOT NULL,
	"note" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "application"."applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" uuid NOT NULL,
	"exam_id" uuid NOT NULL,
	"application_no" text NOT NULL,
	"status" "application"."application_status" DEFAULT 'DRAFT' NOT NULL,
	"personal" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"accessibility" boolean DEFAULT false NOT NULL,
	"needs_scribe" boolean DEFAULT false NOT NULL,
	"waiver_requested" boolean DEFAULT false NOT NULL,
	"waiver_category" text,
	"waiver_status" "application"."waiver_status" DEFAULT 'NONE' NOT NULL,
	"photo_key" text,
	"submitted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "application"."candidates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"full_name" text NOT NULL,
	"dob" date NOT NULL,
	"phone" text,
	"photo_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "application"."payment_projection" (
	"application_id" uuid PRIMARY KEY NOT NULL,
	"obligation_id" uuid,
	"status" text NOT NULL,
	"amount_paise" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "application"."users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"name" text NOT NULL,
	"role" "application"."user_role" DEFAULT 'CANDIDATE' NOT NULL,
	"phone" text,
	"department_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_login_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "payment"."gateway_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"gateway_event_id" text NOT NULL,
	"type" text NOT NULL,
	"gateway_ref" text,
	"payload" jsonb NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payment"."obligations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid,
	"objection_id" uuid,
	"candidate_id" uuid NOT NULL,
	"purpose" "payment"."obligation_purpose" NOT NULL,
	"amount_paise" integer NOT NULL,
	"status" "payment"."obligation_status" DEFAULT 'PENDING' NOT NULL,
	"payment_reference" text NOT NULL,
	"waiver_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payment"."outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"type" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"payload" jsonb NOT NULL,
	"correlation_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "payment"."processed_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payment"."payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"obligation_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"gateway_ref" text,
	"amount_paise" integer NOT NULL,
	"status" "payment"."payment_status" DEFAULT 'INITIATED' NOT NULL,
	"method" text,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payment"."reconciliation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"checked" integer DEFAULT 0 NOT NULL,
	"fixed" integer DEFAULT 0 NOT NULL,
	"conflicts" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payment"."refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"objection_id" uuid NOT NULL,
	"payment_id" uuid,
	"obligation_id" uuid,
	"amount_paise" integer NOT NULL,
	"status" "payment"."refund_status" DEFAULT 'PENDING' NOT NULL,
	"idempotency_key" text NOT NULL,
	"gateway_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "examination"."admit_card_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"card_id" uuid NOT NULL,
	"priority" text DEFAULT 'BULK' NOT NULL,
	"status" "examination"."card_job_status" DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp with time zone,
	"enqueued_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "examination"."admit_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"allocation_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"status" "examination"."admit_card_status" DEFAULT 'PENDING' NOT NULL,
	"s3_key" text,
	"qr_token" text NOT NULL,
	"centre_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"exam_date" date NOT NULL,
	"reporting_time" text NOT NULL,
	"priority" text DEFAULT 'BULK' NOT NULL,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"superseded_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "examination"."allocation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"exam_id" uuid NOT NULL,
	"status" "examination"."allocation_run_status" DEFAULT 'PENDING' NOT NULL,
	"input_hash" text NOT NULL,
	"options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"algorithm_version" text DEFAULT 'alloc-v1' NOT NULL,
	"allocated_count" integer DEFAULT 0 NOT NULL,
	"unallocated_count" integer DEFAULT 0 NOT NULL,
	"shortage" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"triggered_by" text,
	"correlation_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "examination"."allocation_state" (
	"exam_id" uuid PRIMARY KEY NOT NULL,
	"active_run_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "examination"."allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"centre_id" uuid NOT NULL,
	"centre_shift_id" uuid NOT NULL,
	"district_id" uuid NOT NULL,
	"seat_no" integer NOT NULL,
	"accessibility_satisfied" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "examination"."application_projection" (
	"application_id" uuid PRIMARY KEY NOT NULL,
	"candidate_id" uuid NOT NULL,
	"candidate_name" text NOT NULL,
	"application_no" text DEFAULT '' NOT NULL,
	"dob" date NOT NULL,
	"photo_key" text,
	"submitted_at" timestamp with time zone NOT NULL,
	"preferences" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"accessibility" boolean DEFAULT false NOT NULL,
	"needs_scribe" boolean DEFAULT false NOT NULL,
	"confirmed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "examination"."attendance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"centre_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"status" "examination"."attendance_status" NOT NULL,
	"marked_at" timestamp with time zone NOT NULL,
	"source" text DEFAULT 'CENTRE' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "examination"."centre_shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"centre_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"capacity" integer NOT NULL,
	"ground_floor_seats" integer DEFAULT 0 NOT NULL,
	"scribe_seats" integer DEFAULT 0 NOT NULL,
	"allocated" integer DEFAULT 0 NOT NULL,
	"ground_floor_allocated" integer DEFAULT 0 NOT NULL,
	"scribe_allocated" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "centre_shifts_capacity" CHECK ("examination"."centre_shifts"."allocated" >= 0 and "examination"."centre_shifts"."allocated" <= "examination"."centre_shifts"."capacity" and "examination"."centre_shifts"."capacity" > 0),
	CONSTRAINT "centre_shifts_ground_floor" CHECK ("examination"."centre_shifts"."ground_floor_allocated" >= 0 and "examination"."centre_shifts"."ground_floor_allocated" <= "examination"."centre_shifts"."ground_floor_seats"),
	CONSTRAINT "centre_shifts_scribe" CHECK ("examination"."centre_shifts"."scribe_allocated" >= 0 and "examination"."centre_shifts"."scribe_allocated" <= "examination"."centre_shifts"."scribe_seats")
);
--> statement-breakpoint
CREATE TABLE "examination"."centres" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"district_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"address" text NOT NULL,
	"status" "examination"."centre_status" DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "examination"."districts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "examination"."outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"type" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"payload" jsonb NOT NULL,
	"correlation_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "examination"."processed_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "examination"."shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"exam_id" uuid NOT NULL,
	"code" text NOT NULL,
	"exam_date" date NOT NULL,
	"start_time" text NOT NULL,
	"end_time" text NOT NULL,
	"reporting_time" text NOT NULL,
	"paper_code" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assessment"."answer_key_questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key_id" uuid NOT NULL,
	"question_no" integer NOT NULL,
	"accepted_answers" jsonb NOT NULL,
	"dropped" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assessment"."answer_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"exam_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" "assessment"."answer_key_status" DEFAULT 'DRAFT' NOT NULL,
	"published_at" timestamp with time zone,
	"notes" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assessment"."outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"type" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"payload" jsonb NOT NULL,
	"correlation_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "assessment"."processed_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assessment"."scoring_status" (
	"key_version_id" uuid PRIMARY KEY NOT NULL,
	"exam_id" uuid NOT NULL,
	"total_sheets" integer DEFAULT 0 NOT NULL,
	"scored_sheets" integer DEFAULT 0 NOT NULL,
	"pending" integer DEFAULT 0 NOT NULL,
	"manual_review" integer DEFAULT 0 NOT NULL,
	"quarantined" integer DEFAULT 0 NOT NULL,
	"flagged" integer DEFAULT 0 NOT NULL,
	"completed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assessment"."attendance_projection" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shift_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"status" text NOT NULL,
	"marked_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assessment"."batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"upload_id" uuid NOT NULL,
	"hub_id" text NOT NULL,
	"centre_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"sheet_count" integer DEFAULT 0 NOT NULL,
	"status" "assessment"."batch_status" DEFAULT 'RECEIVED' NOT NULL,
	"checksum" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assessment"."objections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"key_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"question_no" integer NOT NULL,
	"reason" text NOT NULL,
	"status" "assessment"."objection_status" DEFAULT 'SUBMITTED' NOT NULL,
	"obligation_id" uuid,
	"reviewed_by" text,
	"resolution" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assessment"."scores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sheet_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"key_version_id" uuid NOT NULL,
	"raw_quarters" integer NOT NULL,
	"raw_score" numeric(6, 2) NOT NULL,
	"correct" integer NOT NULL,
	"wrong" integer NOT NULL,
	"blank" integer NOT NULL,
	"dropped" integer NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assessment"."scoring_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"exam_id" uuid NOT NULL,
	"key_version_id" uuid NOT NULL,
	"status" "assessment"."scoring_run_status" DEFAULT 'PENDING' NOT NULL,
	"total_sheets" integer DEFAULT 0 NOT NULL,
	"scored_sheets" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"correlation_id" text
);
--> statement-breakpoint
CREATE TABLE "assessment"."sheets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"centre_id" uuid NOT NULL,
	"object_key" text NOT NULL,
	"checksum" text NOT NULL,
	"status" "assessment"."sheet_status" DEFAULT 'RECEIVED' NOT NULL,
	"responses" jsonb,
	"confidence" numeric(5, 4),
	"review_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"scored_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "assessment"."upload_parts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"upload_id" uuid NOT NULL,
	"part_number" integer NOT NULL,
	"etag" text NOT NULL,
	"size" integer NOT NULL,
	"checksum" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assessment"."uploads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"hub_id" text NOT NULL,
	"batch_key" text NOT NULL,
	"centre_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"total_size" integer NOT NULL,
	"checksum" text NOT NULL,
	"s3_key" text NOT NULL,
	"s3_upload_id" text NOT NULL,
	"status" "assessment"."upload_status" DEFAULT 'UPLOADING' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "result"."candidate_profiles" (
	"candidate_id" uuid PRIMARY KEY NOT NULL,
	"application_id" uuid NOT NULL,
	"name" text NOT NULL,
	"dob" date NOT NULL,
	"phone" text,
	"shift_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "result"."departments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"vacancies" integer DEFAULT 80 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "result"."merit_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"normalisation_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"raw_score" numeric(6, 2) NOT NULL,
	"normalised_score" numeric(6, 2) NOT NULL,
	"wrong" integer NOT NULL,
	"dob" date NOT NULL,
	"rank" integer NOT NULL,
	"selected" boolean DEFAULT false NOT NULL,
	"department_id" uuid
);
--> statement-breakpoint
CREATE TABLE "result"."merit_rebuilds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"normalisation_id" uuid NOT NULL,
	"rebuilt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"matched" boolean NOT NULL,
	"checksum" text NOT NULL,
	"expected_checksum" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "result"."normalisations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"exam_id" uuid NOT NULL,
	"key_version_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" "result"."normalisation_status" DEFAULT 'DRAFT' NOT NULL,
	"overall_mean" numeric(8, 4) NOT NULL,
	"overall_stddev" numeric(8, 4) NOT NULL,
	"candidate_count" integer NOT NULL,
	"input_hash" text NOT NULL,
	"key_versions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "result"."raw_scores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sheet_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"key_version_id" uuid NOT NULL,
	"raw_score" numeric(6, 2) NOT NULL,
	"raw_quarters" integer NOT NULL,
	"correct" integer DEFAULT 0 NOT NULL,
	"wrong" integer DEFAULT 0 NOT NULL,
	"dropped" integer DEFAULT 0 NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "result"."result_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"revision_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"rank" integer NOT NULL,
	"normalised_score" numeric(6, 2) NOT NULL,
	"raw_score" numeric(6, 2) NOT NULL,
	"wrong" integer NOT NULL,
	"selected" boolean DEFAULT false NOT NULL,
	"department_id" uuid,
	"shift_id" uuid NOT NULL,
	"key_version_id" uuid NOT NULL,
	"normalisation_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "result"."outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"type" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"payload" jsonb NOT NULL,
	"correlation_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "result"."processed_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "result"."result_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"exam_id" uuid NOT NULL,
	"revision_no" integer NOT NULL,
	"normalisation_id" uuid NOT NULL,
	"status" "result"."revision_status" DEFAULT 'DRAFT' NOT NULL,
	"publish_at" timestamp with time zone NOT NULL,
	"published_at" timestamp with time zone,
	"reason" text NOT NULL,
	"snapshot_key" text,
	"checksum" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "result"."scoring_status" (
	"key_version_id" uuid PRIMARY KEY NOT NULL,
	"exam_id" uuid NOT NULL,
	"total_sheets" integer DEFAULT 0 NOT NULL,
	"scored_sheets" integer DEFAULT 0 NOT NULL,
	"pending" integer DEFAULT 0 NOT NULL,
	"manual_review" integer DEFAULT 0 NOT NULL,
	"quarantined" integer DEFAULT 0 NOT NULL,
	"flagged" integer DEFAULT 0 NOT NULL,
	"completed_at" timestamp with time zone,
	"payload" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "result"."shift_stats" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"normalisation_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"mean" numeric(8, 4) NOT NULL,
	"stddev" numeric(8, 4) NOT NULL,
	"candidate_count" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification"."department_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"department_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"revision_id" uuid,
	"status" "notification"."webhook_status" DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "notification"."department_endpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"department_id" uuid NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"secret" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification"."outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"type" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"payload" jsonb NOT NULL,
	"correlation_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "notification"."processed_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification"."notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"channel" "notification"."channel" NOT NULL,
	"status" "notification"."delivery_status" DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"provider_ref" text,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"last_error" text
);
--> statement-breakpoint
CREATE TABLE "notification"."receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"provider_ref" text NOT NULL,
	"status" text NOT NULL,
	"payload" jsonb NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform"."trace_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"correlation_id" text NOT NULL,
	"service" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"status" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "application_preferences_application_priority" ON "application"."application_preferences" USING btree ("application_id","priority");--> statement-breakpoint
CREATE UNIQUE INDEX "application_processed_unique" ON "application"."processed_events" USING btree ("consumer","event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "applications_candidate_exam" ON "application"."applications" USING btree ("candidate_id","exam_id");--> statement-breakpoint
CREATE UNIQUE INDEX "candidates_user" ON "application"."candidates" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email" ON "application"."users" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "gateway_events_event_id" ON "payment"."gateway_events" USING btree ("gateway_event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "obligations_application_purpose" ON "payment"."obligations" USING btree ("application_id","purpose") WHERE "payment"."obligations"."application_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "obligations_objection_purpose" ON "payment"."obligations" USING btree ("objection_id","purpose") WHERE "payment"."obligations"."objection_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "obligations_reference" ON "payment"."obligations" USING btree ("payment_reference");--> statement-breakpoint
CREATE INDEX "obligations_candidate" ON "payment"."obligations" USING btree ("candidate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_processed_unique" ON "payment"."processed_events" USING btree ("consumer","event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_idempotency" ON "payment"."payments" USING btree ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_gateway_ref" ON "payment"."payments" USING btree ("gateway_ref") WHERE "payment"."payments"."gateway_ref" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "payments_one_success_per_obligation" ON "payment"."payments" USING btree ("obligation_id") WHERE "payment"."payments"."status" = 'SUCCESS';--> statement-breakpoint
CREATE INDEX "payments_obligation" ON "payment"."payments" USING btree ("obligation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "refunds_objection" ON "payment"."refunds" USING btree ("objection_id");--> statement-breakpoint
CREATE UNIQUE INDEX "refunds_idempotency" ON "payment"."refunds" USING btree ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "admit_card_jobs_card" ON "examination"."admit_card_jobs" USING btree ("card_id");--> statement-breakpoint
CREATE INDEX "admit_card_jobs_pending" ON "examination"."admit_card_jobs" USING btree ("status","priority","created_at");--> statement-breakpoint
CREATE INDEX "admit_card_jobs_enqueued" ON "examination"."admit_card_jobs" USING btree ("status","enqueued_at");--> statement-breakpoint
CREATE UNIQUE INDEX "admit_cards_qr_token" ON "examination"."admit_cards" USING btree ("qr_token");--> statement-breakpoint
CREATE UNIQUE INDEX "admit_cards_one_active" ON "examination"."admit_cards" USING btree ("candidate_id") WHERE "examination"."admit_cards"."status" in ('PENDING', 'PROCESSING', 'READY');--> statement-breakpoint
CREATE INDEX "admit_cards_candidate" ON "examination"."admit_cards" USING btree ("candidate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "allocations_run_application" ON "examination"."allocations" USING btree ("run_id","application_id");--> statement-breakpoint
CREATE UNIQUE INDEX "allocations_run_seat" ON "examination"."allocations" USING btree ("run_id","centre_shift_id","seat_no");--> statement-breakpoint
CREATE INDEX "allocations_candidate" ON "examination"."allocations" USING btree ("candidate_id");--> statement-breakpoint
CREATE INDEX "allocations_run" ON "examination"."allocations" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "application_projection_confirmed" ON "examination"."application_projection" USING btree ("confirmed_at");--> statement-breakpoint
CREATE INDEX "application_projection_candidate" ON "examination"."application_projection" USING btree ("candidate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_shift_candidate" ON "examination"."attendance" USING btree ("shift_id","candidate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "centre_shifts_unique" ON "examination"."centre_shifts" USING btree ("centre_id","shift_id");--> statement-breakpoint
CREATE UNIQUE INDEX "centres_code" ON "examination"."centres" USING btree ("code");--> statement-breakpoint
CREATE INDEX "centres_district" ON "examination"."centres" USING btree ("district_id");--> statement-breakpoint
CREATE UNIQUE INDEX "examination_processed_unique" ON "examination"."processed_events" USING btree ("consumer","event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shifts_exam_code" ON "examination"."shifts" USING btree ("exam_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "answer_key_questions_unique" ON "assessment"."answer_key_questions" USING btree ("key_id","question_no");--> statement-breakpoint
CREATE UNIQUE INDEX "answer_keys_shift_version" ON "assessment"."answer_keys" USING btree ("shift_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "assessment_processed_unique" ON "assessment"."processed_events" USING btree ("consumer","event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_projection_unique" ON "assessment"."attendance_projection" USING btree ("shift_id","candidate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "batches_upload" ON "assessment"."batches" USING btree ("upload_id");--> statement-breakpoint
CREATE UNIQUE INDEX "objections_candidate_question" ON "assessment"."objections" USING btree ("candidate_id","key_id","question_no");--> statement-breakpoint
CREATE INDEX "objections_status" ON "assessment"."objections" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "scores_sheet_key" ON "assessment"."scores" USING btree ("sheet_id","key_version_id");--> statement-breakpoint
CREATE INDEX "scores_key" ON "assessment"."scores" USING btree ("key_version_id");--> statement-breakpoint
CREATE INDEX "scores_candidate" ON "assessment"."scores" USING btree ("candidate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sheets_shift_checksum" ON "assessment"."sheets" USING btree ("shift_id","checksum");--> statement-breakpoint
CREATE INDEX "sheets_status" ON "assessment"."sheets" USING btree ("status");--> statement-breakpoint
CREATE INDEX "sheets_candidate" ON "assessment"."sheets" USING btree ("candidate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "upload_parts_unique" ON "assessment"."upload_parts" USING btree ("upload_id","part_number");--> statement-breakpoint
CREATE UNIQUE INDEX "uploads_hub_batch" ON "assessment"."uploads" USING btree ("hub_id","batch_key");--> statement-breakpoint
CREATE UNIQUE INDEX "merit_normalisation_candidate" ON "result"."merit_entries" USING btree ("normalisation_id","candidate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "merit_normalisation_rank" ON "result"."merit_entries" USING btree ("normalisation_id","rank");--> statement-breakpoint
CREATE INDEX "merit_normalisation" ON "result"."merit_entries" USING btree ("normalisation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "normalisations_exam_version" ON "result"."normalisations" USING btree ("exam_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "raw_scores_sheet_key" ON "result"."raw_scores" USING btree ("sheet_id","key_version_id");--> statement-breakpoint
CREATE INDEX "raw_scores_key" ON "result"."raw_scores" USING btree ("key_version_id");--> statement-breakpoint
CREATE INDEX "raw_scores_candidate" ON "result"."raw_scores" USING btree ("candidate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "result_entries_revision_candidate" ON "result"."result_entries" USING btree ("revision_id","candidate_id");--> statement-breakpoint
CREATE INDEX "result_entries_revision_rank" ON "result"."result_entries" USING btree ("revision_id","rank");--> statement-breakpoint
CREATE UNIQUE INDEX "result_processed_unique" ON "result"."processed_events" USING btree ("consumer","event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "revisions_exam_no" ON "result"."result_revisions" USING btree ("exam_id","revision_no");--> statement-breakpoint
CREATE UNIQUE INDEX "shift_stats_unique" ON "result"."shift_stats" USING btree ("normalisation_id","shift_id");--> statement-breakpoint
CREATE UNIQUE INDEX "department_deliveries_event" ON "notification"."department_deliveries" USING btree ("department_id","event_key");--> statement-breakpoint
CREATE INDEX "department_deliveries_due" ON "notification"."department_deliveries" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE UNIQUE INDEX "department_endpoints_department" ON "notification"."department_endpoints" USING btree ("department_id");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_processed_unique" ON "notification"."processed_events" USING btree ("consumer","event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_candidate_event_channel" ON "notification"."notifications" USING btree ("candidate_id","event_key","channel");--> statement-breakpoint
CREATE INDEX "notifications_status" ON "notification"."notifications" USING btree ("status");--> statement-breakpoint
CREATE INDEX "notifications_channel_status" ON "notification"."notifications" USING btree ("channel","status","sent_at");--> statement-breakpoint
CREATE UNIQUE INDEX "receipts_unique" ON "notification"."receipts" USING btree ("provider","provider_ref","status");--> statement-breakpoint
CREATE INDEX "trace_correlation" ON "platform"."trace_events" USING btree ("correlation_id");