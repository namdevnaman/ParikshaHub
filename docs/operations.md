# Operations

## Deployment

Docker Compose starts PostgreSQL 16, RabbitMQ 3.13, Redis 7, SeaweedFS S3, database migrations, six domain services, gateway, job workers, simulators and the seed. Only gateway port 8080 is mapped to the host. All demo data uses named volumes. In a production deployment, separate credentials and database roles, secure the broker and S3, limit simulator controls and add TLS at the ingress.

When debugging, use the correlation ID from an HTTP response, the gateway health endpoint, service logs and outbox/processed event rows. RabbitMQ confirms are required before the relay marks an event published. Inspect queue depth and dead letters before replay. Track PDF job status, scan quarantine and review backlog, per-key score counts, publication readiness, unsuccessful payment reconciliation and notification receipt latency. Alert on increasing DLQ depth, stale card claims, unfinished scoring near publication and unconfirmed fees.

## Capacity and constraints

- Admit card demand is 900,000 downloads in 48 hours, averaging 5.21/s, with a much larger launch burst. Pre-generate PDFs asynchronously, cache verified status and issue short-lived private object URLs for authorized downloads in production. Present implementation proxies PDFs through the examination service.
- Result demand is 2,000,000 lookups/hour, around 556/s on average. Scale stateless gateway/result instances and partition/warm the result read model before announcement. Publication should remain a single atomic activation. Cache misses and database connections are likely first constraints.
- Result notification target is 900,000 in 1,800 s, requiring 500/s. SMS handles 100/s or 180,000 in 30 minutes. Even for perfect SMS delivery it takes 2.5 hours; use concurrent WhatsApp traffic within vendor capacity.
- Keep bounded queues and retry with a backoff sequence of 1, 5, 30, 120 and 300 seconds before DLQ. Independent high-priority card queues avoid waiting behind bulk work. Scale workers using Compose replicas, and restart components individually. PostgreSQL remains the source of truth for money and marks.
- Estimate storage from actual card/image sizes. At 100 KB/card and 500 KB/sheet, 900,000 of each would be about 540 GB before duplicate uploads, replicas and historical versions. These example sizes are planning assumptions.

## Measured result lookup test

On the local development stack, using one authenticated candidate and five seconds per stage, with result publication pending, the Node load runner measured:

| Concurrent clients | Requests/s | p50 (ms) | p95 (ms) | p99 (ms) | Errors |
| -----------------: | ---------: | -------: | -------: | -------: | -----: |
|                  5 |      1,517 |        3 |        5 |        6 |      0 |
|                 20 |      3,693 |        5 |        8 |       13 |      0 |
|                 50 |      4,865 |        9 |       17 |       21 |      0 |

This is the unpublished lookup path (zero published responses), one machine and one candidate token. A full published fixture with distinct candidate IDs, cold cache, realistic latency and service interruption is needed before making capacity claims. See `pnpm load` for reproducible concurrency steps and configure `LOAD_DURATION_MS` for longer tests.

## Published result measurements

After publishing a 31-candidate revision on the separate container stack, the same test produced:

| Concurrent clients | Requests/s | p50 (ms) | p95 (ms) | p99 (ms) | Errors |
| -----------------: | ---------: | -------: | -------: | -------: | -----: |
|                  5 |      3,820 |        1 |        2 |        5 |      0 |
|                 20 |      6,675 |        3 |        5 |        8 |      0 |
|                 50 |      7,212 |        6 |       12 |       18 |      0 |

Every response in this run indicated the revision was published. The test reuses one candidate and exercises a warm cache. The authoritative revision-pointer validation was then added and the warm published test re-run, producing the following final baseline.

| Concurrent clients | Requests/s | p50 (ms) | p95 (ms) | p99 (ms) | Errors |
| -----------------: | ---------: | -------: | -------: | -------: | -----: |
|                  5 |      2,845 |        1 |        3 |        6 |      0 |
|                 20 |      5,225 |        3 |        6 |       10 |      0 |
|                 50 |      5,581 |        8 |       14 |       22 |      0 |

All 68,347 sampled lookups in these three final stages were published responses. For the independent allocation planner benchmark, `pnpm test:scale` allocated nine lakh candidates against 450 centres with zero unallocated in two deterministic runs (967 and 712 ms), including hash and capacity assertions. This is a CPU benchmark; database and file generation throughput are not included.

## Cost model

For a cloud demonstration, budget for one small VM or container host, persistent disk, monitoring and public HTTPS. For the full-scale board, budget separately for highly available PostgreSQL and backups, broker replication, Redis, object storage and egress, independently scaled worker CPU, and variable notification costs. Approximate 500 GB × storage price plus egress and compute, multiplied by retention/redundancy requirements. For example, assuming $0.025/GB-month storage, $0.10/GB egress and $0.06/VM-hour, one copy of 540 GB costs about $13.50/month, 540 GB of downloads costs about $54, and four continuously provisioned VMs cost about $172.80/month. Database HA, backups, broker/Redis, support and notification fees are additional. These are illustrative assumptions for budgeting, not vendor quotations.
