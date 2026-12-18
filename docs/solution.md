# Solution

The assessment describes 900,000 applicants, 3,200 vacancies, 450 centres, three shifts, 150-question papers and strict financial, allocation, result and notification invariants. The implementation prioritises the failure-prone workflows that constitute the minimum evaluation level.

## Architecture

```mermaid
flowchart LR
  Web[React portal] --> Gateway[Express gateway]
  Gateway --> A[Application]
  Gateway --> P[Payment]
  Gateway --> E[Examination]
  Gateway --> S[Assessment]
  Gateway --> R[Result]
  Gateway --> N[Notification]
  A & P & E & S & R & N <--> MQ[(RabbitMQ)]
  MQ --> Workers[Job workers and outbox relays]
  A & P & E & S & R & N & Workers --> DB[(PostgreSQL service schemas)]
  Workers --> S3[(S3-compatible storage)]
  R --> Redis[(Redis read model / clock)]
  P --> Pay[Gateway simulator]
  S --> Hub[Scanning hub simulator]
  N --> Vendor[SMS and WhatsApp simulator]
  N --> Depart[Department simulator]
```

Application owns identity, candidate profiles and application state. Payment owns obligations, attempts, reconciliation and refunds. Examination owns allocation and card versions. Assessment manages scan batches, sheets, keys, scoring and objections. Result computes normalisation, rankings and publication snapshots. Notification owns per-channel deliveries and signed department messages. Each service has a logical PostgreSQL schema, with shared deployment and migration tooling. The current implementation uses cross-schema queries for a number of reference and readiness checks. True database isolation and event-backed read models for all these dependencies remain work.

## Decisions

| Question                 | Decision                                                                                                                                                                                                                                                                   |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fee gateway disagreement | Keep a stable obligation, lock updates, use a stable payment-attempt key and reconcile unknown outcomes. Success takes precedence over late failure.                                                                                                                       |
| Seat order               | Time of application, then candidate/application ID for ties, district preference and stable centre/shift order. On shortages, record unallocated candidates.                                                                                                               |
| Accessibility            | Track ground-floor and scribe counts separately. Only allocate eligible seats.                                                                                                                                                                                             |
| Retried PDFs             | Store an immutable version and object key per card; supersede old cards and favour replacement jobs. QR checks reveal validity and exam logistics.                                                                                                                         |
| Scans                    | Maintain per-hub upload session and checksums. Store small interrupted chunks as immutable S3 objects, verify complete checksum, then ingest. Native legacy multipart sessions remain supported. Limit a batch to 256 MiB.                                                 |
| Unreadable sheets        | Queue for human review. Block publication until attendance and sheets are resolved.                                                                                                                                                                                        |
| Marks                    | Integer quarter-mark ledger, +4/-1/0 quarters, +4 for a dropped question. Accept any correct alternative.                                                                                                                                                                  |
| Normalisation            | Population standard deviations, candidate-weighted overall statistics, four-decimal stored statistics and two-decimal final marks; zero-variance shifts receive overall mean.                                                                                              |
| Merit                    | Score descending, wrong answers ascending, DOB ascending, candidate ID as stable final tie-breaker. Department vacancies consumed in stable department-code order. Reservation and post preference rules are unspecified and need board approval.                          |
| Publication              | Prepare a numbered snapshot and atomically activate it after the effective publication time and readiness checks. An incomplete cohort takes precedence over the advertised minute; the board should announce a revised release time. Candidate history retains revisions. |
| Notifications            | SMS rate cap 100/s is incompatible with 900,000 messages in 30 minutes. Parallel WhatsApp capacity and receipt-driven fallback are necessary; vendor actual capacity must be confirmed.                                                                                    |
| Queue                    | RabbitMQ topic events and durable work queues with publish confirms, acknowledgements, retry TTLs and DLQs. Database outbox rows make announced domain changes retriable. Workers sweep stalled cards, unconfirmed notifications and scheduled releases.                   |

## Scenario scope and evidence

