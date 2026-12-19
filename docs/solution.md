# ParikshaHub | Solution and engineering decisions

Algohire Technologies · Software Engineer (Full Stack) take-home assessment

## 1. Problem, scope and priorities

ParikshaHub supports the Saptagiri State Recruitment Board from candidate registration to final selection. The design addresses the board's previous failures in fee collection, centre allocation, admit card freshness, scoring, publication and notification delivery.

The assessment describes approximately 900,000 applicants competing for 3,200 posts, with 450 centres across 30 districts, three examination shifts and 40 recruiting departments. The implementation prioritises correctness of financial and examination state under retries, restarts and concurrent operations. The web portal provides role-specific access to the underlying workflows.

The implemented workflows run on Docker Compose and a reduced-fixture [public Render demonstration](https://parikshahub-qlyp.onrender.com), with simulated external providers. All 18 assessment scenarios pass on reduced-size live fixtures. The allocation planner was separately tested with 900,000 generated candidates. Production-scale persistence, file generation and notification delivery remain unverified.

## 2. Requirements derived from the brief

| Area                         | Derived requirement                                                                                                                                                                                                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Registration and fees        | Candidates register, submit application details and photograph, select exactly three district preferences, and pay ₹500 or receive an eligible waiver. Each fee obligation has one logical settlement.                                                          |
| Allocation                   | Allocate confirmed candidates deterministically in application-time order, respecting district preference, remaining capacity, accessible seating and scribe needs. Record shortages explicitly and preserve unaffected assignments during centre cancellation. |
| Admit cards                  | Generate PDFs asynchronously with current photo, assigned centre and shift, and a verification QR. Reissues become new card versions, with high-priority generation and invalidation of the previous card.                                                      |
| Attendance and scanning      | Ingest resumable, checksum-verified uploads from district hubs. Deduplicate scans, quarantine corruption, route unreadable sheets to review and apply attendance using the most recent valid mark.                                                              |
| Answer keys and objections   | Maintain shift-specific key versions. Accept a paid objection against a provisional key, support alternative correct answers and dropped questions, and refund upheld objections exactly once.                                                                  |
| Scoring and merit            | Trace scores to the scanned sheet, answer key and normalisation version. Use the specified marking and merit tie-break rules. Recompute affected scores after key changes.                                                                                      |
| Publication                  | Prepare a numbered result snapshot, enforce the announced release time, check cohort readiness, and activate one published revision atomically. Retain prior revisions and publish correction reasons.                                                          |
| Notification and departments | Persist delivery records, avoid duplicate candidate/channel sends, fall back from SMS when delivery is unconfirmed, and retry signed department webhooks independently of candidate lookups.                                                                    |
| Access and operation         | Authenticate candidates and staff, enforce candidate ownership and role restrictions, keep files in private object storage, and expose traceable interfaces and recoverable worker queues.                                                                      |

## 3. Conflicts and decision records

The brief leaves several policy and operational questions open. The decisions below explicitly state the behaviour implemented in the project.

| Decision                            | Conflict or open question                                                                                      | Implementation and rationale                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ADR-01. Payment settlement          | A callback may be late, duplicated or disagree with a status query.                                            | Use a stable obligation, lock payment transitions and retain provider attempt identity. Reconciliation resolves unknown outcomes. A known successful settlement takes precedence over a failure report. This limits duplicate charging under retries.                                                                                                                                                  |
| ADR-02. Fair allocation             | Preference, application time and accessibility constraints can compete for the same seat.                      | Process applicants by submission time and a stable ID tie-break. Try their ranked districts, using stable centre and shift order and eligible accessible/scribe capacity. Record an unallocated candidate when no valid seat exists.                                                                                                                                                                   |
| ADR-03. Centre cancellation         | The affected cohort must move without disrupting existing assignments.                                         | Reserve unaffected allocations, release cancelled-centre assignments and reallocate the displaced cohort using available eligible seats. Supersede or revoke affected cards and queue replacement work.                                                                                                                                                                                                |
| ADR-04. Card identity               | Photo changes and centre changes may arrive during generation.                                                 | Store each card version and its object key. The current card is the valid version. Old QR tokens preserve their own invalid status. Separate high-priority and bulk card queues give replacement work dedicated consumer capacity.                                                                                                                                                                     |
| ADR-05. Scan exceptions             | Scoring should continue while human review resolves unreadable or suspect sheets.                              | Hold affected sheets in manual review, quarantine or flagged status as appropriate. Independent scoring work continues. Publication requires an eligible scored sheet for every present candidate, including any necessary resolutions.                                                                                                                                                                |
| ADR-06. Key and scoring model       | A correction may add accepted answers, drop a question or affect only one shift.                               | Keep answer key versions as data and score in integer quarter marks. Recompute scores by shift and key version. A dropped question awards four quarters and any accepted answer awards full credit.                                                                                                                                                                                                    |
| ADR-07. Normalisation and selection | The formula leaves population variance, zero variance, rounding, reservation and post preferences unspecified. | Use population standard deviation and candidate-weighted overall statistics. Store statistics to four decimals, round final scores to two decimals, and assign the overall mean when variance is zero. Rank by score, fewer wrong answers, earlier DOB and stable candidate ID. Fill department vacancies in department-code order. Reservation and post-preference policy require board confirmation. |
| ADR-08. Publication gate            | An exact release minute competes with the requirement for a correct result when data is incomplete.            | Prepare a revision before release and use the effective clock plus transactional readiness checks to activate it. An incomplete cohort delays release. A revised announcement is an operational decision. Corrections are separate numbered revisions with reasons and change history.                                                                                                                 |
| ADR-09. Delivery capacity           | The 100 SMS/s provider cannot send 900,000 messages in 30 minutes.                                             | Persist per-channel delivery state and use receipt-aware WhatsApp fallback. Production planning needs additional parallel WhatsApp capacity to approach the board's deadline. Missing phone numbers prevent both message channels from reaching a candidate.                                                                                                                                           |
| ADR-10. Infrastructure              | Background work must survive failures while the demonstration remains reproducible.                            | Use RabbitMQ durable queues, topic events, consumer acknowledgements, bounded prefetch and retry queues. Transactional outbox records retain announced changes. PostgreSQL stores authoritative state, Redis accelerates result reads and SeaweedFS stores files through its S3 API.                                                                                                                   |

## 4. Architecture and service boundaries

```mermaid
flowchart LR
    Portal[React / Vite portal] --> Gateway[Express gateway]
    Gateway --> Application[Application]
    Gateway --> Payment[Payment]
    Gateway --> Examination[Examination]
    Gateway --> Assessment[Assessment]
    Gateway --> Result[Result]
    Gateway --> Notification[Notification]
    Application & Payment & Examination & Assessment & Result & Notification <--> Broker[(RabbitMQ)]
    Broker <--> Workers[Job workers and outbox relays]
    Application & Payment & Examination & Assessment & Result & Notification & Workers --> Database[(PostgreSQL service schemas)]
    Workers --> Storage[(SeaweedFS / S3)]
    Result --> Cache[(Redis)]
    Payment --> GatewaySim[Payment simulator]
    HubSim[Scanning hub simulator] --> Assessment
    Notification --> VendorSim[SMS / WhatsApp simulator]
    Notification --> DeptSim[Department simulator]
```

| Service      | Owned state and responsibility                                                                    | Boundary rationale                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Application  | Users, candidate profiles, application preferences, status history and payment projection         | Identity and application lifecycle stay independent of provider payment attempts.            |
| Payment      | Fee obligations, payment attempts, provider callbacks, refunds and reconciliation                 | Financial state changes are concentrated in one service and audited independently.           |
| Examination  | Centre and shift capacity, allocation runs, seat assignments, card versions and attendance        | Seat assignments and card validity depend on the same allocation constraints.                |
| Assessment   | Uploads, batches, sheet disposition, answer keys, scores and objections                           | Scanning and scoring are related to the evidence and key versions that determine a raw mark. |
| Result       | Candidate projection, scores, normalisation, merit list, result entries and publication revisions | Ranking, readiness and publication have a distinct lifecycle and read model.                 |
| Notification | Candidate delivery records, channel retries, signatures and department deliveries                 | Provider availability and receipt delays can be handled independently of results.            |

The services use separate logical PostgreSQL schemas in one database deployment. Several reference, reconciliation and readiness queries cross those schemas. This is a deviation from the assessment's strict service-owned database requirement. Moving those dependencies to explicit APIs and event-backed projections is a priority for further architectural work.

### Worker boundaries

| Queue or work group               | Main handler                                                           | Reason for separation                                                            |
| --------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Allocation                        | Compute and persist capacity-safe assignments                          | Large deterministic planning and subsequent database writes are background work. |
| Bulk and high-priority cards      | Produce versioned PDFs, upload objects and update job status           | Reissued cards have separate queue capacity from bulk release work.              |
| Scan ingestion                    | Assemble verified parts, decode sheets and record review status        | Large files and parsing can be slow and independently retried.                   |
| Scoring                           | Score sheets against keys, persist versioned marks and emit progress   | Key changes can trigger substantial recomputation.                               |
| Result publication                | Activate due, ready revisions and rebuild the read model               | Publication has a distinct timing and consistency requirement.                   |
| Candidate and department delivery | Fan out messages, send through vendors, retry webhooks                 | Rate limits and provider outages must have their own retry state.                |
| Maintenance                       | Outbox relays, stale card recovery, reconciliation and delivery sweeps | Persisted state supplies recovery work after interrupted execution.              |

Compose runs a general worker by default and provides specialised card, scoring and delivery replicas through the `scale` profile. [Event contracts and queue details](events.md) describe the binding and retry behaviour.

### Candidate lifecycle

```mermaid
sequenceDiagram
    participant C as Candidate
    participant A as Application
    participant P as Payment
    participant E as Examination
    participant S as Assessment
    participant R as Result
    participant N as Notification
    C->>A: Register and submit
    A-->>P: application.submitted
    C->>P: Pay exam fee
    P-->>A: payment.succeeded
    A-->>E: application.confirmed
    A-->>R: application.confirmed
    E->>E: Allocate seat and generate card
    E-->>N: admit_card.generated
    E-->>S: attendance.recorded
    S->>S: Ingest sheets and score against key
    C->>S: File objection against provisional key
    S-->>P: objection.created
    C->>P: Pay objection fee
    P-->>S: payment.succeeded
    S->>S: Expert review and key correction
    S-->>P: objection.upheld
    P-->>S: refund.succeeded
    S-->>R: score.computed / scoring.completed
    R->>R: Normalise, rank and activate revision
    R-->>N: result.published / result.revised
    C->>R: Read published result and history
    N-->>C: SMS or WhatsApp
```

Application confirmation, score computation and result publication announce durable events through outbox records. The relay publishes with broker confirms and consumers use processed-event records or business-level uniqueness constraints for deduplication. Some job dispatches occur after the owning transaction. A broker outage at that point requires recovery through an existing sweeper where available, or explicit reconciliation.

## 5. Invariants and verification

The following matrix maps the assessment's ten invariants to implementation controls and measured evidence. Fixture-level passes do not establish correctness for arbitrary production workloads.

|   # | Invariant                                            | Implementation and observed evidence                                                                                                                                                                                 |
| --: | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|   1 | One exam-fee charge and one upheld-refund settlement | Obligation and payment locking, provider idempotency and reconciliation. Scenarios 1 and 9 passed with repeated callbacks and one successful settlement/refund.                                                      |
|   2 | No centre/shift over-allocation                      | Capacity checks, allocation planner and database constraints. Scenario 2, generated allocation cases and the 900,000-candidate planner benchmark passed.                                                             |
|   3 | One seat and deterministic allocation                | Unique seat assignment, stable ordering and input hash. Scenario 2 repeated the same input. Scenario 3 tested preservation of unaffected assignments.                                                                |
|   4 | No lost or double-scored sheet                       | Upload checksums, batch/sheet deduplication and versioned score uniqueness. Scenarios 7, 8, 11 and 16 passed. Distinct-byte rescans still require adjudication.                                                      |
|   5 | Mark provenance                                      | Result entries reference candidate, sheet-derived score, key version and normalisation. Scenarios 10 and 18 checked changed scores and exact merit reconstruction.                                                   |
|   6 | Final-key readiness and timed publication            | Publication checks roster, attendance, final keys and scores. Scenario 12 verified no early release. Result lookup tests continued while assessment and workers were stopped.                                        |
|   7 | Visible, numbered result corrections                 | Immutable revision entries, reasons and diff events. Scenario 14 passed across all three shifts, with candidate history and departmental changes.                                                                    |
|   8 | Replaced cards and selections invalidated            | Version-specific QR status and current published selections. Scenarios 3, 5 and 14 checked replacements and revision changes.                                                                                        |
|   9 | Delivery and per-channel deduplication               | Persistent candidate/event/channel records and fallback on unconfirmed SMS. Scenario 13 passed. Latest default fixture delivered to all 120 candidates with phones. One no-phone candidate had only portal access.   |
|  10 | Candidate privacy                                    | Candidate ownership checks, role gates and private PDF download. Cross-candidate card and payment requests were denied, and department payment access was corrected. Further independent security review is pending. |

## 6. Scenario evidence

All 18 scenario IDs passed against a fresh default 120-candidate seed and one additional scenario applicant. A second clean fixture distributed the 121 confirmed candidates across all three shifts and passed all 23 integration tests together in 55.44 seconds. The two injected worker crashes each caused a real process restart.

|   # | Assessment scenario                      | Result and observed evidence                                                                                                                                                              |
| --: | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|   1 | Timeout and duplicate payment callback   | **Pass.** Concurrent payment and accelerated late duplicate callback settled one charge.                                                                                                  |
|   2 | Deterministic allocation                 | **Pass.** Live database invariants and equal input hashes and an independent 900,000-candidate planner benchmark.                                                                         |
|   3 | Centre cancellation                      | **Pass.** Relocated affected candidates, invalidated prior cards and preserved unaffected seats and cards.                                                                                |
|   4 | Card worker killed                       | **Pass.** Worker interruption and restart, stale claim recovery, no missing or duplicate ready cards in the fixture.                                                                      |
|   5 | Updated photo                            | **Pass.** High-priority replacement, invalid prior QR and another candidate's card preserved.                                                                                             |
|   6 | Concurrent card downloads                | **Pass.** 30 concurrent authenticated PDF downloads and a cross-candidate access rejection.                                                                                               |
|   7 | Broken and duplicate scan upload         | **Pass.** Resumed interrupted parts and deduplicated identical sheet bytes across hubs.                                                                                                   |
|   8 | Unreadable sheets                        | **Pass.** Routed generated unreadable scans to manual review and resolved them.                                                                                                           |
|   9 | Paid objections and refunds              | **Pass.** Upheld objection and duplicate callback resulted in one successful refund.                                                                                                      |
|  10 | Revised key and scoring                  | **Pass.** Raw marks changed from 150.00 to 146.25 in the scenario and normalisation versions changed.                                                                                     |
|  11 | Scoring worker crash                     | **Pass.** Worker exited after a committed page and recovered, with one score per sheet and key.                                                                                           |
|  12 | Publication at scheduled time            | **Pass.** No early result and effective-clock activation. Additional tests verified lookups during scoring outage.                                                                        |
|  13 | SMS drops and fallback                   | **Pass.** Forced SMS drop and successful WhatsApp fallback in the local fixture.                                                                                                          |
|  14 | Corrected revision and department outage | **Pass.** Candidate revision history, department retry after a clock-advanced day, and 88 rank changes, 41 score changes and two department-selection changes in the three-shift fixture. |
|  15 | Late and out-of-order attendance         | **Pass.** Ignored the stale mark. The absent candidate's sheet flagged and unscored, then restored after a newer presence mark.                                                           |
|  16 | Corrupt scan                             | **Pass.** Quarantined without a score and resolved through manual review.                                                                                                                 |
|  17 | Event evolution                          | **Pass.** Additive v2 event processed with the existing consumer and duplicate event identity deduplicated.                                                                               |
|  18 | Merit reconstruction                     | **Pass.** Deleted merit entries rebuilt with the published checksum.                                                                                                                      |

The scenarios use accelerated time, synthetic sheets and reduced cohorts to exercise failure semantics. The PDF's large-volume cases for card generation, uploads, objections, rescoring and messaging have not been executed at their full stated counts.

### Additional verification

| Check                         | Measured result                                                                                                                                  |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Unit and generated-case tests | 11/11 passed, including 200 generated allocation cases and 120 generated scoring cases                                                           |
| Portal and access regressions | 5/5 passed, including optional-phone registration, role resources and payment privacy                                                            |
| Cohort audit                  | Verified all 120 seeded candidates for settlement, active card, public QR, result identity and unique rank                                       |
| Responsive browser checks     | 33 role pages at desktop width and 33 at mobile width, plus seven additional confirmed-candidate pages, PDF download and public QR verified      |
| Pure allocation planner       | 900,000 candidates allocated twice with zero shortages and equal SHA-256 checksums. Times were 3,168 ms and 2,154 ms in the latest run           |
| Published lookup load         | 71,095 total responses with zero errors across the latest single-account and 120-account runs, including scoring-offline tests                   |
| Notification coverage         | 120/120 contactable candidates with delivered latest-result notifications in the default fixture and zero duplicate candidate/event/channel rows |

The latest load test started with a cold result-entry cache and rotated through 120 accounts during an assessment and worker outage. At 100 concurrent clients, it measured 2,010 requests/s, p95 of 104 ms and zero errors. These are short local measurements. See [Operations](operations.md) for the complete results, setup and reproduction commands.

## 7. Known limitations and next priorities

| Limitation                             | Engineering impact and next priority                                                                                                                                                                                                                                                                           |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared database and cross-schema reads | Full service-owned database isolation remains incomplete. Replace cross-schema dependencies with explicit interfaces and replayable projections, then test independent service storage outages.                                                                                                                |
| Job publication and retry handoff      | Some committed states still depend on direct post-commit queue publication. The broker error path currently acknowledges the original message before confirming retry publication. Move these handoffs to recoverable outbox-driven dispatch or confirm-before-ack and test broker loss during the transition. |
| Simulator restart                      | Provider state is in memory. Persist simulated provider idempotency and receipt state before treating simulator-restart tests as representative of a durable provider.                                                                                                                                         |
| Scan work at scale                     | Batch assembly is memory-bound, with a 256 MiB batch cap. Streaming ingest, storage retention and manual adjudication of distinct rescans need further work.                                                                                                                                                   |
| Notification eligibility               | An applicant without a phone number can view their result in the portal but cannot receive either simulated messaging channel. Define a verified fallback contact or require contact information with a clear board policy.                                                                                    |
| Security                               | Demo fault controls and accounts are for a disposable environment. Independent privacy and security review, secret management, TLS and database ownership controls are needed before production deployment.                                                                                                    |
| Production volume                      | The live workflow was validated with 121 candidates. The 900,000-candidate test covers only the pure planner. Long-duration, distributed load and full-volume file and message generation remain outstanding.                                                                                                  |
| Public submission artefacts            | The source is available in the [public GitHub repository](https://github.com/namdevnaman/ParikshaHub). A [public Render demonstration](https://parikshahub-qlyp.onrender.com) is available; the separate video-sharing link is pending.                                                                        |

## 8. AI use and verification

OpenCode produced the initial implementation of services, database schema and simulators. Codex read the assessment and inspected the unfinished code, built the portal and Compose setup, corrected scoring and multipart behaviour, added scenario and regression tests, and investigated browser, identity and authorization failures. AI also helped draft and reconcile these engineering documents with the implementation.

Generated changes were checked with TypeScript builds, unit and generated-case tests, live Docker scenarios, database invariant queries, deliberate worker crashes, browser workflows, access-control checks and result load tests. The documented assumptions, limitations and measured fixture sizes should be understood and reviewed by the submitter before the live assessment discussion.

## 9. Repository references

- [README and demonstration accounts](../README.md)
- [OpenAPI interface reference](openapi.yaml)
- [Event and queue catalogue](events.md)
- [Operations and measurements](operations.md)
- [Scenario runner](../scenarios/run.ts), [integration tests](../tests/live.integration.test.ts), [unit tests](../tests/core.unit.test.ts) and [load runner](../load-tests/result-lookups.ts)
