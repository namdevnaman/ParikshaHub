# Event, queue and webhook catalogue

This document describes the actual event and job contracts used by ParikshaHub. HTTP interfaces are documented in [openapi.yaml](openapi.yaml).

## Envelope and delivery

Domain events are published to the durable RabbitMQ topic exchange `pariksha.events` using the event type as the routing key. The envelope is JSON.

```json
{
  "id": "a UUID",
  "type": "application.confirmed",
  "version": 1,
  "occurredAt": "2026-12-19T09:00:00.000Z",
  "producer": "application",
  "correlationId": "a UUID",
  "payload": {}
}
```

`causationId` is optional. IDs are UUID strings unless otherwise noted. Timestamp fields are ISO-8601 strings. Dates of birth and exam dates are date strings. Monetary amounts ending in `Paise` are integer paise. Raw scoring also stores integer quarter marks (`rawQuarters`).

The owning transaction writes an outbox record with the event envelope. A maintenance worker publishes it with broker confirmation before marking the outbox row `published_at`. A crash after publish can cause redelivery. Handlers use processed-event records, business keys, uniqueness constraints and state checks to make repeated processing safe. The broker uses service-specific durable queues, enabling independent consumer progress.

The event types and envelope constructor are defined in [packages/core/src/events.ts](../packages/core/src/events.ts). Producer payloads and consumer schemas in the service source are authoritative where optional fields differ.

## Domain events

The payload column lists the principal contract fields. A dash in the consumer column means there is currently no business consumer bound to the event. The envelope is retained in the producer's outbox history. All events below use version 1 unless the version column states otherwise.

### Application and payment

| Type                      | Version                                | Producer    | Payload                                                                                                                                                                                                                                                                                    | Consumer                                                                       |
| ------------------------- | -------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `application.submitted`   | 1                                      | Application | `applicationId`, `candidateId`, `candidateName`, `dob`, nullable `phone`, `email`, nullable `photoKey`, `examId`, `applicationNo`, `submittedAt`, `preferences[]` (`districtId`, `districtName`, `priority`), `accessibility`, `needsScribe`, `waiverRequested`, nullable `waiverCategory` | Payment creates the exam fee obligation                                        |
| `application.confirmed`   | 1, additive v2 accepted in scenario 17 | Application | Submission payload plus `confirmedAt`                                                                                                                                                                                                                                                      | Examination and Result update candidate projections                            |
| `candidate.photo.updated` | 1                                      | Application | `candidateId`, `applicationId`, `photoKey`, `updatedAt`                                                                                                                                                                                                                                    | Examination creates a high-priority replacement card when applicable           |
| `obligation.created`      | 1                                      | Payment     | `obligationId`, nullable `applicationId` / `objectionId`, `candidateId`, `purpose`, `amountPaise`, `paymentReference`                                                                                                                                                                      | —                                                                              |
| `payment.succeeded`       | 1, 2 (current)                         | Payment     | `paymentId`, `obligationId`, nullable `applicationId` / `objectionId`, `candidateId`, `purpose`, `amountPaise`, `method`, `paidAt`. Version 2 adds `gatewayRef`                                                                                                                            | Application handles exam fees/waivers. Assessment handles objection fees       |
| `payment.failed`          | 1                                      | Payment     | `paymentId`, `obligationId`, `applicationId`, `objectionId`, `candidateId`, `purpose`, `reason`                                                                                                                                                                                            | Application                                                                    |
| `refund.succeeded`        | 1                                      | Payment     | `refundId`, `objectionId`, `obligationId`, `paymentId`, `candidateId`, `amountPaise`, `gatewayRef`, `refundedAt`                                                                                                                                                                           | Assessment updates objection refund state. Application records receipt in logs |

A waiver is represented by a zero-amount `payment.succeeded` event with `method: "WAIVER"`. The payment-success producer supports v1 without `gatewayRef` and v2 with it.

### Examination

| Type                    | Version | Producer           | Payload                                                                                                                                                                      | Consumer                                                             |
| ----------------------- | ------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `centre.cancelled`      | 1       | Examination        | `centreId`, `centreCode`, `centreName`, `runId`, `reason`                                                                                                                    | —                                                                    |
| `allocation.completed`  | 1       | Examination        | `runId`, `examId`, `allocatedCount`, `unallocatedCount`, `inputHash`, algorithm version and run-specific allocation fields                                                   | —                                                                    |
| `admit_card.generated`  | 1       | Examination worker | `cardId`, `candidateId`, `applicationId`, `version`, `qrToken`, `s3Key`, `verifyUrl`, `rollNumber`, `seatNo`, `centreId`, `shiftId`, `examDate`, `reportingTime`, `priority` | Notification                                                         |
| `admit_card.superseded` | 1       | Examination        | Card identity, candidate and application identity, version and reason, with replacement metadata when present                                                                | —                                                                    |
| `admit_card.revoked`    | 1       | Examination        | Card identity, candidate and application identity, version, cancelled-centre and reason metadata                                                                             | Notification                                                         |
| `admit_card.failed`     | 1       | Examination worker | Card/job identity, candidate identity and failure details                                                                                                                    | —                                                                    |
| `attendance.recorded`   | 1       | Examination        | `attendanceId`, `centreId`, `shiftId`, `candidateId`, `applicationId`, `status` (`PRESENT` or `ABSENT`), `markedAt`                                                          | Assessment updates attendance projection and handles affected sheets |