A single `pnpm scenarios` invocation passed all 18 scenario IDs on a fresh Docker Compose deployment with 12 seeded candidates and one additional payment-test applicant. Both the admit card and scoring fault scenarios terminated their worker process; Docker restarted it twice. A second clean deployment also passed all 18 Vitest integration tests in 41.97 seconds, independently of the scenario CLI run. All financial, allocation, scoring and history assertions ran against the live system. These are reduced-scale fixtures, except the separately measured 900,000-candidate planner benchmark.

|   # | Scenario                                  | Observed result                                                                                                                                                                                          |
| --: | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|   1 | Payment timeout and duplicate callback    | Passed, accelerated duplicate callback and concurrent payment                                                                                                                                            |
|   2 | Deterministic allocation                  | Passed, live database invariant checks; separate full-size pure planner test                                                                                                                             |
|   3 | Centre cancellation                       | Passed, relocated affected candidates with replacement cards and preserved unaffected seats/cards                                                                                                        |
|   4 | Worker failure during PDF generation      | Passed, worker exited with code 137, restarted and completed the stale claim                                                                                                                             |
|   5 | Updated photo                             | Passed, a high-priority replacement and invalid old QR; another candidate's card stayed unchanged                                                                                                        |
|   6 | Concurrent downloads                      | Passed, 30 authenticated downloads and a cross-candidate access rejection                                                                                                                                |
|   7 | Broken/resumed scan upload and duplicates | Passed, interrupted parts resumed and cross-hub sheet bytes deduplicated                                                                                                                                 |
|   8 | Unreadable scans                          | Passed, manual review then resolution                                                                                                                                                                    |
|   9 | Objection refunds                         | Passed, duplicate gateway callback, upheld objection and one successful refund                                                                                                                           |
|  10 | Revised key and rescoring                 | Passed, 150.00 to 146.25 raw marks and distinct normalisation versions                                                                                                                                   |
|  11 | Scoring restart                           | Passed, worker exited after a committed page and restarted with exactly one score per key and sheet                                                                                                      |
|  12 | Scheduled publication                     | Passed, complete cohort, no early result, effective-clock activation                                                                                                                                     |
|  13 | SMS drops                                 | Passed, forced SMS drop and one delivered WhatsApp fallback                                                                                                                                              |
|  14 | Corrected revision                        | Passed, revised score, visible earlier history, department outage and clock-advanced webhook retry; the affected small fixture has one occupied shift, so rank movement at full scale remains unverified |
|  15 | Late attendance                           | Passed, stale mark ignored, absent sheet flagged with zero scores, later valid mark restored it                                                                                                          |
|  16 | Corrupt scan                              | Passed, quarantine with zero scores and subsequent manual resolution                                                                                                                                     |
|  17 | Event evolution                           | Passed, an additive version 2 event processed alongside version 1; duplicate event ID did not duplicate projection                                                                                       |
|  18 | Merit rebuild                             | Passed, deleted merit entries regenerated with the published checksum                                                                                                                                    |

The unit suite includes seven tests, 200 generated allocation cases and 120 generated scoring cases. The pure allocation benchmark generated 900,000 candidates and 450 centres. Both runs allocated all 900,000 candidates with zero shortages and equal SHA-256 checksums, taking 967 ms and 712 ms respectively on the local machine. Time includes plan computation and invariant/hash verification, but excludes persisted allocation and PDF generation.

## Limitations

Simulator state is in memory; restarting a simulator loses provider-side idempotency history. The shared PostgreSQL deployment does not enforce database-level service ownership yet. Some jobs are published directly after commit, so additional outbox-based job dispatch and sweepers are needed for broker outages. Raw image assembly is memory-bound; object-part lifecycle cleanup needs a retention policy. Identical scanned bytes are deduplicated; distinct rescans for one candidate need explicit adjudication. DTOs and role permissions require further independent security review before a public deployment. Demonstration scripts are designed for seeded small fixtures. The full-size planner benchmark does not measure 900,000 persisted applications, PDFs or scanned sheets. Production end-to-end scale and multi-user load remain unverified.

## AI usage

OpenCode created the initial services, schema and simulators. Codex read the assessment, inspected the existing code, implemented the frontend and container setup, corrected scoring units and multipart behavior, added test and scenario infrastructure, and checked the build and running demo. The code and trade-offs need the submitter's own review and understanding before a live interview.
