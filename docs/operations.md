# ParikshaHub | Operations and capacity plan

## Deployment

Docker Compose starts PostgreSQL 16, RabbitMQ 3.13, Redis 7, SeaweedFS S3, database migrations, six domain services, gateway, job workers, simulators and the seed. Only gateway port 8080 is mapped to the host. All demo data uses named volumes. In a production deployment, separate credentials and database roles, secure the broker and S3, limit simulator controls and add TLS at the ingress.

When debugging, use the correlation ID from an HTTP response, the gateway health endpoint, service logs and outbox/processed event rows. RabbitMQ confirms are required before the relay marks an event published. Inspect queue depth and dead letters before replay. Track PDF job status, scan quarantine and review backlog, per-key score counts, publication readiness, unsuccessful payment reconciliation and notification receipt latency. Alert on increasing DLQ depth, stale card claims, unfinished scoring near publication and unconfirmed fees.

## Current deployment and recovery

The full local environment is available at [http://localhost:8080](http://localhost:8080). The latest complete fixture ran in an isolated Compose project, preserving the primary portal's demo records.

The [public Render demonstration](https://parikshahub-qlyp.onrender.com) runs the `render-demo` Docker target on a free 512 MB instance in Singapore. It starts PostgreSQL, RabbitMQ, Redis and SeaweedFS alongside one Node.js process containing separate domain HTTP listeners, simulators and workers. The startup script generates per-boot application secrets, migrates the database, seeds six confirmed candidates and one draft, and runs payment and result-publication scenarios with an additional applicant before issuing admit cards. The gateway health endpoint reports readiness after the fixture is populated.

A free service suspends after inactivity and rebuilds its disposable data at each restart. Cold starts may take several minutes. The local Compose setup preserves state in named volumes and supports independent process restarts for fault-injection testing. The free deployment is for fictional-data review; production hosting requires durable independent storage, stronger access controls and capacity testing. See [Render free instance limits](https://render.com/docs/free).

| Component                          | Scaling or recovery approach                                                                                                                                          |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gateway and domain APIs            | Scale stateless instances behind an ingress when moving beyond Compose. Keep authentication configuration consistent across instances.                                |
| Allocation and cards               | Scale card workers independently and retain separate high-priority and bulk queues. Keep the allocation transaction and seat constraints authoritative.               |
| Assessment                         | Scale scan-ingest and scoring workers during peak sheet intake. Keep uploads and scoring state in durable storage before reporting completion.                        |
| Result                             | Scale authenticated result read API instances and Redis capacity. Retain the database revision pointer and immutable result entries.                                  |
| Delivery                           | Scale notification and department webhook workers independently within provider rate limits. Keep delivery leases and idempotency state in the database.              |
| PostgreSQL, RabbitMQ, Redis and S3 | Plan storage, connection limits, backup and restore, disk alarms and production replication separately. The local deployment uses named volumes and single instances. |

Useful commands during an isolated failure investigation:

```sh
docker compose ps -a
curl http://localhost:8080/health
docker compose logs --tail=100 workers assessment result payment
docker compose exec rabbitmq rabbitmqctl list_queues name messages_ready messages_unacknowledged consumers
docker compose exec workers node -e "fetch('http://127.0.0.1:4110/health').then(r=>r.json()).then(console.log)"
```

For a stuck job, first inspect its durable record and correlation ID. Check pending and unacknowledged work, the worker's outbox/sweeper state and the downstream service's health. Recover the failed dependency, then let the owning worker reclaim expired work or retry the durable job. Inspect `.dlq` entries before a controlled replay. Retain message and business identities during recovery to preserve deduplication.

### Monitoring and alerting plan

The current services emit structured logs and health endpoints. The worker endpoint reports queue subscriptions, uptime, outbox relay statistics and sweeper state. The following thresholds are illustrative production alert targets to tune during load testing. They are not configured monitoring rules in the local stack.

| Signal                  | Example trigger                                                               | Operator action                                                                                                                           |
| ----------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| API health and latency  | Repeated failed health checks, sustained 5xx errors or rising result p95      | Inspect gateway/upstream logs and dependency health. Scale the saturated tier and assess database/Redis latency.                          |
| Broker depth and age    | Backlog grows faster than arrival rate or a job exceeds its workflow deadline | Check consumers and processing rate. Add specialised workers within database and provider limits.                                         |
| Dead letters and outbox | New DLQ records or unannounced events remain pending                          | Diagnose the failure before replay. Compare business state with event history and preserve event/job IDs.                                 |
| Payment settlement      | Pending or ambiguous obligations age past the reconciliation window           | Query the payment provider via reconciliation using the existing attempt identity. Investigate mismatched amounts and repeated callbacks. |
| Card generation         | Stale processing claims or rising failed/high-priority jobs                   | Recover worker and object-store connectivity. Allow the maintenance sweep to reclaim stale jobs and verify current card versions.         |
| Scan and scoring        | Rising corrupt/unreadable backlog or missing final scores before release      | Assign reviewers, reconcile attendance, and inspect the per-key scoring and readiness counts. Prevent incomplete publication.             |
| Result revision         | Due revision fails readiness, cache pointer disagrees with the database       | Investigate missing attendance/sheets/final keys. Rebuild from authoritative immutable data and reschedule if needed.                     |
| Candidate delivery      | SMS receipt latency or fallback backlog rises                                 | Check the vendor rate limit and receipt outcomes. Route eligible fallback work within available WhatsApp capacity.                        |
| Department delivery     | Failed/dead deliveries or pending leases age unexpectedly                     | Check endpoint availability, signatures and revisions. Allow retry after restoration and verify department selection state.               |
| Storage and database    | Rising disk usage, lock contention or pool saturation                         | Apply back-pressure, resize capacity and review retention/partitioning and connection limits.                                             |

### How correctness is preserved during incidents

Payment transitions use row locks and stable provider idempotency identities. Reconciliation repairs ambiguous outcomes. Allocation updates are subject to capacity and uniqueness constraints. Raw marks retain their sheet and key-version provenance, and completed scoring jobs can be retried without inserting duplicate scores for that sheet and key. The published result pointer activates a prepared snapshot transactionally only after readiness checks and the effective publication time. Corrections generate a new revision and notify the affected departments.

The current retry handoff has an acknowledged-original-before-confirmed-retry gap, and some direct job publications follow the database transaction. These need stronger durable handoff mechanisms for production broker-failure guarantees. See [Solution](solution.md) and [Event catalogue](events.md).

## Capacity and constraints

- Admit card demand is 900,000 downloads in 48 hours, averaging 5.21/s, with a much larger launch burst. Pre-generate PDFs asynchronously, cache verified status and issue short-lived private object URLs for authorized downloads in production. Present implementation proxies PDFs through the examination service.
- Result demand is 2,000,000 lookups/hour, around 556/s on average. Scale stateless gateway/result instances and partition/warm the result read model before announcement. Publication should remain a single atomic activation. Cache misses and database connections are likely first constraints.
- Result notification target is 900,000 in 1,800 s, requiring 500/s. SMS handles 100/s or 180,000 in 30 minutes. Even for perfect SMS delivery it takes 2.5 hours. Use concurrent WhatsApp traffic within vendor capacity.
- Keep bounded queues and retry with a backoff sequence of 1, 5, 30, 120 and 300 seconds before DLQ. Independent high-priority card queues avoid waiting behind bulk work. Scale workers using Compose replicas, and restart components individually. PostgreSQL remains the source of truth for money and marks.
- Estimate storage from actual card/image sizes. At 100 KB/card and 500 KB/sheet, 900,000 of each would be about 540 GB before duplicate uploads, replicas and historical versions. These example sizes are planning assumptions.

### Admit-card release measurement

The default 120-candidate fixture plus the scenario applicant exercised a live generation run, including a killed PDF worker and subsequent recovery. Scenario 4 completed in approximately 21.38 seconds in that run, including restart and stale-claim recovery. The concurrent-download scenario generated 30 authenticated downloads and checked a cross-candidate access rejection. These measurements establish retry behaviour and a small release test. A sustained 900,000-card generation and distribution benchmark is still required for production planning.

When preparing a release, finish allocation first and pre-generate bulk PDFs before notifying candidates. The high-priority queue remains available for photo updates and centre replacements. Measure job age, completed cards per second, failed attempts and S3 latency. Capacity planning should account for the release burst, not just the 48-hour average demand.

## Measured result lookup test

On the local development stack, using one authenticated candidate and five seconds per stage, with result publication pending, the Node load runner measured:

| Concurrent clients | Requests/s | p50 (ms) | p95 (ms) | p99 (ms) | Errors |
| -----------------: | ---------: | -------: | -------: | -------: | -----: |
|                  5 |      1,517 |        3 |        5 |        6 |      0 |
|                 20 |      3,693 |        5 |        8 |       13 |      0 |
|                 50 |      4,865 |        9 |       17 |       21 |      0 |

This is the unpublished lookup path (zero published responses), one machine and one candidate token. Later sections report published fixtures, distinct candidate IDs, cold-entry-cache startup and service interruptions. Production networking and sustained load remain unmeasured. See `pnpm load` for reproducible concurrency steps and configure `LOAD_DURATION_MS` for longer tests.

## Published result measurements

After publishing a 31-candidate revision on the separate container stack, the same test produced:

| Concurrent clients | Requests/s | p50 (ms) | p95 (ms) | p99 (ms) | Errors |
| -----------------: | ---------: | -------: | -------: | -------: | -----: |
|                  5 |      3,820 |        1 |        2 |        5 |      0 |
|                 20 |      6,675 |        3 |        5 |        8 |      0 |
|                 50 |      7,212 |        6 |       12 |       18 |      0 |

Every response in this run indicated the revision was published. The test reuses one candidate and exercises a warm cache. The authoritative revision-pointer validation was then added and the warm published test re-run, producing the following historical baseline.

| Concurrent clients | Requests/s | p50 (ms) | p95 (ms) | p99 (ms) | Errors |
| -----------------: | ---------: | -------: | -------: | -------: | -----: |
|                  5 |      2,845 |        1 |        3 |        6 |      0 |
|                 20 |      5,225 |        3 |        6 |       10 |      0 |
|                 50 |      5,581 |        8 |       14 |       22 |      0 |

All 68,347 sampled lookups in these three final stages were published responses. For the independent allocation planner benchmark, `pnpm test:scale` allocated nine lakh candidates against 450 centres with zero unallocated in two deterministic runs (967 and 712 ms), including hash and capacity assertions. The CPU benchmark excludes database and file generation throughput.

## 120-candidate end-to-end verification (19 December 2026)

The default 120-candidate seed plus the scenario applicant completed all 18 examination scenarios. A warm published-result test used five seconds per stage, one authenticated candidate, and the local Docker deployment. The scoring service and workers were stopped for the second run.

| Scoring services | Concurrency | Requests | Requests/s | p95 (ms) | p99 (ms) | Errors |
| ---------------- | ----------: | -------: | ---------: | -------: | -------: | -----: |
| Running          |           5 |    4,243 |        847 |       16 |       29 |      0 |
| Running          |          20 |    7,231 |      1,444 |       30 |       53 |      0 |
| Running          |          50 |    4,829 |        964 |      127 |      198 |      0 |
| Running          |         100 |    8,173 |      1,617 |      132 |      191 |      0 |
| Stopped          |           5 |    5,586 |      1,116 |        9 |       18 |      0 |
| Stopped          |          20 |    4,557 |        908 |       48 |      103 |      0 |
| Stopped          |          50 |    5,220 |      1,040 |       95 |      133 |      0 |
| Stopped          |         100 |    5,859 |      1,163 |      171 |      245 |      0 |

Every response in both runs was a published result. Higher concurrency increased tail latency. The local planner benchmark allocated all 900,000 applicants twice with identical checksums and zero shortages in 3,168 and 2,154 ms while other local verification tasks were running. These are local reduced-scale measurements of the live result API and a separate pure planner benchmark.

The published revision contained 121 candidates. All 120 with a phone number had a delivered result notification for that revision. The one without a phone number had a published portal result, but neither simulated messaging channel could deliver to them. No duplicate candidate/event/channel rows were present.

### Reproducing the three-shift fixture

The ordinary 120-candidate seed fits entirely in S1. To exercise cross-shift normalisation without creating hundreds of thousands of database rows, start a new disposable Compose project, wait for seeding, and retain one shift per district in a repeating S1/S2/S3 pattern before any allocation. Run this only against a fresh test database.

```sh
WEB_PORT=8094 PUBLIC_ORIGIN=http://localhost:8094 SEED_CANDIDATES=120 docker compose -p ph-three-shift up -d --build
docker compose -p ph-three-shift wait seed
docker compose -p ph-three-shift exec -T postgres psql -v ON_ERROR_STOP=1 -U pariksha -d pariksha <<'SQL'
DELETE FROM examination.centre_shifts cs
USING examination.centres c, examination.districts d, examination.shifts s
WHERE cs.centre_id = c.id AND c.district_id = d.id AND cs.shift_id = s.id
  AND s.code <> 'S' || (1 + mod(regexp_replace(d.code, '[^0-9]', '', 'g')::int - 1, 3))::text;
SQL
WEB_PORT=8094 docker compose -p ph-three-shift run --rm --no-deps tools pnpm test:integration
```

The measured fixture published results for 41 candidates in S1, 40 in S2 and 40 in S3. All 23 tests passed, including two genuine worker restarts. The corrected revision changed 88 ranks and 41 normalised scores, with two candidates moving between department selections.

A further result lookup test rotated through 120 distinct authenticated candidate IDs, with `LOAD_REQUIRE_PUBLISHED=true`, after clearing the test revision's cached entry keys and stopping the assessment service and workers. Login completed before measurement, and the result runner checked each response's candidate ID.

| Concurrency | Distinct candidates | Requests | Requests/s | p95 (ms) | p99 (ms) | Errors |
| ----------: | ------------------: | -------: | ---------: | -------: | -------: | -----: |
|          20 |                 120 |    7,444 |      1,486 |       25 |       47 |      0 |
|          50 |                 120 |    7,858 |      1,566 |       73 |      104 |      0 |
|         100 |                 120 |   10,095 |      2,010 |      104 |      153 |      0 |

All 25,397 responses contained the expected candidate's published result. The first stage began with a cold entry cache, and subsequent requests warmed it. These are local results without WAN latency.

## Rough monthly cost model

The public demonstration uses the free Render web-service plan. The table uses illustrative unit rates for separately provisioned infrastructure to make the cost drivers transparent. Assume a 30-day month, 540 GB of primary stored files, 540 GB of release-month egress and four continuously provisioned compute instances for the indicative larger environment.

| Item                                       | Assumed rate and quantity                    | Illustrative monthly cost (USD) |
| ------------------------------------------ | -------------------------------------------- | ------------------------------: |
| Single host for a local-scale public demo  | $0.02/hour × 720 hours                       |                          $14.40 |
| Demo persistent volume                     | 50 GB × $0.10/GB-month                       |                           $5.00 |
| **Indicative demo subtotal**               | Compute and disk only                        |                      **$19.40** |
| Larger environment compute                 | 4 × $0.06/hour × 720 hours                   |                         $172.80 |
| Primary object storage                     | 540 GB × $0.025/GB-month                     |                          $13.50 |
| Release-month file egress                  | 540 GB × $0.10/GB                            |                          $54.00 |
| **Indicative larger-environment subtotal** | Compute, one storage copy and release egress |                     **$240.30** |

The larger subtotal is a partial planning model. Production database HA and backups, broker replication, Redis, object-store redundancy, monitoring and additional worker instances must be priced separately. Notifications are a potentially large variable cost based on SMS/WhatsApp delivery counts and agreed vendor charges. Actual capacity and monthly cost depend on a tested deployment, provider region, retention rules and service-level requirements. These rates are assumptions rather than current vendor quotations.
