import { newId } from "./ids";
import type { ServiceName } from "./constants";

export interface EventEnvelope<T = unknown> {
  id: string;
  type: string;
  version: number;
  occurredAt: string;
  producer: ServiceName;
  correlationId: string;
  causationId?: string;
  payload: T;
}

export function makeEvent<T>(
  type: string,
  payload: T,
  options: {
    producer: ServiceName;
    version?: number;
    correlationId?: string;
    causationId?: string;
    occurredAt?: Date;
    id?: string;
  },
): EventEnvelope<T> {
  return {
    id: options.id || newId(),
    type,
    version: options.version ?? 1,
    occurredAt: (options.occurredAt ?? new Date()).toISOString(),
    producer: options.producer,
    correlationId: options.correlationId || newId(),
    causationId: options.causationId,
    payload,
  };
}

export const EVENTS = {
  applicationSubmitted: "application.submitted",
  applicationConfirmed: "application.confirmed",
  applicationStatusChanged: "application.status.changed",
  candidatePhotoUpdated: "candidate.photo.updated",
  paymentSucceeded: "payment.succeeded",
  paymentFailed: "payment.failed",
  refundSucceeded: "refund.succeeded",
  feeWaived: "fee.waived",
  objectionCreated: "objection.created",
  objectionReviewed: "objection.reviewed",
  objectionUpheld: "objection.upheld",
  allocationCompleted: "allocation.completed",
  admitCardGenerated: "admit_card.generated",
  admitCardSuperseded: "admit_card.superseded",
  admitCardRevoked: "admit_card.revoked",
  admitCardFailed: "admit_card.failed",
  attendanceRecorded: "attendance.recorded",
  scanBatchReceived: "scan.batch.received",
  sheetProcessed: "sheet.processed",
  sheetQuarantined: "sheet.quarantined",
  sheetManualReview: "sheet.manual_review",
  answerKeyPublished: "answer_key.published",
  scoreComputed: "score.computed",
  scoreInvalidated: "score.invalidated",
  scoringCompleted: "scoring.completed",
  normalisationCompleted: "normalisation.completed",
  resultPublished: "result.published",
  resultRevised: "result.revised",
  notificationRequested: "notification.requested",
  notificationDelivered: "notification.delivered",
  departmentNotificationRequested: "department.notification.requested",
} as const;

export type EventType = (typeof EVENTS)[keyof typeof EVENTS];

export interface QueueNames {
  allocation: string;
  admitCardBulk: string;
  admitCardHigh: string;
  scanIngest: string;
  scoring: string;
  resultPublish: string;
  notification: string;
  departmentWebhook: string;
}

export const QUEUES: QueueNames = {
  allocation: "q.allocation",
  admitCardBulk: "q.admit_card.bulk",
  admitCardHigh: "q.admit_card.high",
  scanIngest: "q.scan.ingest",
  scoring: "q.scoring",
  resultPublish: "q.result.publish",
  notification: "q.notification",
  departmentWebhook: "q.department.webhook",
};

export function eventQueue(type: string): string {
  return `events.${type}`;
}