### Assessment

| Type                   | Version | Producer          | Payload                                                                                                                                                                              | Consumer                                                    |
| ---------------------- | ------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| `scan.batch.received`  | 1       | Assessment        | `batchId`, `uploadId`, `hubId`, `centreId`, `shiftId`, `fileName`, `totalSize`, `checksum`, `receivedAt`                                                                             | —                                                           |
| `sheet.processed`      | 1       | Assessment worker | `sheetId`, `batchId`, sheet/candidate/application and shift references, `checksum`, `status`, `flagged`, `confidence`, `reviewReason`                                                | —                                                           |
| `sheet.quarantined`    | 1       | Assessment        | Sheet identity, batch and related identity, reason                                                                                                                                   | —                                                           |
| `sheet.manual_review`  | 1       | Assessment worker | Sheet identity, batch and related identity, reason                                                                                                                                   | —                                                           |
| `answer_key.published` | 1       | Assessment        | `keyId`, `examId`, `shiftId`, `keyVersion`, `status`, `publishedAt`, `supersedesKeyIds[]`, `droppedQuestions[]` with changed-question/reason metadata when supplied                  | Result records key metadata                                 |
| `score.computed`       | 1       | Assessment worker | `scoreId`, `sheetId`, `applicationId`, `candidateId`, `shiftId`, `keyVersionId`, `rawQuarters`, `rawScore`, `correct`, `wrong`, `blank`, `dropped`, `computedAt`                     | Result updates its score projection                         |
| `scoring.completed`    | 1       | Assessment worker | `keyVersionId`, `examId`, `shiftId`, `keyVersion`, `keyStatus`, `scoredSheets`, `totalSheets`, `pending`, `manualReview`, `quarantined`, `flagged`, `newlyScored`, `source`          | Result reconciles final scoring and normalisation readiness |
| `objection.created`    | 1       | Assessment        | `objectionId`, `candidateId`, `applicationId`, `keyId`, `shiftId`, `questionNo`, `reason`, `amountPaise`                                                                             | Payment creates the objection fee obligation                |
| `objection.reviewed`   | 1       | Assessment        | `objectionId`, candidate/application identity, `keyId`, `questionNo`, `decision`, `resolution`, `reviewedBy`, `reviewedAt` with new key and corrected question for upheld objections | —                                                           |
| `objection.upheld`     | 1       | Assessment        | `objectionId`, `candidateId`, `applicationId`, `keyId`, `newKeyId`, `questionNo`, `resolution`                                                                                       | Payment initiates an idempotent refund                      |

### Results and notifications

| Type                                | Version | Producer               | Payload                                                                                                                                                                                                          | Consumer                                                 |
| ----------------------------------- | ------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `result.published`                  | 1       | Result                 | `revisionId`, `revisionNo`, nullable `previousRevisionId`, `examId`, `normalisationId`, `publishedAt`, `publishAt`, `reason`, `entryCount`, `selectedCount`, `checksum`, nullable `diff`                         | Notification creates result fanout work                  |
| `result.revised`                    | 1       | Result                 | Publication payload. `diff` contains added, removed, score/rank/selection/department change counts and affected candidate/department counts                                                                      | Notification creates revised-result fanout work          |
| `department.notification.requested` | 1       | Result or Notification | `departmentId`, department code/name, `revisionId`, `revisionNo`, `previousRevisionId`, `examId`, `eventKey`, selection `type`, `reason`, `publishedAt`, `vacancies`, `selectedCount`, `candidates[]`, `changes` | Notification persists a signed webhook delivery          |
| `notification.requested`            | 1       | Notification           | Discriminated by `kind`. For `result`: `eventKey`, `revisionId`, `revisionNo`, `template`, optional `reason` and `examId`. For `direct`: `candidateId`, `eventKey`, `template`, `data`                           | Notification enqueues fanout or direct notification work |
| `notification.deliver.requested`    | 1       | Notification           | `channel` (`SMS` or `WHATSAPP`), `ids[]` of notification records                                                                                                                                                 | Notification enqueues channel-specific delivery work     |

The shared event constants also declare `application.status.changed`, `fee.waived`, `score.invalidated`, `normalisation.completed` and `notification.delivered`. These are reserved names rather than active business-event producers in the current implementation. The corresponding state changes are stored in their owning database records.

## Event consumer queues

