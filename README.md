# ParikshaHub

Distributed examination and recruitment management platform

ParikshaHub is a distributed examination platform developed for the Algohire Technologies Software Engineer (Full Stack) take-home assessment. It supports the fictional Saptagiri State Recruitment Board throughout the examination lifecycle, including applicant registration, payments, allocation, scoring, result publication and final merit-based selection.

The system prioritises financial correctness, capacity-safe seat allocation, durable background jobs, answer-sheet and mark provenance, controlled result releases and failure recovery. It includes a responsive web portal, six independent domain service processes, a gateway, job workers, a message broker, persistent data stores and simulators for the external systems described in the assessment.

## Project status and links

| Deliverable                 | Status or location                                                             |
| --------------------------- | ------------------------------------------------------------------------------ |
| Running portal              | [http://localhost:8080](http://localhost:8080)                                 |
| Health check                | [http://localhost:8080/health](http://localhost:8080/health)                   |
| Walkthrough video           | [Local narrated ParikshaHub demonstration](docs/parikshahub-demo.mp4)          |
| Source and automated tests  | This repository                                                                |
| Solution document           | [docs/solution.md](docs/solution.md)                                           |
| Interface reference         | [docs/openapi.yaml](docs/openapi.yaml) and [docs/events.md](docs/events.md)    |
| Operations document         | [docs/operations.md](docs/operations.md)                                       |
| Brand kit                   | [docs/brand/BRANDKIT.md](docs/brand/BRANDKIT.md)                               |
| Design system               | [docs/brand/DESIGN_SYSTEM.md](docs/brand/DESIGN_SYSTEM.md)                     |
| Public GitHub repository    | [namdevnaman/ParikshaHub](https://github.com/namdevnaman/ParikshaHub)          |
| Public demonstration        | [https://parikshahub-qlyp.onrender.com](https://parikshahub-qlyp.onrender.com) |
| Public health check         | [Deployment health](https://parikshahub-qlyp.onrender.com/health)              |
| External video-sharing link | Pending                                                                        |

The latest verification passed all 18 assessment scenarios, 23 integration tests and 11 unit tests. The published-result load runs recorded 71,095 successful responses with zero errors. An independent planner benchmark allocated 900,000 generated candidates with zero shortages and identical allocation checksums across two runs.

The live examination scenarios ran on reduced-size fixtures with up to 121 confirmed applicants. The 900,000-candidate benchmark covers the pure allocation planner. The source repository and a smaller hosted demonstration are publicly available.

## Contents

- [Quick start](#quick-start)
- [Demo accounts and portal capabilities](#demo-accounts-and-portal-capabilities)
- [Brand and design system](#brand-and-design-system)
- [Assessment requirements](#assessment-requirements)
- [Architecture and technology stack](#architecture-and-technology-stack)
- [End-to-end examination workflow](#end-to-end-examination-workflow)
- [Correctness invariants and engineering decisions](#correctness-invariants-and-engineering-decisions)
- [Interfaces and fault simulators](#interfaces-and-fault-simulators)
- [Testing and scenario runner](#testing-and-scenario-runner)
- [Assessment scenario results](#assessment-scenario-results)
- [Performance and capacity](#performance-and-capacity)
- [Operations and recovery](#operations-and-recovery)
- [Repository structure and documentation](#repository-structure-and-documentation)
- [Known limitations and AI usage](#known-limitations-and-ai-usage)

## Quick start

Docker Engine with the Docker Compose plugin is required. Clone the repository and start the platform from the repository root.

```sh
git clone https://github.com/namdevnaman/ParikshaHub.git
cd ParikshaHub
```

One command starts the complete platform.

```sh
docker compose up --build -d
```

Open [http://localhost:8080](http://localhost:8080). The first startup builds the portal and services, starts PostgreSQL, RabbitMQ, Redis and object storage, runs database migrations, launches workers and seeds the demonstration data. The `migrate` and `seed` containers exit successfully after completing their work.

### Hosted demonstration

Open [ParikshaHub on Render](https://parikshahub-qlyp.onrender.com). The free deployment starts six confirmed candidates (`cand001`–`cand006`), the editable candidate draft and a scenario-created applicant, including published results and generated admit cards. Use the same demo credentials and role sign-in buttons described below.

The hosted container uses PostgreSQL, RabbitMQ, Redis and SeaweedFS, with the domain listeners, workers and simulators sharing a Node.js process to fit the 512 MB free plan. Render suspends idle free services and discards local storage on restart; allow a few minutes for a cold start and use only fictional demonstration data. The local Compose configuration is the independently restartable service topology with durable named volumes and the 120-candidate default fixture.

### Check the installation

```sh
docker compose ps -a
docker compose wait seed
curl http://localhost:8080/health
```

The health response should contain `ok: true` and `webBuilt: true`. If startup is still progressing, inspect the logs using `docker compose logs -f seed` or the relevant service's logs.

The default seed creates the following records.

| Fixture                          | Quantity |
| -------------------------------- | -------: |
| Confirmed candidates             |      120 |
| Candidate with an editable draft |        1 |
| Examination centres              |      450 |
| Districts                        |       30 |
| Shifts                           |        3 |
| Departments                      |       40 |

The confirmed candidates are eligible for seat allocation and admit-card generation. Result publication becomes available after attendance, answer-sheet ingestion, final-key scoring and normalisation are completed. A newly seeded project can be taken to published results by running the assessment scenario suite.

### Runtime configuration

| Variable                                                  | Default or purpose                                                                |
| --------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `WEB_PORT`                                                | `8080`, the exposed gateway port                                                  |
| `PUBLIC_ORIGIN`                                           | `http://localhost:8080`, the external origin used for links                       |
| `SEED_CANDIDATES`                                         | `120`, number of seeded confirmed candidates                                      |
| `DEMO_MODE`                                               | `true` in local Compose, enabling demo authentication and demonstration behaviour |
| `WORKER_QUEUES`                                           | Comma-separated job queue selection for specialised worker instances              |
| `WORKER_MAINTENANCE`                                      | Enables general maintenance relays/sweepers unless set to `false`                 |
| `SCENARIO_SEED`                                           | Identifies scenario-created applicants and scan batches                           |
| `LOAD_CANDIDATES`, `LOAD_CONCURRENCY`, `LOAD_DURATION_MS` | Configure the result lookup load runner                                           |

To run on a different local port, set the gateway port and public origin together.

```sh
WEB_PORT=8081 PUBLIC_ORIGIN=http://localhost:8081 docker compose up -d
```

The infrastructure uses named volumes. Stop the deployment while preserving its data with `docker compose stop`, and start it again with `docker compose up -d`. Use a different Compose project name for independent test data and fault injection.

## Demo accounts and portal capabilities

The sign-in screen includes one-click demo access to the displayed roles. Email/password sign-in is also available. Every seeded account uses the demo password `Pariksha@2026`. Append `@pariksha.local` to account names in the table.

| Account             | Role                      | Available portal pages and operations                                                                                                                                                                  |
| ------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `candidate`         | Candidate, draft          | Overview, Application, Payments, Admit card, Objections, Results and Notifications. Edit details, upload a photograph and submit an application.                                                       |
| `cand001`–`cand120` | Confirmed candidates      | Same candidate portal. Use email/password sign-in to inspect an individual confirmed applicant.                                                                                                        |
| `admin`             | Examination administrator | Overview, Applications, Centres, Allocation, Admit cards, Attendance, Scanning, Answer keys, Results and Notifications. Allocate seats, cancel centres, issue cards and manage examination operations. |
| `result`            | Result administrator      | Results, Normalisation and Publication. Recompute rankings, prepare, schedule, publish or cancel unpublished revisions.                                                                                |
| `finance`           | Finance officer           | Overview, Payments and Reconciliation. Inspect fee obligations and reconcile ambiguous payments.                                                                                                       |
| `scan`              | Scanning operator         | Scanning and Attendance. Generate simulated sheet uploads, resume interrupted uploads and inspect attendance.                                                                                          |
| `reviewer`          | Answer-sheet reviewer     | Review queue. Inspect manual-review and quarantined sheets and submit valid answer responses.                                                                                                          |
| `expert`            | Subject expert            | Answer keys, Review objections and Scoring. Create and publish key versions, review paid objections and start rescoring.                                                                               |
| `helpdesk`          | Helpdesk officer          | Applications and Attendance. Inspect applications and record attendance.                                                                                                                               |
| `dept`              | Recruiting department     | Home Department selections for the current published result.                                                                                                                                           |
| `dept-finance`      | Recruiting department     | Finance Department selections for the current published result.                                                                                                                                        |

Public QR-card verification is available through the card's verification link without candidate authentication. Candidate payment records, personal application data and protected PDF downloads use account and ownership checks.

## Brand and design system

The portal uses self-hosted IBM Plex Sans and IBM Plex Mono, the forest-and-paper palette and a three-layer token architecture in `apps/web/src/tokens.css`. Logo files and font licences live in `apps/web/public/brand` and `apps/web/public/fonts`.

- [Brand kit](docs/brand/BRANDKIT.md): logo system, palette, contrast, type roles, voice and usage rules.
- [Design system](docs/brand/DESIGN_SYSTEM.md): tokens, layout, components, states, accessibility and the review checklist.

## Assessment requirements

The assessment describes a board that selects approximately 3,200 government employees from 900,000 applicants. Its examination system must cope with high traffic, conflicting gateway reports, centre cancellations, unreliable scan uploads, answer-key corrections, late attendance and provider outages.

### Given facts and scale targets

| Requirement                 | Assessment value                                                    |
| --------------------------- | ------------------------------------------------------------------- |
| Annual applicants and posts | Approximately 900,000 applicants and 3,200 posts                    |
| Exam footprint              | 450 centres, 30 districts, three shifts over two days               |
| Centre capacity             | 200–1,200 seats, subject to per-shift and accessibility constraints |
| Exam fee                    | ₹500, with a full waiver for eligible applicants                    |
| Answer-key objection        | ₹100 per question, refunded once if upheld                          |
| District preferences        | Three ranked districts per candidate                                |
| Admit card demand           | Approximately 900,000 downloads within 48 hours of release          |
| Scanning workload           | Approximately 200,000 sheet images per night from 30 district hubs  |
| Answer sheet                | 150 questions per shift, with shift-specific papers                 |
| Result-day traffic          | Approximately 2,000,000 result lookups during the first hour        |
| Notification target         | Approximately 900,000 candidates within 30 minutes of publication   |
| SMS provider                | 100 messages/s and approximately 2% silent drops                    |
| Recruiting departments      | Approximately 40, with signed selection notifications               |

### Functional requirements and implemented workflows

| Area                   | Implementation                                                                                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Candidate applications | Registration, draft editing, personal details, photograph, three preferences, accessibility, waiver request and submission history                                                          |
| Payment settlement     | Fee obligations, simulator charges, callback deduplication, status reconciliation and refund records                                                                                        |
| Allocation             | Deterministic planning by application time and district preference, centre/shift capacity constraints, ground-floor and scribe needs, unallocated list and centre-cancellation reallocation |
| Admit cards            | Queued PDF generation, private object storage, authorised download, current photo/version, priority reissue, QR validity and card history                                                   |
| Attendance             | Centre/shift/candidate attendance marks and handling of late or out-of-order updates                                                                                                        |
| Scanning               | Resumable uploads, part/batch checksums, deduplication, synthetic scan failures, unreadable review and corrupt-image quarantine                                                             |
| Key management         | Versioned provisional and final keys per shift, 150 question validation, alternate answers and dropped questions                                                                            |
| Objections             | Candidate filing, paid objection review, upheld correction, idempotent refund and scoring update                                                                                            |
| Results                | Raw score projection, normalisation, merit ranking, departmental assignments, timed publication, revision history and rebuildable result entries                                            |
| Notifications          | Persisted per-channel sends, delivery receipts, SMS fallback to WhatsApp and signed department delivery with retries                                                                        |
| Administration         | Role-specific browser workspaces, typed record selection and forms, pagination, status feedback, queue and service visibility                                                               |
| Operability            | One-command Compose startup, migrations, seeded data, scalable workers, scenario runner, tests, health endpoints and correlation identifiers                                                |

## Architecture and technology stack

### System overview

```mermaid
flowchart LR
    UI[React / Vite portal] --> GW[Express gateway]
    GW --> A[Application service]
    GW --> P[Payment service]
    GW --> E[Examination service]
    GW --> S[Assessment service]
    GW --> R[Result service]
    GW --> N[Notification service]
    A & P & E & S & R & N <--> MQ[(RabbitMQ)]
    MQ <--> W[Background workers]
    A & P & E & S & R & N & W --> DB[(PostgreSQL service schemas)]
    R --> C[(Redis cache and clock)]
    W --> O[(SeaweedFS / S3 files)]
    P <--> PS[Payment simulator]
    HS[Scanning hub simulator] --> S
    N <--> VS[SMS / WhatsApp simulator]
    N --> DS[Department simulator]
```

| Layer                   | Technology                          | Purpose                                                                   |
| ----------------------- | ----------------------------------- | ------------------------------------------------------------------------- |
| Frontend                | React, Vite, TypeScript             | Responsive candidate and staff portal                                     |
| Gateway/API             | Node.js, Express, TypeScript        | HTTP routing, authentication and domain endpoints                         |
| Relational data         | PostgreSQL 16, Drizzle              | Durable identity, money, allocations, scores, revision and delivery state |
| Cache and testable time | Redis 7                             | Result-entry caching and configurable effective examination time          |
| Messaging               | RabbitMQ 3.13                       | Durable topic events, worker queues, retry TTLs and dead-letter queues    |
| File storage            | SeaweedFS S3-compatible API         | Candidate photographs, generated PDFs, scans and result snapshot objects  |
| Testing                 | Vitest, fast-check, scenario runner | Unit, generated-case, live integration and failure-injection verification |
| Environment             | Docker Compose, pnpm workspace      | Reproducible setup, independent services and scalable worker processes    |

### Service responsibilities

| Service      | Primary responsibility                       | Persistent state                                                                    |
| ------------ | -------------------------------------------- | ----------------------------------------------------------------------------------- |
| Application  | Candidate identity and application lifecycle | Users, applications, preferences, status history and payment projection             |
| Payment      | Money and provider reconciliation            | Obligations, attempts, callbacks, refunds and reconciliation runs                   |
| Examination  | Seat and examination logistics               | Centres, shifts, allocation runs, seats, card jobs and attendance                   |
| Assessment   | Evidence, answer keys and marking            | Upload sessions, batch/sheet disposition, keys, objections and raw scores           |
| Result       | Normalisation and release                    | Score projections, candidate profiles, merit entries and immutable result revisions |
| Notification | Provider and department delivery             | Candidate channel records, receipts, endpoint configuration and webhook deliveries  |

The running implementation uses separate logical service schemas in a shared PostgreSQL deployment. Several readiness and reconciliation queries cross schema boundaries. This is a documented deviation from the PDF's strict service-owned database requirement. Dedicated stores, event-backed projections and service APIs would be needed for full isolation.

### Asynchronous workers and events

| Queue                  | Work performed                                     |
| ---------------------- | -------------------------------------------------- |
| `q.allocation`         | Compute and persist allocation runs                |
| `q.admit_card.bulk`    | Generate initial candidate PDFs                    |
| `q.admit_card.high`    | Generate urgent replacement cards                  |
| `q.scan.ingest`        | Verify, unpack and process scan batches            |
| `q.scoring`            | Score eligible sheets against a key version        |
| `q.result.publish`     | Publish a due and ready result revision            |
| `q.notification`       | Candidate notification fanout and channel delivery |
| `q.department.webhook` | Signed department selection delivery and retries   |

Events are published on a RabbitMQ topic exchange to independent service consumer queues. The producer records domain events in a transactional outbox and the relay marks them published after broker confirmation. Consumers use processed-event identities, unique business keys and valid state transitions for deduplication. Retry queues use delays of 1, 5, 30, 120 and 300 seconds before dead-lettering. General workers also run maintenance sweeps for interrupted work.

The [event catalogue](docs/events.md) describes versions, producers, consumers, payload fields, queue prefetch values, webhook signatures and recovery limitations.

## End-to-end examination workflow

```mermaid
sequenceDiagram
    participant C as Candidate
    participant A as Application
    participant P as Payment
    participant E as Examination
    participant S as Assessment
    participant R as Result
    participant N as Notification
    C->>A: Register, complete profile, submit
    A-->>P: application.submitted
    C->>P: Pay ₹500 exam fee
    P-->>A: payment.succeeded
    A-->>E: application.confirmed
    A-->>R: application.confirmed
    E->>E: Allocate seat and generate PDF
    E-->>N: admit_card.generated
    C->>E: Download valid admit card
    E-->>S: attendance.recorded
    S->>S: Ingest scans and publish provisional key
    C->>S: File objection
    S-->>P: objection.created
    C->>P: Pay ₹100 objection fee
    P-->>S: payment.succeeded
    S-->>P: objection.upheld (when approved)
    P-->>S: refund.succeeded
    S->>S: Publish final key and rescore
    S-->>R: score.computed / scoring.completed
    R->>R: Normalise, rank and publish
    R-->>N: result.published / result.revised
    C->>R: Read published result and revision history
    N-->>C: SMS or WhatsApp
```

### Allocation and card lifecycle

1. After payment confirmation or waiver, the examination service receives a candidate projection.
2. Allocation uses submission time, ranked district preferences, stable centre/shift order and eligibility for accessible seating or scribe support.
3. Capacity checks protect each centre/shift, and candidates who cannot receive a valid seat are recorded as unallocated.
4. Workers generate versioned admit-card PDFs. Reissues supersede old versions and receive high-priority queue work. Old QR tokens continue to identify the invalidated card.
5. If a centre is cancelled, the affected candidates are reallocated while unaffected assignments are preserved.

### Scoring, merit and publication rules

Scoring is represented internally in integer quarter marks, allowing exact handling of the assessment's `−0.25` penalty.

| Answer outcome          | Marks | Quarter marks |
| ----------------------- | ----: | ------------: |
| Correct accepted answer | +1.00 |            +4 |
| Wrong answer            | −0.25 |            −1 |
| Unanswered              |  0.00 |             0 |
| Dropped question        | +1.00 |            +4 |

The given normalisation formula is:

```text
normalised = ((raw − shiftMean) / shiftStandardDeviation)
             × overallStandardDeviation + overallMean
```

Final marks are rounded to two decimal places. The implementation stores population-based statistics to four decimal places and uses the overall mean for zero-variance cases. Merit sorting uses descending normalised score, fewer wrong answers, earlier date of birth and a stable candidate ID for a final deterministic tie-break. Department vacancies are filled by stable department-code order while reservation and post-preference rules await clarification.

A result revision is prepared with the normalisation and scoring inputs that produced it. The publication operation checks current roster, attendance, final keys and scores, as well as the effective release time. It activates the complete revision transactionally. A later correction creates a separate revision with a reason and change history, including affected departmental selections.

## Correctness invariants and engineering decisions

The following table maps every invariant in the assessment to the main protections and observed verification.

|   # | Assessment invariant                                          | Protection and test evidence                                                                                                                                                                         |
| --: | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|   1 | Charge an exam fee once and refund an upheld objection once   | Payment obligation and state locking, stable provider attempt keys and reconciliation. Scenarios 1 and 9 passed.                                                                                     |
|   2 | Centre/shift capacity is never exceeded                       | Capacity-aware planner, database checks and accessible seat limits. Scenario 2 and generated allocation cases passed.                                                                                |
|   3 | One seat and identical allocation on the same input           | Stable deterministic order, unique assignments and input hashes. Scenarios 2 and 3 passed.                                                                                                           |
|   4 | Sheets are preserved and counted once                         | Resumable checksummed uploads, identical-sheet deduplication, review states and unique scores by sheet/key. Scenarios 7, 8, 11 and 16 passed.                                                        |
|   5 | Each mark traces to evidence and its versions                 | Sheet-based score, answer-key and normalisation references. Scenarios 10 and 18 passed.                                                                                                              |
|   6 | Publish after final-key scoring and the scheduled time        | Readiness validation, transactional published-revision activation and effective clock. Scenario 12 passed.                                                                                           |
|   7 | Corrections have reasons and numbered visible revisions       | Immutable revision entries, candidate history and department change events. Scenario 14 passed across three shifts.                                                                                  |
|   8 | Replaced cards and selections become invalid                  | Version-specific card verification and current result selection pointer. Scenarios 3, 5 and 14 passed.                                                                                               |
|   9 | Reach candidates without duplicate channel delivery           | Persisted candidate/event/channel identities and fallback. Scenario 13 passed, and latest default run reached all 120 contactable candidates. The no-phone candidate remains a messaging limitation. |
|  10 | Restrict candidate personal details, files and financial data | Candidate ownership checks, role gates and private downloads. Card and payment cross-account access regression checks passed.                                                                        |

The evidence covers the implemented test fixtures. Independent production-scale security and arbitrary-failure verification remain further work.

### Conflicts resolved from the PDF

| Problem or ambiguity                                     | Design decision                                                                                                                                                            |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Payment callback and status query disagree               | Treat a confirmed successful settlement as authoritative and reconcile unknown outcomes using the existing attempt identity.                                               |
| Fair allocation competes with accessibility and capacity | Allocate by application time and district preference using only eligible remaining seats. Explicitly record shortages.                                                     |
| Unreadable sheets interfere with scoring                 | Continue unaffected scoring while reviewed sheets await resolution. Delay release when a required cohort member remains unresolved.                                        |
| Announced time conflicts with incomplete results         | Enforce the earliest release time and require a complete, ready revision. When readiness fails, a new announced time is an operational decision.                           |
| Reissued cards wait behind a large batch                 | Separate urgent card work from bulk work and use distinct versioned PDFs.                                                                                                  |
| SMS capacity cannot satisfy the publication deadline     | Persist channel delivery outcomes and use WhatsApp fallback. 900,000 deliveries in 30 minutes require about 500/s, while SMS alone provides 100/s.                         |
| Ranking and reservation details are incomplete           | Use the specified formula and tie-breaks, population statistics, deterministic final ID and stable department order. Reservation and post preference require board policy. |

See [Solution and engineering decisions](docs/solution.md) for the full decision records, boundaries, scenario evidence and limitations.

## Interfaces and fault simulators

All browser-facing APIs are routed through the gateway. The complete interface reference is [docs/openapi.yaml](docs/openapi.yaml). The following endpoints illustrate the main entry points.

| Method and path                                   | Purpose                                        |
| ------------------------------------------------- | ---------------------------------------------- |
| `POST /api/app/auth/login`                        | Authenticate an account                        |
| `POST /api/app/auth/register`                     | Create a candidate account                     |
| `GET /api/app/applications/me`                    | Read signed-in candidate application           |
| `GET /api/pay/obligations/mine`                   | List the candidate's obligations               |
| `POST /api/pay/obligations/{id}/pay`              | Initiate a fee payment                         |
| `POST /api/exam/admin/allocations/run`            | Start an allocation run                        |
| `POST /api/exam/admin/centres/{id}/cancel`        | Cancel a centre and initiate reallocation      |
| `GET /api/exam/cards/me`                          | Read candidate card status and history         |
| `GET /api/exam/verify/{token}`                    | Public QR verification                         |
| `POST /api/assess/uploads/init`                   | Initialise a scan upload                       |
| `POST /api/assess/admin/scoring/run`              | Queue scoring for available answer keys        |
| `POST /api/result/admin/normalisations/recompute` | Recompute normalisation                        |
| `GET /api/result/me`                              | Read published result                          |
| `GET /api/result/me/history`                      | Read candidate revision history                |
| `POST /api/result/admin/revisions`                | Prepare, schedule or publish a result revision |
| `GET /api/result/departments/me`                  | Read current department selections             |
| `GET /api/notify/me`                              | Read candidate notifications                   |

A simple authenticated API check can use the demo login and its session cookie.

```sh
cookie_file=$(mktemp)
curl -fsS -c "$cookie_file" -X POST http://localhost:8080/api/app/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"cand001@pariksha.local","password":"Pariksha@2026"}'
curl -fsS -b "$cookie_file" http://localhost:8080/api/app/applications/me
curl -fsS -b "$cookie_file" http://localhost:8080/api/result/me
rm -f "$cookie_file"
```

The result response indicates whether a revision is currently published. APIs also accept the returned bearer token.

### Simulated external dependencies

| Simulator               | Faults exercised by scenarios                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------- |
| Payment gateway         | Timeouts, duplicate and late callbacks, provider status queries and refund retries                      |
| Scanning hub            | Generated answer sheets, interrupted uploads, resume, cross-hub duplicates, corrupt or unreadable scans |
| SMS and WhatsApp vendor | Silent SMS drops, delayed receipts, WhatsApp fallback and rate-sensitive sending                        |
| Recruiting department   | Signed webhooks, unavailable endpoint, receipt deduplication and retry after recovery                   |

The simulator and effective-clock endpoints allow repeatable failures in an isolated environment. Concrete fault steps are implemented in [scenarios/run.ts](scenarios/run.ts), and HTTP controls are described in the [OpenAPI reference](docs/openapi.yaml).

## Testing and scenario runner

The full verification suite mutates its test data and injects failures. Start a clean, isolated Compose project on a free port before running it.

```sh
WEB_PORT=8084 PUBLIC_ORIGIN=http://localhost:8084 docker compose -p ph-check up --build -d
WEB_PORT=8084 docker compose -p ph-check wait seed
```

### Available test commands

```sh
# Unit tests and generated cases
WEB_PORT=8084 docker compose -p ph-check run --rm tools pnpm test

# One assessment scenario
WEB_PORT=8084 docker compose -p ph-check run --rm tools pnpm scenario 1

# Both worker-crash scenarios, including their prerequisites
WEB_PORT=8084 docker compose -p ph-check run --rm tools pnpm scenario 4,11

# All 18 assessment scenarios in dependency order
WEB_PORT=8084 docker compose -p ph-check run --rm tools pnpm scenarios

# All live scenarios and regression tests
WEB_PORT=8084 docker compose -p ph-check run --rm tools pnpm test:integration

# Independent 900,000-candidate allocation benchmark
WEB_PORT=8084 docker compose -p ph-check run --rm tools pnpm test:scale
```

Use a fresh project for each independent full scenario or integration run so the prerequisites and deliberate crashes can be reproduced. A single scenario may run other prerequisite workflows. `SCENARIO_SEED` identifies separate scenario-created applicants and batches if rerunning against an existing test database.

### Published-result load test

After publication, the load runner can rotate through all 120 seeded candidates and verify that the returned result is published and belongs to the expected candidate.

```sh
WEB_PORT=8084 docker compose -p ph-check run --rm \
  -e LOAD_REQUIRE_PUBLISHED=true \
  -e LOAD_CANDIDATES=120 \
  -e LOAD_CONCURRENCY=20,50,100 \
  tools pnpm load
```

The default stage duration is five seconds. Configure `LOAD_DURATION_MS`, `LOAD_EMAIL`, `LOAD_CONCURRENCY` and `LOAD_CANDIDATES` as required. The result includes successful response counts, distinct candidates, requests per second, p50/p95/p99 latencies and errors. See the [three-shift fixture and outage reproduction procedure](docs/operations.md#reproducing-the-three-shift-fixture) for a more targeted normalisation and availability test.

### Test coverage

- Unit and generated-case tests check scoring rules, incomplete keys, scoring conservation, deterministic allocation, capacity/accessibility constraints, normalisation, file pack/unpack and record formatting.
- The live suite checks actual service and database outcomes for all 18 assessment scenarios, complete candidate/cohort identity and publication, authentication, payment ownership and role restrictions.
- Failure injection terminates a worker process during card generation and scoring. Docker restarts it and the scenario checks recovery and uniqueness.
- Desktop and mobile browser verification checks all role pages, the candidate lifecycle, PDF download, public QR verification and operational forms.

## Assessment scenario results

The 2026-12-19 multi-shift integration run used 121 confirmed applicants, distributed as 41 in S1, 40 in S2 and 40 in S3. All 23 tests passed in 55.44 seconds, including the 18 numbered assessment scenarios and five portal/cohort regression tests.

|   # | Assessment scenario                                 | Result | Observed evidence                                                                                     |
| --: | --------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------- |
|   1 | Payment timeout and delayed duplicate callback      | Passed | One successful charge after concurrent requests and duplicate callbacks.                              |
|   2 | Deterministic allocation for 900,000 applicants     | Passed | Live database allocation assertions and separate pure planner test at 900,000.                        |
|   3 | Centre cancellation and reallocation                | Passed | Affected seats moved, old cards invalidated and unaffected allocations preserved.                     |
|   4 | Background admit-card worker killed                 | Passed | Real worker restart, stale-claim recovery and no duplicate ready cards in the fixture.                |
|   5 | Candidate updates photo after card generation       | Passed | Urgent replacement card and invalid previous QR.                                                      |
|   6 | Concurrent candidate PDF downloads                  | Passed | 30 authenticated concurrent downloads, plus rejection of an unrelated candidate.                      |
|   7 | Broken/resumed scan upload and repeated batch       | Passed | Interrupted parts resumed and identical cross-hub sheet bytes deduplicated.                           |
|   8 | Unreadable sheets sent for human review             | Passed | Unreadable sheet entered review and was resolved.                                                     |
|   9 | Paid objections and one refund                      | Passed | Objection fee paid, upheld and refunded with one successful refund.                                   |
|  10 | Revised key, dropped question and rescoring         | Passed | Raw score changed from 150.00 to 146.25 in the scenario and a new normalisation version was computed. |
|  11 | Worker crashes halfway through rescoring            | Passed | Real committed-page crash and retry, with one score per sheet/key pair.                               |
|  12 | Scheduled result publication and isolated read path | Passed | No early publication, effective-clock release and successful separate scoring-outage lookup tests.    |
|  13 | SMS silent drop and alternative channel             | Passed | Forced SMS drop followed by delivered WhatsApp fallback.                                              |
|  14 | Corrected revision and a department outage          | Passed | 88 ranks changed, 41 scores changed, two department selections changed and delayed webhook retried.   |
|  15 | Out-of-order offline attendance                     | Passed | Stale mark ignored, absent sheet flagged and restored after updated attendance.                       |
|  16 | Corrupt sheet image                                 | Passed | Quarantined, left unscored and resolved by review.                                                    |
|  17 | Event shape evolves                                 | Passed | Additive v2 event and duplicate identity handled by the existing consumer.                            |
|  18 | Deleted merit list rebuilt                          | Passed | Regenerated merit entries matched the published checksum.                                             |

These results represent reduced live fixtures and accelerated scenario time. The PDF's full-volume card, scan, objection, scoring and notification workloads remain unverified.

### Additional verification summary

| Check                             | Result                                                                                                                        |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Unit tests                        | 11/11 passed, including 200 generated allocation cases and 120 generated scoring cases                                        |
| Integration tests                 | 23/23 passed                                                                                                                  |
| Full default seeded cohort check  | 120/120 candidates verified for payment, card status, QR, result identity and unique rank                                     |
| Role pages on desktop             | 33/33 passed at 1280-pixel viewport                                                                                           |
| Role pages on mobile              | 33/33 passed at 390-pixel viewport                                                                                            |
| Confirmed candidate browser pages | 7/7 passed, plus PDF download and public QR verification                                                                      |
| Worker fault recovery             | Both deliberately terminated processes recovered during the full integration run                                              |
| Candidate privacy                 | Unrelated candidate and department payment-access checks passed                                                               |
| Latest published-result requests  | 71,095 responses, zero errors across three load runs                                                                          |
| Notification delivery             | All 120 contactable candidates received the latest default-fixture revision, with zero duplicate candidate/event/channel rows |

## Performance and capacity

### Allocation benchmark

The independent `pnpm test:scale` run generated 900,000 candidate inputs and 450 centres. Both runs planned all 900,000 seats with zero unallocated candidates and the same SHA-256 allocation checksum. Reversing input ordering for the second run preserved the result. The latest measured executions took 3,168 ms and 2,154 ms, including hash and invariant checking. This benchmark measures planner computation, without the full persisted allocation and file-generation workload.

### Result lookup load

The first two measurement runs used one authenticated candidate and generated 45,698 successful published-result responses across normal operation and an assessment/worker outage. A subsequent run used 120 distinct candidate accounts while assessment and workers were stopped. It began with a cold entry cache, verified candidate identity and produced these results:

| Concurrent clients | Distinct candidates | Requests | Requests/s |    p95 |    p99 | Errors |
| -----------------: | ------------------: | -------: | ---------: | -----: | -----: | -----: |
|                 20 |                 120 |    7,444 |      1,486 |  25 ms |  47 ms |      0 |
|                 50 |                 120 |    7,858 |      1,566 |  73 ms | 104 ms |      0 |
|                100 |                 120 |   10,095 |      2,010 | 104 ms | 153 ms |      0 |

All 25,397 responses in the multi-account outage run were published results. Local throughput exceeded the PDF's approximately 556 lookups/s average target in this short fixture run, while tail latency increased with concurrency. Sustained distributed load, real network latency, cold-cache traffic at full population and database failover require further measurement.

### Infrastructure capacity planning

- **Admit cards:** 900,000 downloads in 48 hours average 5.21/s, before accounting for launch bursts. Pre-generate PDFs, prioritise urgent reissues and scale card workers and object delivery independently. The measured reduced-size worker-kill scenario completed in approximately 21.38 seconds including recovery.
- **Result day:** 2,000,000 lookups per hour average about 556/s. Scale stateless result processes, warm the read model and monitor database connection pressure and Redis latency.
- **Notifications:** 900,000 in 1,800 seconds require 500/s. The SMS rate cap can handle only 180,000 in 30 minutes. Parallel reliable channel capacity is essential to achieving the target.
- **Storage:** At illustrative sizes of 100 KB per card and 500 KB per sheet, 900,000 of each total about 540 GB before duplicates, revisions and redundancy.

The [operations document](docs/operations.md) contains the complete measurements, outage conditions, recovery procedures and cost assumptions.

## Operations and recovery

### Scale worker replicas

Docker Compose supports additional general workers and specialised queues. Keep the general worker active for outbox relays and maintenance work.

```sh
docker compose up -d --scale workers=2
docker compose --profile scale up -d --scale card-workers=2 --scale scoring-workers=2 --scale delivery-workers=2
```

### Restart an individual component

Run fault demonstrations against the isolated test project. For a simple worker interruption in that project:

```sh
WEB_PORT=8084 docker compose -p ph-check kill workers
WEB_PORT=8084 docker compose -p ph-check up -d workers
```

The documented worker-crash scenarios inject failures at known points during work, which gives a stronger recovery test than stopping an idle worker. The test tools enable real process crashes in scenarios 4 and 11 with automatic restart by Compose.

### Health and monitoring

```sh
docker compose ps -a
docker compose logs --tail=100 workers assessment result payment
docker compose exec rabbitmq rabbitmqctl list_queues name messages_ready messages_unacknowledged consumers
docker compose exec workers node -e "fetch('http://127.0.0.1:4110/health').then(r=>r.json()).then(console.log)"
```

Use the correlation ID from requests or jobs to trace related service logs and outbox records. Monitor queue depth and age, dead letters, unfinished outbox rows, stale card claims, unsettled payment obligations, final-key scoring readiness, result revision consistency and notification receipts. Alert thresholds in the [operations document](docs/operations.md#monitoring-and-alerting-plan) are proposed production targets, with local structured logs and health endpoints as the implemented observability foundation.

When a failure happens, preserve the durable business record, identify the downstream error, recover the dependency and retry with the same event or job identity where applicable. Payment reconciliation and immutable marks/revisions protect the authoritative values during recovery.

### Troubleshooting

| Symptom                                        | Check                                                                                                                                                                                                   |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gateway unavailable                            | Inspect `docker compose ps -a`, gateway logs and host port 8080. An old local development gateway can intercept the same port. Choose an unused `WEB_PORT` or stop the conflicting development process. |
| Portal loads with a failed service             | Inspect `/health` and the named upstream service's logs. Wait for migration and seeding before testing.                                                                                                 |
| Candidate card has not appeared                | Check application confirmation, the allocation run, card queue and worker health.                                                                                                                       |
| Payment remains pending                        | Inspect obligation/attempt state and initiate finance reconciliation.                                                                                                                                   |
| Upload or scoring is incomplete                | Inspect the batch, missing parts, review queue, attendance and current key version.                                                                                                                     |
| Result cannot be published                     | Review missing attendance/sheets, incomplete final-key scoring, active key versions and scheduled publication time.                                                                                     |
| Notification or department delivery is delayed | Inspect receipt status, failed deliveries, provider health and the backoff schedule.                                                                                                                    |

### Rough monthly cost estimate

The operations model uses illustrative assumptions rather than a realised infrastructure bill. A single demo host and disk total about $19.40/month under the assumed rates. An indicative larger deployment subtotal of $240.30/month accounts for four compute instances, 540 GB of primary object storage and a release-month egress volume. Database HA, replicated broker and cache, backups, monitoring, additional workers and SMS/WhatsApp costs require separate pricing and capacity tests.

## Repository structure and documentation

```text
parikshahub/
├── apps/web/                 React/Vite frontend
├── services/
│   ├── gateway/              HTTP gateway and static portal
│   ├── application/          Authentication and applications
│   ├── payment/              Obligations, callbacks and refunds
│   ├── examination/          Seats, attendance and admit cards
│   ├── assessment/           Scan uploads, keys, objections and scores
│   ├── result/               Normalisation, merit and publication
│   └── notification/         Candidate and department delivery
├── workers/                  Job consumers, outbox relays and sweeps
├── simulators/               Payment, hub, messaging and department simulators
├── packages/
│   ├── core/                 Shared primitives, events, auth and configuration
│   ├── db/                   Drizzle schema, database access and migrations
│   └── bus/                  RabbitMQ infrastructure
├── scenarios/run.ts          Runnable failure-injection scenarios
├── tests/                    Unit and live integration tests
├── load-tests/               Result lookup load runners
├── scripts/                  Seed, migration, development and planner benchmark
├── docs/                     Solution, interfaces, operations, brand and demo video
├── Dockerfile
├── docker-compose.yml
└── README.md
```

### Assessment deliverable checklist

| PDF deliverable                                                                                                           | Repository location and status                                                |
| ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Source code, services, workers, infrastructure, simulators, tests and scenario runner                                     | Present in the repository                                                     |
| One-command README with usage, scaling and demo logins                                                                    | This document                                                                 |
| Solution with derived requirements, conflicts, design decisions, architecture, scenario results, limitations and AI usage | [docs/solution.md](docs/solution.md)                                          |
| OpenAPI for HTTP and department interfaces                                                                                | [docs/openapi.yaml](docs/openapi.yaml)                                        |
| Messages, versions, producers, consumers, queues, retry and signature contracts                                           | [docs/events.md](docs/events.md)                                              |
| Operational capacity, recovery, monitoring, load and monthly cost estimate                                                | [docs/operations.md](docs/operations.md)                                      |
| Brand kit and interface design system                                                                                     | [docs/brand/BRANDKIT.md](docs/brand/BRANDKIT.md) and [docs/brand/DESIGN_SYSTEM.md](docs/brand/DESIGN_SYSTEM.md) |
| Public GitHub repository                                                                                                  | [Public GitHub repository](https://github.com/namdevnaman/ParikshaHub)        |
| Public live deployment with demo data                                                                                     | [Public Render demonstration](https://parikshahub-qlyp.onrender.com)          |
| Walkthrough video and public sharing link                                                                                 | [Local narrated walkthrough](docs/parikshahub-demo.mp4), sharing link pending |

### Source references

- [Scenario runner](scenarios/run.ts)
- [Live integration tests](tests/live.integration.test.ts) and [unit/property tests](tests/core.unit.test.ts)
- [Result lookup load runner](load-tests/result-lookups.ts)
- [Pure allocation benchmark](scripts/allocation-scale.ts)
- [Database migrations](packages/db/migrations)
- [Docker Compose configuration](docker-compose.yml)

## Local development without Compose

Start PostgreSQL, RabbitMQ, Redis and an S3-compatible object store separately. Install Node.js 22 or newer and the pinned pnpm version from `package.json`.

```sh
cp .env.example .env
pnpm install
pnpm build
pnpm dev
```

With the service endpoints configured and database available, run `pnpm db:migrate` as needed and `pnpm db:seed` to prepare the demo data. Avoid running the development gateway on the same host port as the Docker gateway.

## Known limitations and AI usage

### Documented limitations

| Area                    | Remaining work                                                                                                                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database boundaries     | Several services use cross-schema queries in the shared PostgreSQL deployment. Strict independent service-owned stores and event-backed projections still require implementation.              |
| Durable broker handoff  | Some jobs publish after the database transaction, and the error path acknowledges the source before confirming retry publication. Stronger outbox dispatch and broker-outage tests are needed. |
| Simulator persistence   | Payment and other provider simulators retain some state in memory and can lose idempotency/receipt history on restart.                                                                         |
| Scan and file volume    | Large scan assembly remains memory-bound. Object-part retention, distinct rescans and production-volume file throughput need additional work.                                                  |
| Messaging eligibility   | The no-phone applicant completed published results, but SMS and WhatsApp require a valid contact number. An alternative contact policy remains open.                                           |
| Production verification | The live test fixtures contain 121 confirmed candidates, while full production scale, long-duration remote load, HA infrastructure and independent security review remain outstanding.         |
| External publication    | The free public demo uses disposable state and a reduced fixture. A separate video-sharing link remains pending.                                                                               |

### AI assistance

OpenCode contributed the initial implementation of the services, database schema and simulators. Codex inspected the assessment, continued implementation, developed the portal and local environment, improved correctness, added verification, diagnosed identity and access issues, and produced the engineering documentation.

Changes have been checked through TypeScript builds, automated scenarios, generated-case tests, database assertions, genuine worker restarts, candidate and role browser testing, privacy checks and result lookup load runs. The [solution document](docs/solution.md#8-ai-use-and-verification) provides additional context on assumptions and limitations.

The demo accounts, credentials and simulator controls are intended for disposable fictional-data environments. Production operation requires managed secrets, HTTPS, restricted fault controls and service/data access policies.
