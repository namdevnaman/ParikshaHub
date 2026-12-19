# ParikshaHub

Distributed examination platform for the fictional Saptagiri State Recruitment Board. The React/Vite portal and Express/TypeScript services cover applications, fees, centre allocation, admit cards, scanned answer sheets, marking, results and notifications.

## Run locally

With Docker Engine and Compose installed, from this directory:

```sh
docker compose up --build -d
```

Open [http://localhost:8080](http://localhost:8080). The migration and seed containers exit successfully after applying the schema and creating demo data. Check `docker compose ps -a`, `docker compose logs -f seed` and [gateway health](http://localhost:8080/health). The initial seed makes 120 confirmed applicants, 450 centres, 30 districts, three shifts and 40 departments. The candidate demo starts with a draft application.

To use a different local port, set `WEB_PORT=8081 PUBLIC_ORIGIN=http://localhost:8081` before the Compose command. For the quickest demo use the seeded confirmed candidate account `cand001@pariksha.local`.

## Demo accounts

The sign-in screen lists every demo user — click a name and you are signed straight in (no password to type; demo mode only, `POST /api/app/auth/demo-login`). A classic email/password form is one click away for registered accounts, and new candidates can still register. Password for every seeded account is **Pariksha@2026**.

| Account (all @pariksha.local) | Role                      |
| ----------------------------- | ------------------------- |
| candidate                     | Candidate, draft          |
| cand001 through cand120       | Confirmed candidates      |
| admin                         | Examination administrator |
| finance                       | Finance officer           |
| scan                          | Scanning operator         |
| reviewer                      | Answer sheet reviewer     |
| expert                        | Subject expert            |
| result                        | Result administrator      |
| dept                          | Home Department           |
| dept-finance                  | Finance Department        |
| helpdesk                      | Helpdesk                  |

## Verification

```sh
docker compose run --rm tools pnpm test
docker compose run --rm tools pnpm test:scale
docker compose run --rm tools pnpm scenario 1
docker compose run --rm tools pnpm scenarios
docker compose run --rm tools pnpm test:integration
docker compose run --rm tools pnpm load
docker compose up -d --scale workers=2
docker compose --profile scale up -d --scale card-workers=2 --scale scoring-workers=2
docker compose kill workers
docker compose up -d workers
```

All 18 scenario IDs passed in a single run against a fresh 12-candidate Compose seed plus one applicant created by the payment scenario, and again against the default 120-candidate Compose seed (`docker compose run --rm tools pnpm scenarios`, re-verified 2026-12-19). The suite is also rerunnable against the same database. All 18 integration tests also passed on a second clean deployment. A separate pure benchmark allocated nine lakh candidates deterministically. See the coverage table for limitations. Use `SCENARIO_SEED` in the tools container to create a separate payment applicant and scan batch, for example `docker compose run --rm -e SCENARIO_SEED=review-01 tools pnpm scenarios`. Test against an isolated demo database. A clean volume is needed to reproduce fault injection from scratch. Use a new Compose project name and unused host port when repeating the full suite, for example `WEB_PORT=8084 SEED_CANDIDATES=12 docker compose -p ph-check-02 up -d` followed by `WEB_PORT=8084 docker compose -p ph-check-02 run --rm tools pnpm scenarios`. Compose scenario tools enable real worker process crashes in scenarios 4 and 11. The worker container restarts automatically. Local development uses injected transient failure for cards unless SCENARIO_REAL_CRASH is enabled and a supervising process can restart the worker. The load script runs three five-second concurrency steps and reports actual response counts, percentiles and whether responses came from a published revision. The optional k6 script is in `load-tests/result-lookups.js`.

To develop outside containers with Node 24/pnpm, start PostgreSQL, RabbitMQ, Redis and S3-compatible storage, copy `.env.example` to `.env` and configure addresses, then run `pnpm install && pnpm build && pnpm dev`. In another terminal run `pnpm db:seed`.

## Documents

- [Solution and scenario coverage](docs/solution.md)
- [OpenAPI endpoint reference](docs/openapi.yaml)
- [Event and queue catalogue](docs/events.md)
- [Operations and load measurements](docs/operations.md)

The project remains local. The narrated video is available at [docs/parikshahub-demo.mp4](docs/parikshahub-demo.mp4). Public repository and deployment links remain pending. Demo credentials and fault controls must remain limited to a disposable environment.
