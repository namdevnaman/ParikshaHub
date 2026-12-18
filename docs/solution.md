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

| Question                 | Decision                                                                                                                                                                                                                                                 |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fee gateway disagreement | Keep a stable obligation, lock updates, use a stable payment-attempt key and reconcile unknown outcomes. Success takes precedence over late failure.                                                                                                     |
| Seat order               | Time of application, then candidate/application ID for ties, district preference and stable centre/shift order. On shortages, record unallocated candidates.                                                                                             |
| Accessibility            | Track ground-floor and scribe counts separately. Only allocate eligible seats.                                                                                                                                                                           |
| Retried PDFs             | Store an immutable version and object key per card; supersede old cards and favour replacement jobs. QR checks reveal validity and exam logistics.                                                                                                       |
| Scans                    | Maintain per-hub upload session and checksums. Store small interrupted chunks as immutable S3 objects, verify complete checksum, then ingest. Native legacy multipart sessions remain supported. Limit a batch to 256 MiB.                               |
| Unreadable sheets        | Queue for human review. Block publication until attendance and sheets are resolved.                                                                                                                                                                      |
| Marks                    | Integer quarter-mark ledger, +4/-1/0 quarters, +4 for a dropped question. Accept any correct alternative.                                                                                                                                                |
| Normalisation            | Population standard deviations, candidate-weighted overall statistics, four-decimal stored statistics and two-decimal final marks; zero-variance shifts receive overall mean.                                                                            |
| Merit                    | Score descending, wrong answers ascending, DOB ascending, candidate ID as stable final tie-breaker. Department vacancies consumed in stable department-code order. Reservation and post preference rules are unspecified and need board approval.        |
| Publication              | Prepare a numbered snapshot and atomically activate it after the effective publication time and readiness checks. Candidate history retains revisions.                                                                                                   |
| Notifications            | SMS rate cap 100/s is incompatible with 900,000 messages in 30 minutes. Parallel WhatsApp capacity and receipt-driven fallback are necessary; vendor actual capacity must be confirmed.                                                                  |
| Queue                    | RabbitMQ topic events and durable work queues with publish confirms, acknowledgements, retry TTLs and DLQs. Database outbox rows make announced domain changes retriable. Workers sweep stalled cards, unconfirmed notifications and scheduled releases. |

## Scenario scope and evidence

The runner and automated tests deliberately exercise the real APIs, storage and queues using small fixtures. A passing small fixture is not evidence of 900,000-candidate capacity. Scenarios with no independent test remain unverified.

|   # | Scenario                                  | Current coverage                                                                         |
| --: | ----------------------------------------- | ---------------------------------------------------------------------------------------- |
|   1 | Payment timeout and duplicate callback    | Live runner with accelerated late callback and concurrent pay                            |
|   2 | Deterministic allocation                  | Live repeated run, database capacity/uniqueness assertions and 200 random unit cases     |
|   3 | Centre cancellation                       | Implementation present; unverified                                                       |
|   4 | Worker failure during PDF generation      | Live failure injection and PDF/QR assertions; process-kill stress test pending           |
|   5 | Updated photo                             | High-priority version replacement implemented; unverified                                |
|   6 | Concurrent downloads                      | Authenticated PDF status and download tested once; concurrency pending                   |
|   7 | Broken/resumed scan upload and duplicates | Live interrupted upload, resumed parts and checksum-based sheet deduplication            |
|   8 | Unreadable scans                          | Manual-review state implemented; unverified                                              |
|   9 | Objection refunds                         | Idempotent refund path implemented; unverified                                           |
|  10 | Revised key and rescoring                 | Live two-version scoring and normalisation checks                                        |
|  11 | Scoring restart                           | Broker retry and unique score rows implemented; unverified                               |
|  12 | Scheduled publication                     | Effective clock, readiness and serving implemented; complete publication fixture pending |
|  13 | SMS drops                                 | Vendor simulator and receipt sweep/fallback implemented; unverified                      |
|  14 | Corrected revisions                       | Versioned snapshots and webhook delivery implemented; unverified                         |
|  15 | Late attendance                           | Latest marked time wins; late events update projection; unverified                       |
|  16 | Corrupt scan                              | Quarantine path implemented; unverified                                                  |
|  17 | Event evolution                           | Envelope version and tolerant payload validation; mixed-version test pending             |
|  18 | Merit rebuild                             | Deterministic normalisation/checksum and rebuild endpoint; deletion recovery pending     |

## Limitations

Simulator state is in memory; restarting a simulator loses provider-side idempotency history. The shared PostgreSQL deployment does not enforce database-level service ownership yet. Some jobs are published directly after commit, so additional outbox-based job dispatch and sweepers are needed for broker outages. Raw image assembly is memory-bound; object-part lifecycle cleanup needs a retention policy. Identical scanned bytes are deduplicated; distinct rescans for one candidate need explicit adjudication. DTOs and role permissions require further independent security review before a public deployment. Demonstration scripts are designed for seeded small fixtures. Load testing and 900,000-candidate capacity remain separate questions.

## AI usage

OpenCode created the initial services, schema and simulators. Codex read the assessment, inspected the existing code, implemented the frontend and container setup, corrected scoring units and multipart behavior, added test and scenario infrastructure, and checked the build and running demo. The code and trade-offs need the submitter's own review and understanding before a live interview.
