# Event and queue catalogue

Events are published to the durable RabbitMQ topic exchange `pariksha.events` using the event type as routing key. The envelope is JSON:

```json
{
  "id": "UUID",
  "type": "application.confirmed",
  "version": 1,
  "occurredAt": "ISO-8601",
  "producer": "application",
  "correlationId": "UUID",
  "causationId": "optional UUID",
  "payload": {}
}
```

Each service stores outbox events in its schema. The relay publishes with broker confirms and then stamps `published_at`. Consumers track event IDs per handler. Deliveries are at least once. Additive payload changes are compatible where Zod strips unknown fields. Breaking versions need explicit compatibility handlers.

| Event family                                                                          | Producer                         | Payload identifiers and fields                                                                    | Consumer                           |
| ------------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------- |
| application.submitted / application.confirmed                                         | Application                      | applicationId, candidateId, examId, candidate profile, preferences, accessibility, waiver state   | Payment / Examination and Result   |
| application.status.changed                                                            | Application                      | applicationId, status                                                                             | Audit                              |
| candidate.photo.updated                                                               | Application                      | candidateId, applicationId, photoKey, photoVersion                                                | Examination                        |
| payment.succeeded / payment.failed                                                    | Payment                          | obligationId, paymentId, reference, amountPaise, purpose, candidateId, applicationId, objectionId | Application and Assessment         |
| fee.waived / refund.succeeded                                                         | Payment                          | obligationId, candidateId, purpose, objectionId, amountPaise                                      | Audit / Application, Assessment    |
| objection.created / objection.reviewed / objection.upheld                             | Assessment                       | objectionId, candidateId, applicationId, keyId, questionNo, decision                              | Payment / Audit                    |
| allocation.completed / centre.cancelled                                               | Examination                      | allocation run ID, counts, centre ID and reason                                                   | Audit                              |
| admit_card.generated / admit_card.revoked / admit_card.superseded / admit_card.failed | Examination                      | cardId, candidateId, applicationId, version, reason                                               | Notification for generated/revoked |
| attendance.recorded                                                                   | Examination                      | candidateId, shiftId, centreId, applicationId, status, markedAt                                   | Assessment                         |
| scan.batch.received                                                                   | Assessment                       | batchId, uploadId, hubId, shiftId, checksum, totalSize                                            | Audit                              |
| sheet.processed / sheet.quarantined / sheet.manual_review                             | Assessment                       | sheetId, batchId, candidateId, shiftId, checksum, status/reason                                   | Audit                              |
| answer_key.published                                                                  | Assessment                       | keyId, examId, shiftId, keyVersion, status, superseded IDs                                        | Result                             |
| score.computed / score.invalidated                                                    | Assessment                       | scoreId, sheetId, candidateId, keyVersionId, shiftId, rawQuarters, rawScore, counts               | Result for computed                |
| scoring.completed                                                                     | Assessment                       | keyId, examId, pending, scoredSheets                                                              | Result                             |
| normalisation.completed                                                               | Result                           | normalisationId, key versions, statistics, checksum                                               | Audit                              |
| result.published / result.revised                                                     | Result                           | revisionId, revisionNo, examId, reason, diff counts                                               | Notification                       |
| notification.requested / notification.deliver.requested / notification.delivered      | Notification and domain services | notification identity, candidateId, message, channel                                              | Notification for requested         |
| department.notification.requested                                                     | Result / Notification            | departmentId, revisionId, event type, payload                                                     | Notification                       |

The precise payload validations are in the service `consumers.ts` files and producer payload constructors. All currently emitted envelopes use version 1 unless deliberately overridden.

| Queue                | Work                                              |
| -------------------- | ------------------------------------------------- |
| events.application   | Payment/fee projection                            |
| events.payment       | Application fee/objection/refund orchestration    |
| events.examination   | Confirmed applications and updated photos         |
| events.assessment    | Attendance and objection payments                 |
| events.result        | Candidate profiles, scores and key/scoring status |
| events.notification  | Result, card and webhook notifications            |
| q.allocation         | runId, kind and optional centreId                 |
| q.admit_card.bulk    | jobId                                             |
| q.admit_card.high    | priority jobId                                    |
| q.scan.ingest        | batchId                                           |
| q.scoring            | kind and keyId/sheetId                            |
| q.result.publish     | revisionId, examId                                |
| q.notification       | job kind, notification/revision ID                |
| q.department.webhook | deliveryId                                        |

Every consumer queue has retry queues with TTLs 1s, 5s, 30s, 120s and 300s and a terminal `.dlq`. Consumers acknowledge successful work and use broker-confirmed retries on failure.

Department webhooks carry `x-pariksha-timestamp` and `x-pariksha-signature: sha256=<hex>`. Verify with HMAC-SHA256 over the timestamp, a literal period and the exact request body bytes, using the department's shared secret. Compare in constant time, reject stale timestamps and deduplicate by event/delivery identity before applying a new revision.