| Durable queue         | Owning consumer | Bound routing keys                                                                                                                                                                  |
| --------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `events.application`  | Application     | `payment.succeeded`, `payment.failed`, `refund.succeeded`                                                                                                                           |
| `events.payment`      | Payment         | `application.submitted`, `objection.created`, `objection.upheld`                                                                                                                    |
| `events.examination`  | Examination     | `application.confirmed`, `candidate.photo.updated`                                                                                                                                  |
| `events.assessment`   | Assessment      | `attendance.recorded`, `payment.succeeded`, `refund.succeeded`                                                                                                                      |
| `events.result`       | Result          | `application.confirmed`, `score.computed`, `scoring.completed`, `answer_key.published`                                                                                              |
| `events.notification` | Notification    | `result.published`, `result.revised`, `admit_card.generated`, `admit_card.revoked`, `department.notification.requested`, `notification.requested`, `notification.deliver.requested` |

## Background job queues

Job messages are JSON payloads sent directly to durable queues. The AMQP properties carry message identity, correlation ID and priority when available. They use the current payload contract below, independently of the versioned domain event envelope.

| Queue                  | Producer                                           | Payload                                                                                                          | Worker prefetch |
| ---------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------: |
| `q.allocation`         | Examination route                                  | `runId`, optional `kind` (`full` or `reallocate`) and `centreId`                                                 |               2 |
| `q.admit_card.bulk`    | Allocation/card issuance and maintenance           | `jobId`, optional `correlationId`, fault metadata for demonstration                                              |              10 |
| `q.admit_card.high`    | Photo/centre changes and maintenance               | Same card job shape, high-priority queue                                                                         |               5 |
| `q.scan.ingest`        | Assessment upload completion                       | `batchId`                                                                                                        |               2 |
| `q.scoring`            | Assessment key, attendance and ingestion workflows | `kind` (`key_published` or `score_pending`), optional `keyId`, `shiftId`, `correlationId`, `crashAfterFirstPage` |               2 |
| `q.result.publish`     | Result scheduling or publication workflow          | `revisionId`, `examId`, optional `correlationId`                                                                 |               5 |
| `q.notification`       | Notification consumer and maintenance              | `kind` (`send`, `result.fanout` or `direct`), associated channel/IDs, revision or candidate metadata             |              10 |
| `q.department.webhook` | Notification consumer and delivery sweeper         | `deliveryId`                                                                                                     |               5 |

The default workers subscribe to all listed job queues. Specialised replicas use `WORKER_QUEUES`, as configured in [docker-compose.yml](../docker-compose.yml). The general worker retains responsibility for maintenance relays and sweeps. Prefetch values are defined in [workers/src/index.ts](../workers/src/index.ts).

## Retry, replay and compatibility

Each consumer queue has five delayed retry queues (`.retry.1` through `.retry.5`) with TTLs of 1, 5, 30, 120 and 300 seconds. Messages that exhaust these attempts go to the `.dlq` queue. Retry metadata includes the attempt count, last error and original queue for dead letters. Successful handlers acknowledge broker deliveries after completing work.

The current retry implementation acknowledges the original message before retry publication is confirmed. A broker failure in that interval may lose the retry. Some direct post-commit job publications have a related recovery gap. This limitation is recorded in the [solution document](solution.md). Before replaying a dead letter, inspect its business record, correct the failure and retain the original event ID or job ID so deduplication remains effective.

Additive payload evolution is supported by consumer schemas accepting or ignoring extra fields. Scenario 17 verifies a v2 `application.confirmed` carrying extra metadata alongside existing consumers and checks duplicate event handling. Breaking schema changes require explicit compatible handlers and a migration strategy. `payment.succeeded` is a concrete v1/v2 contract in normal operation.

## Department webhook verification

The department delivery worker signs a JSON body containing `deliveryId`, `eventKey`, `revisionId`, `departmentId`, `type` and `data`, which contains the selection and change details. The receiver gets these headers:

| Header                   | Value                                 |
| ------------------------ | ------------------------------------- |
| `x-pariksha-delivery-id` | Stable delivery UUID                  |
| `x-pariksha-event`       | `department.result`                   |
| `x-pariksha-timestamp`   | Unix milliseconds as a decimal string |
| `x-pariksha-signature`   | `sha256=<hex digest>`                 |

For a real recruiting-department receiver, compute HMAC-SHA256 over the decimal timestamp, a literal period and the unmodified UTF-8 request body using the department's shared secret. Validate the digest in constant time and reject malformed or stale requests. Persist the delivery ID before applying a selection revision, and return a success response for an already processed delivery. Apply only the expected exam and department's revision and reconcile the current selection if revision numbers are out of order.

The local simulator verifies the signature over `JSON.stringify(req.body)` and deduplicates delivery IDs in memory. The current simulator has no timestamp-age enforcement and loses its receipt history on restart. A production receiver should preserve the original body bytes, enforce a freshness window and store receipt identity durably.

The notification database persists delivery attempts and leases. The default department delivery backoff is 2 seconds, 10 seconds, 1 minute, 10 minutes, 1 hour, 6 hours and 24 hours. Expired leases and due failed deliveries are swept for retry. Exhausted deliveries are marked `DEAD` for operator investigation. Scenario 14 simulates an endpoint outage, advances the effective clock and verifies recovery.

Relevant implementations are [the delivery worker](../services/notification/src/lib/delivery.ts), [signature helpers](../packages/core/src/auth.ts) and [department simulator](../simulators/department-simulator/src/index.ts).
