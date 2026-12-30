# Local browser acceptance tests

The first Playwright test uploads two synthetic inventory files through the React reconciliation page. It checks a current Shopify quantity of `2`, a calculated supplier quantity of `7`, and a backend-approved quantity of `7`. The browser talks to the real API and PostgreSQL. Inventory approval assertions use real API responses. The reliability tests separately inject controlled HTTP and network failures at the local browser boundary.

The v0.3.0 release recorded 24 Chromium tests. Eight later cases cover API recovery, including history on the
dashboard. The History route remains a placeholder. The [roadmap](ROADMAP.md) records the earlier CI runs.

## Frontend authentication integration

The original local 4D.2 run passed 631 cases. The R1 rerun passed 309 backend tests, 280 client tests,
five HTTPS smoke checks and 79 Chromium browser cases. The 673 total includes 23 new client cases and
19 new browser cases. Focused runs overlap these totals.
The strict cleanup gate failed on a stopped test container present before the run. The runner removed its own containers.

Run the [full checks](#v040-checkpoint-4c4-authenticated-regression) below from the repository root.
For a focused run, append `auth-client.spec.ts auth-state.spec.ts result-state.spec.ts` to the client command.
The client suite runs without a server. The smoke and browser commands each start their own HTTPS environment.

4D.2 adds sign-in and recovery, keyboard and layout checks, uncertain mapping outcomes and passive verification
for approved and diagnostic downloads. The runner uses synthetic inventory. The design test uses a simulated
account for screenshots in the local runner's disposable folder. It never photographs the real login request.
The runner deletes that folder on exit. Use a disposable browser profile for manual review.

To check the workflow, open a protected link, sign in, reconcile a synthetic pair and navigate away and back.
Both files should still be available. Each download should read session status without changing the idle deadline.
Sign out and use Back. The earlier results should be gone. For lost write acknowledgements, refresh SKU Mappings
and confirm the affected row before reconciling again. An ambiguous response clears the prior files. A single
fresh, valid list must contain every unresolved pair. Verification also requires the same ID and a verified flag.
A missing row can still appear if the original request commits later. Repeated misses cannot unlock exports.
The API supplies no write receipt to distinguish a delayed commit from a failed write. This guard lives in the
current workspace. It cannot coordinate other tabs or outlive the workspace.

Chromium coverage includes focus, cooldown handling, keyboard disclosure, reduced motion and local font fallback.
Manual assistive technology, browser zoom and password manager checks still need separate review.

## v0.4.0 Checkpoint 4D.1 frontend authentication foundation

4D.1 introduced the in-memory transport and controller. Its original tests exercised them outside the application shell.

Run the focused tests with the pinned Node version from the repository root:

```bash
(cd frontend && DEALERSYNC_E2E_RUN_ID=client-foundation \
  DEALERSYNC_E2E_BASE_URL=http://127.0.0.1:1 npx --no-install playwright test auth-client.spec.ts auth-state.spec.ts)
```

These tests use synthetic responses and deferred promises in a Node worker. They cover auth response validation,
empty logout responses, bounded Retry-After metadata, same-origin requests, multipart preservation, shared
token acquisition, cancellation, generation changes, and uncertain login and logout outcomes.

The initial 4D.1 run passed 218 client tests (168 existing and 50 new), 309 backend tests, 32 inventory browser
tests, and five trusted HTTPS/authentication tests. The backend and frontend builds, runtime verification,
both EF model checks, lint, and E2E TypeScript also passed. All 564 tests passed without skips. Use the
full regression commands below to repeat these checks. That run preceded React integration.

### 4D.1 independent review corrections

The revised suite passed 252 client tests, including 84 focused authentication cases. The 34 additional
cases bring the local total from 564 to 598 with 309 backend, 32 inventory browser, and five HTTPS and
authentication checks. All passed with zero skips. The same build, runtime, model and static checks passed.

The controller shares one passive session read across concurrent database failures and ambiguous 401 responses.
A matching username and absolute deadline preserve the workspace generation. A new idle deadline alone is
expected after activity. A changed account or absolute expiry requires a fresh decision. Matching fields cannot
prove continuity because two sessions could share those values. The server validates the actual cookie.
Logout and explicit invalidation take precedence over pending reads. The tests hold responses open and release
them after a newer decision to check that stale results cannot restore access.

A rejected login CSRF token triggers a session check before staff can submit again. Tests count writes to ensure
the controller never resends credentials or repeats a failed operation. Deadline comparisons cover offsets
and differences as small as one 100-nanosecond tick.

## v0.4.0 Checkpoint 4C.4 authenticated regression

Run from the repository root with the pinned Node version, restored tools and dependencies, Docker, OpenSSL,
and Playwright Chromium. The loopback fallback selects an unreachable database until a test fixture supplies its
own connection. Both model checks inspect migration metadata and do not apply migrations.

```bash
export DOTNET_ROOT="$HOME/.dotnet/dealersync-10.0.405"
export PATH="$DOTNET_ROOT:$PATH"
export DOTNET_GENERATE_ASPNET_CERTIFICATE=false
export DOTNET_ENVIRONMENT=Testing ASPNETCORE_ENVIRONMENT=Testing
export ConnectionStrings__DefaultConnection='Host=127.0.0.1;Port=1;Database=dealersync_tests_unused;Username=test;Password=test'
dotnet build --no-restore
bash scripts/verify-runtime.sh
for context in DealerSyncDbContext DealerSyncIdentityDbContext; do
  dotnet ef migrations has-pending-model-changes --no-build --context "$context" \
    --project backend/DealerSync.Infrastructure --startup-project backend/DealerSync.Api
done
dotnet test --no-build --no-restore
npm --prefix frontend run build
npm --prefix frontend run lint
npm --prefix frontend run test:e2e:types
(cd frontend && DEALERSYNC_E2E_RUN_ID=client-foundation \
  DEALERSYNC_E2E_BASE_URL=http://127.0.0.1:1 npx --no-install playwright test)
npm --prefix frontend run test:e2e:https
npm --prefix frontend run test:e2e
git diff --check
```

Backend API fixtures verify the database name, apply domain and Identity migrations, and create synthetic accounts
through Identity's user manager. Each authenticated client has its own cookie jar. It gets an anonymous antiforgery
token, signs in through the API, then gets a token bound to its session. Anonymous and negative CSRF cases use
clients that do not add a valid token. Fault-injection tests can take the domain database offline while Identity
continues to use the disposable database.

The browser runner seeds one synthetic account in the verified test database per run. Each test signs in to
its own fresh Chromium profile and logs out before closing it. API setup shares the browser cookie jar.
React supplies the CSRF header for browser writes. Only explicit fixture API requests use a setup token.
Authentication UI cases start with a fresh profile and exercise the real form or controlled failures.
These fixtures use finite
100-attempt budgets because a suite shares a loopback peer. A separate backend test exercises the production
defaults of 10 attempts per peer and 60 overall in a one-minute window.

Authenticated CI runs disable traces, screenshots, video, and HTML reports. The reporter prints test
names, outcomes, and source locations. Playwright can still write a plain-text failure context during a run,
so its output directory is temporary and individual test output is discarded. Use the retained metadata
with the API's status codes and correlation IDs to investigate a failure. CI retains only the reviewed browser result summaries. Browser profiles, certificates, per-run
Data Protection keys, and the owned PostgreSQL container are removed during teardown.

This checkpoint restores the backend and browser regression gates. See the roadmap for recorded local results.
On Ubuntu 24.04, [the first published 4C.4 run](https://github.com/AtiqueAqtab/DealerSync/actions/runs/48931658572)
passed all five HTTPS and authentication smoke tests. It stopped after one backend startup test failed, before
the frontend client and inventory browser steps. See the 4D.2 section for the current browser behavior.
Final Milestone 4 security validation follows in 4E.

The invalid session policy tests launch the real API entry point in a temporary directory. Each case checks
the exit status, the validation exception and policy message, and that the API never listens. The tests use an
unreachable loopback connection and need no database container. From the root, after building, run:

```bash
dotnet test --no-build --no-restore --filter FullyQualifiedName~InvalidSessionPolicyFailsStartup
```

Integration fixtures dispose their owned PostgreSQL containers on setup failures as well as normal teardown.
The CI gate fails immediately for leftover database containers or other unexpected Testcontainers containers.
It gives the Ryuk helper up to 25 seconds to finish its asynchronous shutdown, then fails with container
details if the helper is still present.

## v0.4.0 Checkpoint 4C.3 login, logout, and abuse prevention

| Route | Contract |
| --- | --- |
| `GET /api/auth/antiforgery` | Returns `requestToken` for the current identity and sets the paired cookie. |
| `POST /api/auth/login` | Accepts only UTF-8 JSON with `username` and `password`, each nonempty and up to 256 UTF-16 code units. Requires the paired CSRF header. The 8 KiB cap applies with or without Content-Length. Returns 200 with `username`, `idleExpiresAt`, and `absoluteExpiresAt`. It sets a nonpersistent session cookie after commit and clears the antiforgery cookie. |
| `GET /api/auth/session` | Returns the same three fields for a valid session. The check does not renew or refresh the session. |
| `POST /api/auth/logout` | Requires a session-bound CSRF token. Revokes the current session, clears both cookies, and returns 204. Other sessions stay valid. |

These routes use HTTPS, `no-store`, and the existing correlation-linked error envelope. Login uses 400 for
invalid input or CSRF, 401 for invalid credentials, 409 for an existing authenticated session, 413 for
oversized input, 415 for unsupported media, 429 for throttling, and 503 for database outages. The 429 response
includes the remaining window in seconds. Fetch a new antiforgery pair after login or logout.
Configure the per-instance limiter through `LoginLimits__PerSourcePerMinute` and `LoginLimits__GlobalPerMinute`.
Validation requires 1 ≤ per-source ≤ global ≤ 1000. Limits default to 10 and 60. Common-password screening
belongs to credential establishment and recovery. Its blocklist owner and maintenance procedure remain open.

From the repository root, use the patched SDK and synthetic test configuration in the 4C.2 section below.
Add `FullyQualifiedName~LoginEndpointTests` to that focused test filter. The same frontend commands also apply.
Run the trusted Chromium and authentication smoke together with:

```bash
npm --prefix frontend run test:e2e:https
```

The smoke run creates one synthetic user only after verifying the disposable database and applying both
migration chains. It uses the standard Identity V3 fixture format with a random password. The runner supplies
seed SQL through stdin and passes the credentials only to the smoke process. Chromium uses an isolated
profile. The smoke captures no traces, video, screenshots, or storage-state files, and its assertions
report status codes and booleans. The profile and credentials are discarded with the run. Production
accounts continue to use ASP.NET Core Identity for password hashing and verification.

The backend tests cover bootstrap login, passive status, generic credential errors, input and CSRF
rejection, five concurrent failures, exact lockout expiry, stale verification during lockout, disablement
and stamp changes, rehash, write failure, throttling, and logout. The admission review tests verify that
missing and invalid CSRF tokens leave a one-attempt budget available. A concurrent test checks both limits,
credential-body and hashing short-circuits, session counts, and Retry-After at the window boundary. The browser smoke checks real sign-in,
cookie attributes, pre-login token rejection, logout, and rejected replay of the revoked cookie.

Local validation used SDK `10.0.405` and both shared runtimes at `10.0.16`. Backend build,
runtime verification, both EF model checks, frontend build, ESLint, and application and E2E TypeScript passed.
The focused backend run passed all 102 cases. The full backend run passed 220 of 306. Its 86 failures match
the legacy HTTP failures from 4C.2 by test name. The 168 frontend API client tests and five Chromium smoke
tests passed on macOS ARM64. Before the admission review fix, all 32 inventory browser cases ran and failed at the authentication boundary or
in workflows that depend on signed-in responses. Whitespace and owned-resource cleanup passed. These are
local results. 4C.4 will adapt the old fixtures to real login and paired antiforgery tokens.

## v0.4.0 Checkpoint 4C.2 persistent revocable sessions

Use the persistent patched SDK and pinned Node from the README. From the repository root, run:

```bash
export DOTNET_ROOT="$HOME/.dotnet/dealersync-10.0.405"
export PATH="$DOTNET_ROOT:$PATH"
export DOTNET_GENERATE_ASPNET_CERTIFICATE=false
export DOTNET_ENVIRONMENT=Testing ASPNETCORE_ENVIRONMENT=Testing
export ConnectionStrings__DefaultConnection='Host=127.0.0.1;Port=1;Database=dealersync_tests_unused;Username=test;Password=test'
dotnet build
bash scripts/verify-runtime.sh
dotnet ef migrations script AdministratorBootstrap StaffSessions --no-build \
  --context DealerSyncIdentityDbContext --project backend/DealerSync.Infrastructure \
  --startup-project backend/DealerSync.Api
for context in DealerSyncDbContext DealerSyncIdentityDbContext; do
  dotnet ef migrations has-pending-model-changes --no-build --context "$context" \
    --project backend/DealerSync.Infrastructure --startup-project backend/DealerSync.Api
done
dotnet test --no-build --filter 'FullyQualifiedName~StaffSessionTests|FullyQualifiedName~ApiSecurityTests|FullyQualifiedName~IdentityMigrationTests|FullyQualifiedName~AdministratorBootstrap|FullyQualifiedName~MigrationUpgradeTests'
dotnet test --no-build --verbosity quiet
npm --prefix frontend run build
npm --prefix frontend run lint
npm --prefix frontend run test:e2e:types
npm --prefix frontend run test:e2e:https
npm --prefix frontend run test:e2e
git diff --check
```

The forward migration adds `identity."StaffSessions"` and `identity."AspNetUsers"."DisabledAt"`. It leaves
existing accounts enabled and creates no sessions. Empty and populated upgrade tests compare both migration
histories and check the existing user ID, password hash, stamp, role assignment, bootstrap marker, and domain
records. The down migration removes session records and account disablement state. Review backups and recovery
before applying it. Keep staff access closed during a rollback to a build without the session boundary. A
restored database may contain earlier revocation state. The recovery process must force fresh sign-in before
a restored system is opened to staff.

Session policies require an idle timeout of at least one second, an absolute lifetime at least as long as
the idle timeout, and a maximum absolute lifetime of 365 days. Both use `StaffSessions` configuration.
The 30-minute idle timeout is evaluated for existing sessions using the current process configuration. The
12-hour absolute default becomes a fixed UTC deadline when a session is created. Cookie timestamps are bounded
by that deadline. See [architecture](ARCHITECTURE_v0.4.0.md#identity-sessions-and-csrf) for activity and revocation behavior.

Tests create synthetic sessions directly through the internal lifecycle service and protect tickets with the real
cookie format. The app uses its real session validator and disposable PostgreSQL. A controlled clock covers idle
and absolute expiry. Database barriers cover out-of-order activity, revocation, and expiry or failure before
reconciliation results are sent. Payload-suppression tests confirm a saved history summary remains available.
Antiforgery cases cover same-user cross-session replay, anonymous and different-user tokens, request-body reads,
and the absence of idle renewal on invalid uploads.

The disablement regression first reproduced the lost update with a user loaded before disablement. The standard
Identity update cleared the timestamp and allowed fresh issuance, although existing sessions remained revoked.
The regression now checks tracked failed-attempt updates through `UserManager` and detached updates through
the standard EF user store. It also covers ordinary updates to already-disabled accounts, both orderings of
concurrent issuance and disablement, a changed security stamp, and repeated disablement.

Local validation passed with SDK `10.0.405` and both shared runtimes at `10.0.16`. The backend build,
runtime verifier, both EF model checks, and all 72 focused tests passed. The complete backend run had
190 passes and 86 failures. Those 86 cases match the 4C.1a legacy HTTP failures by test name. The frontend
build, ESLint, application and E2E TypeScript checks, 162 API client tests, and four trusted HTTPS smoke
tests passed. Before the disablement review fix, the 32 inventory browser cases ran and failed at the authentication boundary or in a workflow
that requires authenticated responses. No certificates or resources from this run remained in the runner's
locations. No new GitHub CI or Ubuntu TLS result is claimed.

## v0.4.0 Checkpoint 4C.1a trusted HTTPS test infrastructure

From the repository root, use the patched SDK described in the [README](../README.md#net-runtime-for-the-v040-development-branch),
the pinned Node release, Docker, OpenSSL, and the repository's Playwright Chromium. Use `npm --prefix frontend ci`
and, from `frontend/`, `npx --no-install playwright install chromium` if the frontend dependencies or browser are missing.
On Ubuntu CI, the existing Playwright setup also installs the Linux browser libraries.

```bash
npm --prefix frontend run test:e2e:https
npm --prefix frontend run test:e2e
```

The first command runs four HTTPS checks and one authentication smoke test. The second runs the inventory browser suite.
CI runs the smoke command before the backend regression gate so transitional backend failures do not prevent
HTTPS verification.

The runner generates a one-day CA and separate Kestrel and Vite certificates with `127.0.0.1` in their SANs.
Both services bind to loopback. Chromium receives the CA in the preferences of a fresh persistent profile that
is deleted after each test. Vite supplies the CA explicitly to its upstream HTTPS agent. Playwright's Node
process receives the public CA for direct API requests used by the existing tests. TLS verification stays enabled.
The Chromium profile preference is an implementation detail of the pinned browser. Repeat the smoke tests
when upgrading Playwright or Chromium. This mechanism passed on macOS ARM64 and in the linked Ubuntu 24.04 smoke run. If a Chromium build stops honoring profile trust, an
isolated Linux NSS database is an alternative to evaluate. Keep developer keychains and system trust untouched.

After verifying the owned PostgreSQL container and database name, the runner applies the existing migrations
with explicit `DealerSyncDbContext` and `DealerSyncIdentityDbContext` selections. A separate SQL query checks
required domain and Identity tables. Direct API and proxied `/api/health` requests then confirm HTTPS readiness.
The runner creates no employee accounts.

The run directory sits outside the repository and CI artifact paths. It holds the CA, private keys, browser
profiles, and the API's temporary home for Data Protection. The smoke command confirms an antiforgery request
creates a key in that home. Browser traces, screenshots, and video are disabled for the smoke cases. The runner
closes its process groups, removes its labelled tmpfs PostgreSQL container, and deletes its run directory.
Normal exit, an assertion failure, and SIGINT were checked locally. Abrupt termination such as SIGKILL can
prevent in-process cleanup.

All four smoke cases passed locally. Chromium accepted the trusted chain, rejected it without the CA, and rejected
a trusted issuer with a mismatched leaf SAN. Vite forwarded requests with the right CA and returned 502 when a
second proxy used an unrelated CA. Chromium observed secure, HttpOnly, SameSite=Lax antiforgery cookies and
the real API returned a correlated 401 for anonymous business access.

The backend build and runtime verifier passed on SDK `10.0.405` with both shared runtimes at `10.0.16`.
Both EF model checks and all 27 security tests passed. The full backend run had 160 passes and 86 failures
from legacy HTTP fixtures. The frontend production build, ESLint, and application and E2E TypeScript checks
passed. All 162 API client tests passed. All 32 existing browser cases ran over HTTPS and failed at the expected
authentication boundary or in a workflow that depends on authorized responses. They retain their original assertions.
No new GitHub Actions result is claimed.

In 4C.4, adapt the backend and Playwright fixtures to sign in through the real API using disposable accounts,
send paired CSRF headers on unsafe requests, and keep separate anonymous tests. Re-run the existing inventory
and CSV assertions on that authenticated stack.

## v0.4.0 Checkpoint 4C.1 authentication and CSRF foundation

The API now requires HTTPS and authentication for business requests. The health endpoint responds without
running cookie authentication, including when a session cookie is present. Over HTTPS, the antiforgery endpoint
issues a cookie and request token without requiring sign-in. The application rejects all session tickets at this
checkpoint. Positive authentication and antiforgery tests use ASP.NET Core TestServer, a test-only ticket
validator and an ephemeral Data Protection provider.

The new tests check route protection, the anonymous endpoint list, HTTPS enforcement, cookie attributes,
structured errors, and log redaction. Invalid tokens block JSON, multipart, and empty-body PATCH requests before
binding or writes. A valid form token without the header is rejected. Valid paired tokens reach the existing
handlers in the test host. For the database failure case, the connection targets an unreachable loopback port.

From the repository root, select the patched SDK and use synthetic configuration:

```bash
export DOTNET_ROOT="$HOME/.dotnet/dealersync-10.0.405"
export PATH="$DOTNET_ROOT:$PATH"
export DOTNET_GENERATE_ASPNET_CERTIFICATE=false
export DOTNET_ENVIRONMENT=Testing ASPNETCORE_ENVIRONMENT=Testing
export ConnectionStrings__DefaultConnection='Host=127.0.0.1;Port=1;Database=dealersync_tests_unused;Username=test;Password=test'
dotnet build
bash scripts/verify-runtime.sh
dotnet test --no-build --filter FullyQualifiedName~ApiSecurityTests
```

Local results with SDK `10.0.405` and both shared runtimes at `10.0.16`:

- The backend build and both EF pending-model checks passed. All 27 focused security tests passed.
- The full backend run passed 160 of 246 tests. The 86 failures came from legacy HTTP API fixtures reaching
  `https_required` before the handlers they were testing.
- Frontend build, ESLint, and application and E2E TypeScript checks passed. All 162 client-only tests passed.
- The isolated browser runner timed out polling reconciliation history over HTTP before Playwright started.
  All 32 browser cases remain blocked by runner startup and the incomplete session lifecycle.
- The runner removed its PostgreSQL container. Cleanup checks found no resources from the current runs.
  An older stopped container was left in place.

A disposable macOS ARM64 TLS probe used a one-day CA and a server certificate with loopback SANs.
Node verified the connection when configured with that CA and rejected the chain with default trust.
Chromium also rejected the untrusted chain with verification enabled. Trusting the chain inside an isolated
Chromium test environment remains open on macOS and Ubuntu. No system trust settings were changed.

Checkpoint 4C.1a addresses HTTPS and readiness as described above. The 4C.1 results are historical.

## v0.4.0 Checkpoint 4B.3 runtime security baseline

CI installs the SDK from `global.json`. After building the API, it runs `bash scripts/verify-runtime.sh`
before the backend tests. The script builds a small probe and runs it with the API's Debug runtime configuration
and dependency manifest. It checks both framework versions from the .NET host's resolved dependency paths.
The probe starts without HTTP or database access. It checks stable versions numerically and requires .NET 10.0
patch 16 or later. An installed patch alone does not satisfy this check if the host selects an older version.

For local verification, use the [SDK setup in the README](../README.md#net-runtime-for-the-v040-development-branch).
From the repository root, run the commands below with Docker and the pinned Node version available.
The unreachable connection is a fallback. Testcontainers and the E2E runner supply disposable connections.

```bash
export DOTNET_ENVIRONMENT=Testing ASPNETCORE_ENVIRONMENT=Testing
export ConnectionStrings__DefaultConnection='Host=127.0.0.1;Port=1;Database=dealersync_tests_unused;Username=test;Password=test'
dotnet tool restore
dotnet build
bash scripts/verify-runtime.sh
for context in DealerSyncDbContext DealerSyncIdentityDbContext; do
  dotnet ef migrations has-pending-model-changes --no-build --context "$context" \
    --project backend/DealerSync.Infrastructure --startup-project backend/DealerSync.Api
done
dotnet test --no-build --verbosity quiet
npm --prefix frontend run build
npm --prefix frontend run lint
npm --prefix frontend run test:e2e:types
npm --prefix frontend run test:e2e
git diff --check
```

The local regression used a checksum-verified temporary Apple Silicon SDK `10.0.405`. Both shared frameworks
resolved to `10.0.16`. With `10.0.12` and `10.0.16` installed side by side in a temporary host layout, the verifier
passed the normal selection and failed when a test runtime configuration forced `10.0.12`.

The backend build passed without warnings or errors. All 219 backend tests passed, including the 15 focused
bootstrap and migration cases. Neither context had pending model changes. The frontend build, application and
E2E TypeScript, and ESLint passed with Node `24.22.1` and npm `11.19.1`. Playwright passed 154 API client tests
and 32 browser acceptance tests. Whitespace and owned-resource cleanup passed. These checks ran locally.

## v0.4.0 Milestone 4 Checkpoint 4B.2

Use the [bootstrap command](../README.md#create-the-first-administrator-on-the-v040-development-branch)
only against an explicitly configured disposable database with both Identity migrations applied.
Exit codes are `0` for creation, `1` for an operational failure, `2` for invalid input or missing terminal,
and `3` for initialization already completed. The command has no log providers and reports fixed messages.
Normal API startup does not run provisioning.

Identity enforces a minimum password length of 15 without character-class rules. The command caps password
input at 256 UTF-16 code units to bound terminal buffering and work before hashing. Use a generated password
or a long passphrase and a password manager. Common-password screening is required in a later checkpoint.
Failed-login lockout enforcement and sign-in throttling belong to 4C. Checkpoint 4B.2 does not authenticate requests.

`AdministratorBootstrapTests` uses disposable PostgreSQL to check concurrent initialization, repeat attempts after
account deletion, no seeding at normal API startup, password verification, role membership, and atomic rollback
on user, role, and membership write failures. An Identity database at the previous migration is rejected without
applying anything. Command tests check redirection, extra arguments, safe database failures, and suppression of
exception details. A separate pseudo-terminal check ran the actual executable with synthetic credentials. It
verified masked input at both prompts, exit on an unreachable loopback database, and absence of credential text
or listener output. The successful account write was verified by the PostgreSQL integration suite.

From the repository root, restore the repository tool and build with the test configuration below. The test suite
supplies disposable connections. Generating SQL does not apply migrations.

```bash
dotnet tool restore
export DOTNET_ENVIRONMENT=Testing ASPNETCORE_ENVIRONMENT=Testing
export ConnectionStrings__DefaultConnection='Host=127.0.0.1;Port=1;Database=dealersync_tests_unused;Username=test;Password=test'
dotnet build
dotnet ef migrations script InitialIdentity AdministratorBootstrap --no-build \
  --context DealerSyncIdentityDbContext --project backend/DealerSync.Infrastructure \
  --startup-project backend/DealerSync.Api
dotnet test --no-build --filter 'FullyQualifiedName~AdministratorBootstrap|FullyQualifiedName~IdentityMigrationTests|FullyQualifiedName~MigrationUpgradeTests'
dotnet test --no-build --verbosity quiet
npm --prefix frontend run build
npm --prefix frontend run lint
npm --prefix frontend run test:e2e:types
npm --prefix frontend run test:e2e
git diff --check
```

The forward SQL creates the marker table with a primary key and a check limiting it to ID 1. It writes one row
to the Identity migration history. The marker itself is inserted only after explicit bootstrap begins and is
committed alongside the account and membership. Keep the table and its data when rolling the application forward
or restoring a backup. The down migration drops the marker, so downgrading the schema can remove evidence of a
completed bootstrap.

Local verification passed with 219 backend tests, including 15 focused bootstrap and migration tests. Both EF contexts
had no pending model changes. Frontend build, application and E2E TypeScript, and ESLint passed on Node `24.22.1`
and npm `11.19.1`. Playwright passed 154 API client tests and 32 browser acceptance tests. Whitespace and
owned-resource cleanup passed. These are local results.

The verification host had SDK `10.0.401` and both `Microsoft.NETCore.App` and `Microsoft.AspNetCore.App` at
`10.0.12`. Identity, EF Core, EF Design, and EF CLI use `10.0.16`, and the Npgsql EF provider uses `10.0.0`.
See [4B.3](#v040-checkpoint-4b3-runtime-security-baseline) for the subsequent patched-runtime verification.

## v0.4.0 Milestone 4 Checkpoint 4B.1

`IdentityMigrationTests` applies the generated migration to two disposable PostgreSQL 17 databases, one empty
and one populated using the full domain migration chain. The populated case compares mapping IDs, timestamps,
verification flags, and reconciliation summaries across the migration. It checks case-insensitive Lightspeed
uniqueness and confirms that two suppliers can still share a Shopify SKU. Both cases check separate migration
histories, repeat the Identity migration, and verify that it seeds no accounts or roles.

The tests use the same Identity registration as the API. They create a synthetic user without email and verify
the password and role membership in a fresh service scope. They also verify that the user manager rejects a
case-variant username and that the database rejects the same normalized username if manager validation is bypassed.
The existing populated v0.2 domain upgrade test remains part of the suite.

`Microsoft.AspNetCore.Identity.EntityFrameworkCore`, EF Core, EF Design, and the branch's EF CLI use `10.0.16`.
The PostgreSQL provider stays on Npgsql EF Core `10.0.0`. Identity `10.0.16` is the patched version for
[Microsoft's Identity advisory](https://github.com/dotnet/aspnetcore/security/advisories/GHSA-47j5-f64q-w7xc)
and requires EF Core Relational `10.0.16` or later. The checkpoint does not enable passkeys or any other sign-in flow.

From the repository root, generate SQL for review with a synthetic, unreachable connection. This does not execute
the migration.

```bash
dotnet tool restore
export DOTNET_ENVIRONMENT=Testing ASPNETCORE_ENVIRONMENT=Testing
export ConnectionStrings__DefaultConnection='Host=127.0.0.1;Port=1;Database=dealersync_tests_unused;Username=test;Password=test'
dotnet build
dotnet ef migrations script --no-build --context DealerSyncIdentityDbContext \
  --project backend/DealerSync.Infrastructure --startup-project backend/DealerSync.Api
dotnet test --no-build --filter 'FullyQualifiedName~IdentityMigrationTests|FullyQualifiedName~MigrationUpgradeTests'
```

The SQL creates the `identity` schema, seven standard `AspNet*` tables, their constraints and indexes, and the
independent history table. The only inserted row records the migration. See the [development migration commands](../README.md#apply-migrations-and-start-the-api).
The browser runner selects the domain context explicitly. Its workflows do not use the Identity tables.

Before any future deployment to a populated database, verify a backup by restoring it to a separate database,
then review and apply the two migration targets explicitly. Keep both schemas and both histories in backups.
Prefer leaving the additive Identity schema in place if a compatible application rollback is approved. The Identity
down migration drops its tables and would destroy any account data they hold. Do not run it to troubleshoot a
startup error. Check runtime patches separately before enabling authentication or staff access.

Local 4B.1 validation passed: 207 backend tests, including both Identity migration cases and the existing
populated v0.2 upgrade test. Neither context reported pending model changes. Frontend production build, application
and E2E TypeScript, and ESLint passed with Node `24.22.1` and npm `11.19.1`. Playwright passed 154 API client tests
and 32 browser acceptance tests. Whitespace and cleanup checks passed for this run's containers and processes.
These are local results.

4B.1 leaves the application loopback-only for isolated development. Login, sessions, provisioning, recovery, CSRF,
MFA, and business authorization remain later work.

## v0.4.0 Milestone 3 Checkpoint 3D

Milestone 3 is committed through Checkpoint 3D at `95a9674`. The API contract and backend code were unchanged in 3D.

`ApiError` retains its status/kind and existing constructor arguments, with optional validated `code` and `correlationId`.
Its fourth constructor argument accepts metadata; unrecognized codes or invalid IDs are omitted. `requestJson` reads
metadata separately from message selection, including for server errors. Network failures keep status 0 and no reference.
A failed JSON parse keeps `invalid-response` and can retain a valid response-header reference. Successful parsed results
do not create an error reference or add metadata to their response DTOs.

### Supported status/code combinations

| HTTP | Recognized codes |
| --- | --- |
| 400 | `request_invalid`, `csv_empty`, `csv_too_large`, `csv_file_type_invalid`, `csv_invalid`, `inventory_data_invalid`, `reconciliation_conflict`, `mapping_identifiers_required`, `mapping_identifier_too_long` |
| 404 | `route_not_found`, `mapping_not_found`, `reconciliation_run_not_found` |
| 405 | `method_not_allowed` |
| 409 | `mapping_conflict` |
| 413 | `request_too_large` |
| 415 | `unsupported_media_type` |
| 500 | `internal_error` |
| 503 | `database_unavailable` |

Codes must match the lowercase code format (letter first, then letters/digits/underscores, at most 64 characters) and
appear in this exact status/code allowlist before reaching components. The actual HTTP status is authoritative, not a
body field. Known pairs choose reviewed client text. Inventory validation can retain recognized field/row details, and
mapping conflicts retain either reviewed conflict message; arbitrary server text is never accepted because a code is known.
Unknown, malformed, or mismatched codes use the HTTP fallback and cannot downgrade into legacy message recognition.
When `code` is absent, the existing allowlisted `{error: string}` reader remains available. JSON arrays, missing/non-string/
empty/oversized `error` fields, malformed JSON, and HTML use safe fallbacks. HTTP 401/403 still have safe status messages;
there are no authentication codes, login redirects, or authorization changes in this checkpoint.

### References and React presentation

References must be exactly 32 lowercase hexadecimal characters, matching the server's current format. Either a valid
`X-Correlation-ID` header or a valid ID in a well-formed JSON error envelope can supply the reference. If both are present,
they must agree exactly. An explicitly invalid source or disagreement suppresses the reference even if the other source
is valid. A malformed object containing a body ID is not trusted. With no usable body ID, a valid header can identify an
HTML/malformed-body failure. Code recognition and reference validation are independent: an unknown code still receives
generic text, while a valid non-conflicting reference can help find its request in logs.

`getApiErrorDisplay` builds a safe message/reference view model; the original string helper remains compatible.
`ApiErrorNotice` is shared by mapping loading/refresh, creation/verification, dashboard history, and reconciliation.
Its message remains an alert. A separately labeled read-only Error reference field selects the full ID on focus so staff
can copy it using normal browser commands. There is no clipboard API, copy permission, truncation, or automatic clipboard
write. Browser tests verify the exact value, read-only state, and full selection; they do not inspect the system clipboard.
References disappear on recovery. Local validation strings and successful HTTP 200 export-blocking warnings retain their
existing behavior. Successful parsed requests do not display their header IDs. A 200 response that fails JSON parsing is
a client failure and may show its valid header reference.

Loading, form values, manual retries, navigation, abort guards, and the reconciliation provider's invalidation are unchanged.
Tests reuse the real duplicate-mapping workflow to check server header/body/UI agreement while retaining the prior approved
result. Successful mapping changes still clear results. Malformed reconciliation responses clear approved downloads;
only a fresh successful reconciliation restores them. Cancellation remains silent.

### Final local validation

`api-metadata.spec.ts` adds 87 client-level cases covering all 18 backend codes and wrong-status combinations, legacy
messages, malformed/unknown metadata, reference sources/conflicts/formats (including a trailing newline), safe row details,
header-only failures, constructor compatibility, and cancellation during server-body parsing. The existing 67 client tests
also pass. Browser recovery tests were extended rather than duplicating workflows: coded 503/reference selection and real
refresh, invalid/mismatched references on 401/403, malformed-success parsing/recovery, and a real 409 reference.

Local results on 2026-10-29 used `90382d1` plus the uncommitted Checkpoint 3D changes:

| Check | Result |
| --- | --- |
| Backend build | Passed, zero warnings/errors |
| Complete backend suite | 205 passed |
| Frontend production build / application TypeScript | Passed |
| ESLint / E2E TypeScript | Passed |
| Client-level tests | 154 passed |
| Browser acceptance tests | 32 passed |
| Complete isolated Playwright run | 186 passed |
| Whitespace, documentation checks, owned container/process cleanup | Passed |

Final local checks passed; no new CI result is claimed. Test data and
PostgreSQL remain disposable/synthetic; no dependencies, migrations, private inventory, or Shopify operations were added.

The correlation format is a validation rule, not proof of authenticity or an access credential. HTTPS/same-origin trust
and server-generated IDs remain part of the deployment design. Full runtime validation of successful DTO shapes is still
outside this helper; a syntactically valid success response is not a schema guarantee. Session expiry and global identity
invalidation remain later authentication work. Already-downloaded files cannot be revoked. Retention/access/collection/
monitoring decisions from 3C remain open, and operational logs do not replace the later durable audit trail.

## v0.4.0 Milestone 3 Checkpoint 3C

The API uses `ILogger` and the built-in JSON console formatter. `DealerSync.Operations` is the application category;
events include UTC timestamps and a scope containing only the server-generated correlation ID. The pipeline is
correlation, request logging, exception handling, HTTPS redirection, then endpoints. Completion logging runs after the
exception boundary returns, so handled failures have their final HTTP status. Timing uses monotonic `Stopwatch` elapsed
time, not wall-clock subtraction.

| Event ID / name | Meaning | Level |
| --- | --- | --- |
| 1000 `RequestCompleted` | Final application-pipeline status/outcome and duration | Information for success/cancellation; Warning for rejection; Error for failure/incomplete |
| 1100 `ReconciliationCompleted` | Reconciliation request outcome, confirmed summary persistence, successful aggregate counts | Same outcome-based level |
| 1101 `MappingCreationCompleted` | Mapping-creation request outcome and confirmed persistence | Same outcome-based level |
| 1102 `MappingVerificationCompleted` | Verification request outcome and confirmed persistence | Same outcome-based level |
| 1200 `ApprovedExportCompleted` | Export generation/decision only: `Generated`, `Blocked`, or `NotRequired` | Warning for blocked; Information otherwise |

All events have fixed `EventName`, `Operation`, and `Outcome` values plus `CorrelationId`. Request events add
`RouteTemplate`, `Method`, `StatusCode`, `ErrorCode`, and `DurationMs`. Operation events add `StatusCode`, `ErrorCode`,
`PersistenceConfirmed`, `LightspeedItemCount`, `ShopifyItemCount`, and `UpdateCount`; counts are null on unsuccessful
requests and on mapping operations. Export events add `ExportDisposition` and `UpdateCount`. Logger event IDs, levels,
and static message templates are part of the catalogue. No dynamic exception text is a logging argument.

`Succeeded` means the pipeline returned below HTTP 400 without an observed abort or incomplete failure; it does not prove
browser receipt. `Rejected` is a handled HTTP 4xx. `Failed` is HTTP 5xx or a defensive boundary failure. `Cancelled` means
the request-abort path was observed. `Incomplete` means an exception occurred after output started. Cancelled/incomplete
requests can retain an observed status of 200; the outcome prevents that value being mistaken for successful delivery.
The streaming test verifies this without inventing a 499 or replacing headers already sent.

An export decision has independent semantics: a blocked export is `Rejected` while its successful reconciliation request
remains HTTP 200/`Succeeded`, with diagnostics/counts and null CSV. `NotRequired` means zero approved updates, not a
generated file. `Generated` proves generation only, never browser receipt or Shopify import. `PersistenceConfirmed`
is set only after a save completes; it does not establish delivery or undo a committed write when later work fails.
No failed/rejected mutation request receives a `Succeeded` mutation event, and no request is replayed.

### Excluded data and framework diagnostics

Never log bodies, CSV bytes, filenames, individual products or inventory quantities, SKUs, part numbers, handles/options,
locations, credentials/connection strings, cookies, tokens, arbitrary headers, raw request URLs/query/route values,
SQL/parameters, entities, exception messages, or stack traces. Application fields are constructed from an allowlist.
Route templates and operation names are selected from fixed known routes; unmatched routes use `Unmatched`. Unsupported
HTTP method tokens use `OTHER`. The error code comes from the existing response factory; responses are unchanged.

`OperationalLogging.Configure` excludes these category families, including provider-specific/narrower configuration
rules that could otherwise re-enable them:

- ASP.NET Core hosting request diagnostics, routing, HTTP results, exception diagnostics, Kestrel, host filtering, and
  HTTP logging; hosting lifetime output is also excluded because it prints listening URLs/content roots.
- EF Core database commands/connections, update/query events, and change tracking.
- Npgsql driver logs.

These exclusions prevent raw request-path scopes, SQL/parameter output, and exception arguments entering providers.
Built-in activity scope enrichment is disabled; only the reviewed application correlation scope is introduced here.
Unrelated diagnostics such as HTTPS policy warnings and EF model/migration events remain available under their normal
levels. No HTTP body logging or sensitive-data logging is enabled. This trades low-level transport/SQL diagnostics for
safe correlated request and operation events. Do not re-enable excluded categories for dealership data without review.

### Verification and operation

`OperationalLoggingTests` adds 16 cases. The shared `LogCapture` inspects rendered messages, structured state, scopes,
and exception arguments. Tests use synthetic markers in request headers/query/body/filenames, products, and injected
exceptions; broad test logging exercises the actual EF conflict path and database failures. Another test proves excluded
provider-specific overrides stay excluded while unrelated diagnostics still reach the provider. Tests cover 400/404/405/
409/413/415/500/503, success, all export dispositions, correlation, nonnegative durations, failed mutations, cancellation,
and incomplete responses. The existing real streaming test now also checks its final log outcome. Fault injection is
isolated to tests; no production testing endpoint exists.

Local validation on 2026-10-29 used `92301c8` plus uncommitted Checkpoint 3C changes:

| Check | Result |
| --- | --- |
| Backend build | Passed, zero warnings/errors |
| Complete backend suite | 205 passed |
| Frontend build/application types, ESLint, E2E types | Passed |
| Playwright client-level tests | 67 passed |
| Playwright browser acceptance tests | 32 passed |
| Combined isolated Playwright run | 99 passed |
| Whitespace / owned container and process cleanup | Passed |

The first focused run passed 22 logging/outage cases. Test analyzer warnings and a missing logging namespace import in
the expanded streaming test were corrected before the final clean build. No new CI run is claimed. The runner removed
its own PostgreSQL container without removing volumes. A pre-existing unrelated E2E container was left untouched.
Use the existing root verification commands below, with pinned tools and Docker; databases and inventory remain synthetic.

These are operational logs, not the durable audit trail planned for Milestone 6. There is no external sink or database
log table. Owners still need to approve retention/deletion periods, local collection and disk limits, access permissions,
monitoring thresholds, and who investigates failures. Raising the application minimum level suppresses lower-level events.
Future providers, code changes, or separate tracing/EventSource collection need review; ILogger filters do not govern
external telemetry. Rejections before this pipeline may have no application completion event. Already-sent bytes cannot
be recalled, and client cancellation cannot undo a committed write. Correlation presentation remains Checkpoint 3D.

## v0.4.0 Milestone 3 Checkpoint 3B

The request pipeline runs correlation first, then `ApiExceptionMiddleware`, then HTTPS redirection and the endpoints.
Binding failures throw into that boundary in every environment. Empty framework error responses are normalized where
the application can still write a body. The handler does not re-execute requests or retry writes.

Known input failures now have explicit types: `CsvInputException`, `InventoryValidationException`, and
`ShopifyExportValidationException`. Matching/export conditions and calculations are unchanged; only their expected
exception types changed. The API no longer catches arbitrary format/operation exceptions as HTTP 400. Importers retain
their existing internal diagnostics for non-HTTP callers and provide a separately reviewed public message. HTTP quantity
errors include only the field and CSV row, never the uploaded value or identifier. Internal diagnostic messages must not
be passed to operational logs.

| Failure | HTTP/code behavior |
| --- | --- |
| Known CSV validation | 400 with the existing CSV/inventory code and reviewed text |
| Known inventory conflict | Existing 400 `reconciliation_conflict` |
| Unexpected format, operation, or application exception | 500 `internal_error` with fixed safe text |
| Recognized database outage/wrappers | Existing 503 `database_unavailable` |
| Invalid JSON, missing form field, invalid bound query | 400 `request_invalid` |
| Unsupported media type | 415 `unsupported_media_type` |
| Application-handled request-size rejection | 413 `request_too_large` |
| Unmatched route / unsupported method | 404 `route_not_found` / 405 `method_not_allowed`; retain Allow |
| Expected cancellation/disconnect | Abort without generating an error payload |
| Failure after the response starts | Abort; do not replace status or append JSON |

Known export validation failures still return successful reconciliation diagnostics, counts, and a null approved CSV.
Their warnings use reviewed text; an unknown typed warning gets a generic warning. Unexpected exporter failures propagate
to the HTTP 500 boundary. No CSV identity, quantity, header, or whole-file blocking rule changed.

`ExceptionBoundaryTests` adds 23 cases: sensitive quantity values in both sources, missing SKU, malformed CSV, JSON and
multipart binding, unsupported content/methods, correlation consistency, unexpected failures in Testing and Development,
and an uncancelled operation-cancellation exception treated as a failure. Tests replace only test database dependencies
for injected faults. No production fault endpoints exist. Component tests verify abort behavior for cancelled IO/operation
exceptions and already-started responses. A TestServer streaming test reads the sent prefix, then releases an exception
and requires an incomplete transfer with no appended error JSON. Existing API tests retain HTTP 200 export blocking,
diagnostics, approval counts, and null CSV. Exact exception assertions now verify the explicit validation types.

The frontend recognizes the new safe quantity/option-alias messages and retains compatibility with the older messages.
Three new client tests cover that recognition. Browser/API expectations intentionally stop requiring uploaded identifiers
in HTTP quantity errors; the tests now require row information and absence of the identifiers.

Local verification on 2026-10-29, using `ebd8f93` plus the uncommitted Checkpoint 3B changes:

| Check | Result |
| --- | --- |
| Backend build | Passed, zero warnings/errors |
| Complete backend suite | 189 passed |
| Frontend production build / application TypeScript | Passed |
| ESLint and E2E TypeScript | Passed |
| Playwright client-level tests | 67 passed |
| Playwright browser acceptance tests | 32 passed |
| Combined isolated Playwright run | 99 passed |
| Whitespace / owned container and process cleanup | Passed |

The first build found a missing namespace import. The first full backend run found two old assertions requiring a SKU
in the response; they now require the row and reject the SKU. Deprecated streaming-test host construction was replaced.
Final build and suites passed after the export catch was also narrowed. No new CI result is claimed.

Use the existing commands below with pinned tools and Docker. Backend verification used Testing configuration and an
unreachable synthetic startup connection; fixtures provided disposable databases. No development data, migrations on an
existing database, dependency additions, Shopify operations, or Docker volume removal were involved.

A handler cannot retract bytes already sent; clients must reject incomplete transfers. Host/proxy/server rejections before
the application pipeline can remain outside this JSON contract. Structured operational logging/redaction remains 3C,
and frontend correlation/code presentation remains 3D. This checkpoint does not promise that every framework/driver log
is sanitized, or complete Milestone 3 or v0.4.0.

## v0.4.0 Milestone 3 Checkpoint 3A

Explicit endpoint errors and the existing database-outage response now retain `error` and add `code` and `correlationId`.
`ApiErrorCodes` defines 12 codes; `ApiErrors` creates JSON responses. The correlation middleware generates a fresh opaque
32-character hexadecimal ID per request and sets `X-Correlation-ID` at response start, including after the existing
outage handler clears the response. Client-supplied IDs are ignored. Successful bodies and CSV bytes have no added fields.

`ApiErrorContractTests` adds 15 backend cases covering validation, missing mappings/history, duplicate mappings, legacy
`error`-only deserialization, JSON content type, correlation consistency/uniqueness, and ignored incoming headers.
A test-only EF save interceptor holds two concurrent creates until both pre-insert lookups finish, exercising the real
PostgreSQL uniqueness-race branch. Both conflict paths keep their distinct messages and share `mapping_conflict`.
The three existing outage cases additionally check the code and matching header/body IDs.

CSV validation text is unchanged. All current `FormatException` responses use the coarse `inventory_data_invalid` code;
this does not claim every format error is an invalid quantity. Mapping GET now returns the same missing-mapping message
as verification, with its existing HTTP 404. Three browser response assertions permit the additive fields while still
checking the original `error` text. Frontend production code is unchanged and ignores the new metadata.

Local validation on 2026-10-29 used `0b233f6` plus the uncommitted Checkpoint 3A changes:

| Check | Result |
| --- | --- |
| Backend build | Passed, zero warnings/errors |
| Focused contract/outage tests | 22 passed |
| Complete backend suite, including migration/export safeguards | 166 passed |
| Playwright client-level tests | 64 passed |
| Playwright browser acceptance tests | 32 passed |
| Frontend build/application types, ESLint, E2E types | Passed |
| Whitespace and disposable cleanup | Passed |

The complete Playwright run passed 96 tests. The runner removed its own PostgreSQL container without removing volumes;
post-run checks confirmed its container and isolated test servers were absent. No new CI result is claimed. Backend runs
used Testing configuration with an unreachable synthetic startup connection; integration fixtures supplied their own
disposable databases. The existing validation commands below still apply.

This checkpoint does not normalize framework binding/routing failures or add an unexpected-exception handler. Requests
rejected before correlation middleware may lack its header. Nested export-blocking warnings remain part of HTTP 200
responses, with their existing null CSV and diagnostics. CSV-message sanitization, structured operational logs, and
frontend code/correlation interpretation remain later checkpoints. Correlation is not an authentication token or proof
of an audit event. These changes do not complete Milestone 3 or v0.4.0.

## v0.4.0 Milestone 2: shared frontend errors and recovery

Checkpoint 2A introduced `ApiError` kinds, `requestJson<T>`, and safe message selection. Checkpoint 2B routed the existing
API clients through that helper. Checkpoint 2C uses `getApiErrorMessage` in mapping loading/refresh, history loading,
mapping creation/verification, and reconciliation. Known API errors retain reviewed messages; unexpected caught values
use operation-specific fallbacks. Intentional cancellation does not display an alert. The local verification-confirmation
warning is explicit UI logic, so it does not depend on displaying an arbitrary exception message.

`frontend/e2e/api-client.spec.ts` contains 64 client-level tests using stubbed fetch responses in a Node worker.
They do not launch a browser or connect to PostgreSQL. They cover supported HTTP statuses/messages, unsafe and malformed
responses, network failures, cancellation, JSON/multipart requests, and the migrated public functions. A successful JSON
parse is not full runtime validation of every response DTO.

`frontend/e2e/api-errors.spec.ts` adds eight real-browser tests:

- Mapping-list HTTP 503 followed by a successful Refresh.
- Mapping-creation network failure with retained form values, followed by one manual retry and persisted creation.
- Mapping-verification HTTP 503 followed by one manual retry and persisted verification.
- Separate HTTP 401 and 403 cases with safe messages, no login redirect, and successful refresh recovery.
- Separate HTML HTTP 400 and malformed successful JSON reconciliation cases. Previous approved downloads stay absent
  after failure; the same selected files can produce a fresh approval through the real API.
- Dashboard history HTTP 503 followed by successful recovery through sidebar re-entry.

Failures are injected at the browser boundary; recovery uses the real React/API/disposable PostgreSQL stack. Unexpected
response bodies carry synthetic sensitive markers that must not appear in the UI. Write tests count attempts and confirm
that retrying is a user action. Mapping-list interception stays active until explicit removal, including React StrictMode's
initial effect replay. Tests use response waits and retrying assertions, without arbitrary sleeps.

Existing tests retain recognized CSV validation, real mapping conflicts, rejected-creation state preservation,
successful-mutation invalidation, approved zero, CSV downloads, and delayed-response protection. The navigation-cancellation
regression also checks that returning to reconciliation shows neither an obsolete approved download nor an error alert.
No provider, backend approval rule, or inventory export contract changed in this checkpoint.

Verification on 2026-10-29, against local parent commit `4a06f77` plus the uncommitted Checkpoint 2C changes:

| Check | Result |
| --- | --- |
| Frontend production build / application TypeScript | Passed |
| ESLint | Passed |
| E2E TypeScript | Passed |
| Playwright client-level tests | 64 passed |
| Playwright browser acceptance tests | 32 passed |
| Combined isolated run | 96 passed on the first run |
| Git whitespace checks | Passed |
| Isolated stack cleanup | Runner removed its own PostgreSQL container without removing volumes; post-run checks found no owned container or isolated test servers |

These are local results, not evidence of a new CI run or a v0.4.0 release. Backend tests were not rerun: there are no backend
changes. The published v0.3.0 backend baseline remains historical evidence.

With the pinned Node version, existing dependencies/browser installation, .NET tools, and Docker available, run from the
repository root:

```bash
npm --prefix frontend run build
npm --prefix frontend run lint
npm --prefix frontend run test:e2e:types
npm --prefix frontend run test:e2e
git diff --check
```

The E2E command creates and removes its disposable stack. It does not use development inventory or the development
database. No new dependencies, authentication flow, automatic write retry, or Shopify operation is involved. The dashboard
recovers through page re-entry; it has no new Retry control. A lost mutation response does not establish whether the server
saved the change. Reconcile again after uncertain mapping operations. Cross-tab/external changes, server-side revisions,
and authentication lifecycle handling remain later work. Do not treat client cancellation as undoing server processing.

## Supplier safety coverage

| Scenario | Input | Combined quantity | Approved quantity | Diagnostic status | Generated updates |
| --- | --- | --- | --- | --- | --- |
| Two verified suppliers | A: 3, B: 4; Shopify: 2 | 7 | 7 | `Ready` | 1 |
| Verified and unverified suppliers | A verified: 3, B unverified: 4; Shopify: 2 | 3 | `null` | `ReviewRecommended` / `UnverifiedSupplier` | 0 |
| Missing supplier inventory | A and B verified, only A: 3 in the CSV; Shopify: 2 | 3 | `null` | `ReviewRecommended` / `MissingSupplierInventory` | 0 |

Only exact or verified matches contribute to calculated inventory. The unverified supplier's quantity of 4 is therefore excluded from the second scenario's combined quantity. A calculated quantity of 3 is still available for diagnostics in each blocked case, while the backend-approved quantity is null and the UI displays a dash.

The response identifies missing inventory through `MissingSupplierInventory`; it does not provide the missing part number. The missing-supplier test establishes that B has a persisted verified mapping, omits B from its input, and checks the actual reason and UI warning. It does not assert an unsupported missing-part field.

## Quantity validation and diagnostics coverage

Step 2B adds these cases through real browser uploads:

| Scenario | Expected result |
| --- | --- |
| Verified suppliers: 7 and -2; Shopify: 2 | Combined 5, null approval, `InvalidQuantity`, review required, zero updates; excluded from Approved Updates |
| Verified supplier: 0; Shopify: 5 | Combined 0, approved 0, `Ready`, one update; included in Approved Updates; CSV contains `0` |
| Lightspeed quantity `abc` or blank | HTTP 400 with the invalid value, part number, and CSV row; no results or diagnostics download |
| Shopify quantity `1.5` or `2147483648` | HTTP 400 with the invalid value, SKU, and CSV row; no results or diagnostics download |
| Verified suppliers: 2147483647 and 1 | HTTP 400 with `Inventory reconciliation failed due to conflicting data.`; no result or approved quantity |
| CSV text containing commas, quotes, a newline, and `Café` | Parsed download preserves the text and UTF-8 BOM |
| Titles beginning with `=`, `+`, `-`, or `@` | Parsed download starts each formula-like title with an apostrophe |

The four malformed-input browser tests cover each requested error category and both upload paths. Existing xUnit importer theories already test all four formats in both importers, so the browser suite does not repeat that full matrix. Integer parsing rejects fractional, missing, nonnumeric, and out-of-range values instead of rounding or substituting zero.

The negative-supplier case deliberately has a positive total. Its approval must still be null because any negative contributor blocks that product. The current API returns `reviewReasons: []` here: `InvalidQuantity` and `requiresReview: true` carry the warning, while review reasons describe unverified or missing mappings.

Aggregation uses `long` before checking whether the result fits a signed 32-bit inventory quantity. The existing xUnit `Reconciliation_BlockedSupplierWithOverflow_DoesNotFail` covers an overflowing product already blocked by an unverified supplier; it returns null combined and approved quantities. The browser test covers the distinct fully verified path, which rejects the whole upload with HTTP 400. This prevents an unsafe update, though the generic conflicting-data message does not explain the overflow. The frontend displays the API's JSON validation message without the JSON wrapper. Server failures and network errors use safe retry instructions. The generic overflow message remains an error-reporting limitation.

Zero and null have different meanings. An approved zero is an explicit instruction to change stock to zero. Null means the backend generated no update. The API derives `proposedQuantity` from its approved update collection after applying supplier trust, review, quantity, and difference checks. Tests check the response, result cells, Approved Updates filter, and downloaded CSV to ensure the calculated quantity never fills a missing approval.

`frontend/e2e/diagnostics.ts` waits for Playwright's actual download event before clicking the export button, reads the downloaded bytes, and parses them with the test-only `csv-parse` dependency. It checks all 14 headers independently of the application exporter. Expected quantities and text come from literal fixture values and test expectations, not a call to the exporter or a copy of the API response. The original supplier scenarios now also verify blank blocked approvals, statuses, reason arrays, and supplier contribution JSON in the download.

CSV quoting keeps commas, quotes, and line breaks inside their fields. It does not prevent a spreadsheet from interpreting a cell as a formula. The formula-prefix cases check the exporter's apostrophe protection using harmless synthetic expressions. Tests inspect the resulting file; they do not launch spreadsheet software or execute formulas. This is representative coverage, not a claim about every spreadsheet application's import behavior.

## Mapping workflow coverage

`frontend/e2e/mapping-workflow.spec.ts` adds two independent workflows using the existing supplier fixtures: A has 3 units, B has 4, and Shopify has 2. The API helper establishes A as a verified background supplier. B's creation and verification, plus the rejected duplicate creation of A, use React controls; direct GET requests independently check persisted state.

1. Create B through the mapping form and confirm its saved, unverified state. Reconcile through the browser: combined inventory is 3, approval is null, and `UnverifiedSupplier` blocks updates. Verify B through its row button, check the saved verified state and visible success message, then confirm the old Inventory and Reconciliation results are cleared. Re-upload the files and check both contributions, combined and approved quantities of 7, and one row under Approved Updates.
2. Start with A's approved quantity of 3. Attempt a duplicate mapping through the form and receive HTTP 409; the existing approval and diagnostics download must remain available. Create B successfully and confirm both result pages clear before any file selection. A fresh reconciliation must return combined 3, null approval, and no Approved Updates row because B is still unverified.

The stale-creation regression was run before changing production code. After correcting an ambiguous success-message test locator, 13 tests passed and this regression failed: the Inventory page still held the previous result after B was saved. Successful creation now calls `MappingsPage.handleCreated`, which clears the existing reconciliation context and then refreshes mappings. `CreateMappingForm` invokes this callback only after its API creation succeeds. Verification's invalidation path and backend approval rules are unchanged.

The workflow helpers navigate through sidebar links after the first page load. `uploadInventoryOnPage` selects files without reloading React, while existing tests retain `uploadInventory` and its initial navigation. Reloading would clear the provider and conceal the regression. Assertions inspect empty results before file selection, since selecting a file also clears old results. Network-response waits and retrying UI assertions synchronize the tests; there are no arbitrary delays.

Clearing results after a successful mapping change is conservative: the user must upload again even if another product was changed. This avoids presenting an old approval as current without adding result-version tracking. These initial tests cover completed requests in one browser context. The reliability tests below extend coverage to a mapping saved during reconciliation. At that checkpoint, cross-tab invalidation and broad mapping error recovery remained outside coverage; the v0.4.0 cases above add focused mapping recovery checks. They also cannot establish that real-world identifiers describe the same product; staff must confirm that before verification.

## Milestone 2: recovery, stale results, and local safety

`frontend/e2e/reliability.spec.ts` adds five browser tests using synthetic data:

- Invalid file extensions and empty files clear existing approvals and disable submission. A malformed quantity returns
  HTTP 400. Correcting the input on the same page clears the error and permits a successful reconciliation.
- Two failure cases hold an HTTP 503 or a network failure behind a promise. They check loading text, disabled file and
  submit controls, one submission, no old downloads, safe error messages, and a successful retry with the selected files.
  Only the failure is injected; the initial approval and retry use the real API and PostgreSQL.
- A delayed mapping creation overlaps a real reconciliation. The backend first calculates approval 3; the pending
  supplier then saves and invalidates that result before its response is delivered. The old approval must stay hidden.
  A fresh request sees the pending supplier and returns null approval. Sidebar navigation preserves React state.
- A generated dataset has 57 products: 30 approved at quantity 7, 26 unmatched, and one with negative stock. It checks
  SKU search, Ready/Mapping Required/Requires Review/Approved Updates filters, first and last pages, page reset after
  search or filter changes, and empty results. Requires Review includes all 26 unmatched products plus the negative
  product. Even with no visible rows, the approved download still contains exactly the 30 eligible products at quantity 7.

The mapping overlap test failed against Milestone 1: a late response restored approval 3 after successful creation had
cleared it. The shared provider now increments a version whenever results are invalidated. Reconciliation captures the
version before sending its request and accepts the response only if that version still matches. A discarded result shows
an instruction to run again. The existing abort controller still handles navigation; disabled inputs and the submission
check still prevent overlapping reconciliations. Mapping creation and verification use the same invalidation mechanism.
The version is held in the existing provider, without another state store or a backend approval change.

The controlled failures also reproduced raw server-body and browser-error display. The reconciliation client now extracts
JSON validation errors, gives actionable messages for server/network failures, and preserves cancellation handling.
A synthetic credential marker in the injected HTTP failure must never appear in the alert.

`backend/DealerSync.Tests/Api/DatabaseFailureApiTests.cs` adds seven cases. Three replace the database registration with
an unreachable loopback test connection and request mappings, history, or reconciliation. They require HTTP 503 without
approval payloads, driver details, or the synthetic password; captured application logs must also omit that password.
Two startup cases launch only their own API process in a temporary directory with an allowlisted environment and no
connection string or a whitespace-only value. Both must fail startup with the missing-configuration message. The test
terminates its own process on timeout and removes its temporary directory. Two further cases check an untrusted Host
header and an untrusted Origin. These tests never start or reset a development database.

Database outages previously escaped as exceptions on read endpoints or became a generic reconciliation conflict.
The API now returns a safe 503 for Npgsql failures, including EF Core wrappers, without logging an extra raw exception.
Its startup check rejects blank connection strings. The existing inventory-conflict HTTP 400 behavior is preserved.
The Host-header test reproduced acceptance of an arbitrary hostname; `AllowedHosts` now permits only `localhost`,
`127.0.0.1`, and `[::1]`. This follows [ASP.NET Core's host-filtering configuration](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/servers/kestrel/host-filtering?view=aspnetcore-10.0).

### Local deployment review and limits

PostgreSQL's Compose port remains `127.0.0.1:5433:5432`. API launch profiles bind to `localhost`; the isolated runner
binds its API, frontend, and temporary PostgreSQL port to `127.0.0.1`. The development frontend retains
[Vite's default localhost binding and restricted host handling](https://vite.dev/config/server-options).
There is no permissive API CORS policy. Host filtering does not restrict listening interfaces or provide authentication:
keep local bindings, avoid `--host 0.0.0.0` and wildcard API URL overrides, and do not publish these services on a network.
No additional bind-address change is needed for the reviewed defaults. Environment overrides and the running process's
actual listener must still be checked when setting up a release machine; clean-install instructions remain Milestone 3.

The reviewed code does not enable EF sensitive-data logging or log connection strings. Credential assertions cover the
synthetic outage paths, not every possible future driver error or operator logging override. Keep database secrets in
local configuration and do not enable sensitive logging for dealership data. Fixtures and generated records are synthetic;
no private inventory, development `.env`, external Shopify service, or Docker volume is used by these checks.

Invalidation covers changes acknowledged through this React provider in one browser context. Other tabs, direct API or
SQL changes, and a server mutation whose response is lost are not tracked globally. Reconcile again after uncertain
mapping operations. Cancellation does not undo backend processing or historical summaries. `/api/health` remains a
liveness endpoint and does not establish database readiness. Authentication, network hosting, historical item-level
snapshots, and live Shopify import validation remain outside this milestone. Supplier trust and the Milestone 1 CSV
header/quantity contract are unchanged.

## Fixtures and test isolation

The approved-export fixtures use the documented Shopify All states identity columns. The mixed fixture includes default,
one-, two-, and three-option variants, exact location `Ottawa East`, a quoted multiline Unicode title, verified supplier
aggregation, approved zero, pending and missing suppliers, negative stock, a normalized suggestion, and unchanged stock.
The browser parses the actual approved download with `csv-parse`, checks all 12 supported update headers and six literal
expected rows, and compares it with the backend snapshot. Output expectations use spaced `Option 1 Name` /
`Option 1 Value` headers for all three options; importer tests and unspaced fixtures retain coverage of both input aliases.
See the [header review in the README](../README.md#approved-shopify-inventory-csvs) for the official documentation
inconsistency, unavailable template, and limits of compatibility verification. Selecting the Review filter still downloads
all six approved updates. Changing a source file removes the download.

Three additional browser cases block the whole file for a missing option value, duplicate variant identity under
different SKUs, or formula-like text. They confirm that approval counts remain visible, the approved download is disabled,
and diagnostics remain available. Existing mapping workflow tests now check the approved download after invalidation and
after rejected creation; overflow and malformed-upload tests check that no approved download is offered.

The fifth new browser test fetches a real API response and holds its delivery with a promise. It then navigates away,
creates a pending mapping through React, releases the response, and checks that no old result or approved download is
restored. While the response is held, it also checks that both upload inputs and the submit button are disabled.
File replacement during submission is therefore unavailable through the current UI; the test does not bypass disabled
controls to simulate a user action. There is no arbitrary delay or mocked approval. Aborting the browser request does
not claim to cancel backend processing or prevent the historical summary from being saved.

Backend coverage parses generated CSVs with CsvHelper independently of the application exporter. It checks identity
preservation through import and matching, one/two/three-option values, current/new quantities, malformed identity,
duplicate headers, exact location casing, ambiguous variants, changed current-stock data, size limits, and diagnostics
formula escaping. API tests use persisted mappings to check approved/export agreement, pending-supplier exclusion,
whole-file blocking, and overflow rejection. No external Shopify import is executed; compatibility claims are limited to
the [published inventory CSV contract](https://help.shopify.com/en/manual/inventory-and-locations/setup/inventory-csv)
and the representative synthetic cases.

The duplicate-SKU API regression uses two different handles and option values at `Ottawa` with the same SKU.
Four cases cover identical spelling, different case, surrounding whitespace, and both case and whitespace differences.
Each case first creates and verifies a saved supplier mapping, then confirms that a valid upload generates an approved
quantity of 7 and an export. Adding the second variant returns HTTP 400 with no result or approved-export payload,
including no partial export for an unrelated eligible product in the same upload. The existing matcher rejects duplicate
SKU/location pairs after trimming and ignoring case, before approval generation. This differs from punctuation-stripping
SKU normalization used to suggest matches; that suggestion rule does not define duplicate SKU identity.

`frontend/e2e/support.ts` creates an identifier namespace from the run ID, test ID, repeat index, and retry index. Each supplier test receives its own Shopify SKU and two supplier part numbers. The CSV templates in `frontend/e2e/fixtures/` contain explicit quantities for supplier, negative, zero, overflow, and text cases. The helper replaces `{{CASE}}` with that test's namespace. Only malformed-input templates use quantity placeholders; the tests supply the four literal invalid values above and valid values for the other upload.

The mapping helper calls the real `POST /api/sku-mappings` endpoint. New mappings must be unverified. For verified suppliers, it calls `PATCH /api/sku-mappings/{id}/verify`. A subsequent GET checks that the requested verification state was persisted, including when B must remain unverified.

Tests share the runner's disposable database, but do not share identifiers or assume an empty mappings table. Quantity and supplier cases each upload one Shopify product; the text/export case uploads five distinct exact-match products. They can run in any order without claiming another test's inventory or mappings. No per-test deletion or database reset is performed; all records disappear when the runner removes its own container. Keep the existing single-worker configuration for this stage. Step 2A was checked in both the declared and reversed supplier-scenario order.

The shared browser fixture blocks requests outside the isolated frontend origin for all 24 tests. The upload helpers use the real reconciliation page and read the response to its POST; they do not call reconciliation in place of browser interaction. The late-response test routes only the local reconciliation request and forwards it to the real backend before holding delivery.

Assertions check the backend summary and per-product contract, rendered quantities, contribution part numbers and quantities, and review messages. For blocked products, the detailed response has `proposedQuantity: null` and `inventoryUpdatesGenerated: 0`. Because the input contains one Shopify product, that zero applies to the tested SKU. The response does not expose a separate inventory-update collection. The Approved Updates filter must also hide the blocked row, preventing the calculated value from being presented as an approved update.

## Requirements

- macOS or Linux, with Node `24.22.1` from `.node-version` (bundled npm `11.19.1`).
- .NET SDK selected by the checkout’s `global.json` (`10.0.405` for 4B.3 and `10.0.401` for v0.3.0, with same-feature-band patch roll-forward). Run `dotnet tool restore` at the root for the checked-out branch, then confirm `dotnet ef --version`. Checkpoint 4B.1 uses `10.0.16`; the v0.3.0 tag uses `10.0.12`.
- A running Docker daemon. The first run may download `postgres:17`.
- Frontend dependencies and Playwright's Chromium browser.

From the repository root, install the frontend dependencies and browser:

```bash
npm --prefix frontend ci
cd frontend
npx playwright install chromium
```

On Linux, Playwright may also need system browser libraries. Use its documented `npx playwright install --with-deps chromium` setup on the test machine.

## Run the tests

From `frontend/`:

```bash
npm run test:e2e
```

To see the browser while it runs:

```bash
npm run test:e2e -- --headed
```

The command type-checks the test code and then:

1. Creates a uniquely named PostgreSQL 17 container with a generated test database and credentials. PostgreSQL data lives in a new memory-backed mount.
2. Verifies the container label, storage type, and live database name before applying the existing EF migrations. It does not reset a schema or delete records.
3. Starts a separate API process in the `Testing` environment with an explicit test connection string and a temporary content directory. Development launch profiles and user-secret configuration are not used.
4. Starts Vite with the existing application plugins and a test-only proxy target. The test configuration disables `.env` file loading. Both servers use automatically selected loopback ports.
5. Waits for a database-backed request through the frontend proxy, runs 24 Chromium tests, and checks API responses, visible results, and downloaded CSVs.
6. Stops the process groups it started and removes only the container whose identity and ownership label match this run. It does not remove Docker volumes.

No normal development server needs to be stopped. The runner does not reuse it, read the development `.env`, load private inventory files, or call Shopify. The browser blocks requests outside its test frontend origin. The CSV fixtures are committed under `frontend/e2e/fixtures/`.

## Populated database upgrade and CI

`backend/DealerSync.Tests/Persistence/MigrationUpgradeTests.cs` creates a test-owned PostgreSQL 17 container with tmpfs
storage and a loopback-only random port. It verifies the live database identity, then uses `IMigrator` to apply migrations
through `20261013024015_AddNormalizedUpdatesExcluded`. This is the actual final migration in tag `v0.2.0`
(`3fdebe75c3a25c07f4dd9eb2f65c45e8a5b3ce92`). The four historical migration bodies match that tag; no approximate schema
or `EnsureCreated` shortcut is used.

The test inserts verified and unverified mappings with distinct Shopify SKUs and checks that the old case-insensitive
Shopify uniqueness constraint rejects a second supplier. `Database.MigrateAsync()` applies the remaining real migration.
New contexts read back every original ID, identifier, verification state, and timestamp. A second Lightspeed supplier
can then share a Shopify SKU, including different case. Case-insensitive Lightspeed uniqueness, primary-key uniqueness,
and non-null identifiers must still reject invalid inserts without changing the three valid rows. Disposal removes
only this container and its temporary data. The existing API test fixture also binds its database port to loopback.

Run just the populated upgrade test from the root, with Docker running:

```bash
DOTNET_ENVIRONMENT=Testing ASPNETCORE_ENVIRONMENT=Testing \
ConnectionStrings__DefaultConnection='Host=127.0.0.1;Port=1;Database=dealersync_tests_unused;Username=test;Password=test' \
dotnet test --filter 'FullyQualifiedName~MigrationUpgradeTests'
```

For all independent checks, select the pinned Node version, then run:

```bash
dotnet tool restore
dotnet restore
dotnet build --no-restore
DOTNET_ENVIRONMENT=Testing ASPNETCORE_ENVIRONMENT=Testing \
ConnectionStrings__DefaultConnection='Host=127.0.0.1;Port=1;Database=dealersync_tests_unused;Username=test;Password=test' \
dotnet test --no-build --no-restore --logger 'trx;LogFileName=backend.trx' --results-directory TestResults
npm --prefix frontend ci
npm --prefix frontend run build
npm --prefix frontend run lint
npm --prefix frontend run test:e2e:types
# On macOS; on Linux use install --with-deps chromium instead.
(cd frontend && npx --no-install playwright install chromium)
npm --prefix frontend run test:e2e
git diff --check
docker ps -a --filter label=com.dealersync.e2e.run
docker ps -a --filter label=com.dealersync.upgrade-test
docker ps -a --filter label=org.testcontainers=true
```

The connection above is deliberately unreachable. Existing API fixtures replace it with their own PostgreSQL connection;
the browser runner creates another independent connection. Do not substitute a dealership or development connection.
`TestResults/`, browser reports, build output, and local data/backups are ignored by Git.

`.github/workflows/ci.yml` runs this stack on `ubuntu-24.04` for pull requests and pushes to `main`, `develop`, `feature/**`, or
`codex/**`, with optional manual dispatch. One job restores/builds/tests .NET, uses `npm ci` for the locked frontend,
builds/lints/type-checks it, installs Chromium with Linux libraries, and runs the existing E2E runner. It does not create
a second service-container database or test harness. Docker is checked before tests. The runner reserves random loopback
ports, polls readiness for up to 60 seconds, uses one Chromium worker with zero test retries, and supports Linux/macOS
process-group cleanup. Its `finally` block handles normal failures and signals. Hard termination can bypass cleanup;
GitHub-hosted jobs use disposable machines. An always-run read-only check detects remaining labelled test containers or
test-server processes. No broad Docker cleanup or volume deletion is performed.

Official Actions are pinned to immutable commits with release comments: checkout `v7.0.1`, setup-dotnet `v6.0.0`,
setup-node `v7.1.0`, and upload-artifact `v7.0.2`. Pins were resolved from their official release tags. The workflow has
read-only repository permissions, disables persisted checkout credentials and automatic npm caching, and uses no
repository secrets. It avoids `pull_request_target`. Always-run artifact upload retains only the browser test names, source locations, and outcomes for seven days.
Raw backend and browser reports stay out of the upload. Dependency and browser downloads still require network
access. Scheduled dependency/action updates are not part of this milestone.

The [README startup workflow](../README.md#getting-started-locally) was exercised with a disposable database, explicit
Testing configuration, and the documented fixed API/frontend addresses. Actual listeners were verified at
`127.0.0.1:5233` and `127.0.0.1:5173`. The normal Vite configuration proxied a browser upload of the root synthetic
samples; it produced three approved rows and the downloaded CSV matched the backend snapshot. No development `.env`,
user-secret entry, persistent development volume, or real backup/restore was used for that verification. Development
user-secret setup is documented separately; operators must verify their own credentials and backup restoration.

Local `actionlint` 1.7.12 and `bash -n` checks passed during Milestone 3. Subsequent
[CI run 40578983483](https://github.com/AtiqueAqtab/DealerSync/actions/runs/40578983483) passed on Ubuntu 24.04.5 for
`9fb74eae4f300b1a95a5e826af2cf818c7f3e320`, including Linux browser setup, 151 backend tests, 24 browser tests, the
first-parent whitespace check, cleanup, and artifact upload. Checkout fetches two history levels so `HEAD^` exists;
the explicit first-parent comparison avoids treating a shallow boundary as a new root. This green result applies to
that committed SHA, not future documentation or merge revisions.

## Final release-candidate acceptance

Milestone 4 validated a fresh HTTPS clone of `9fb74ea` with SDK 10.0.401, EF tool 10.0.12, Node 24.22.1, and npm
11.19.1. All 151 backend tests (including the real populated v0.2 upgrade) and 24 Playwright tests passed. Backend and
frontend builds, clean dependency installation, lint, and TypeScript passed; the clone remained clean after ignored
artifacts were generated. The Linux CI SHA above is independently verified; its SDK 10.0.403 is allowed by the pinned
same-feature-band patch roll-forward policy.

An additional one-off browser exercise used the normal Vite configuration and fixed API/frontend ports against a
uniquely owned Compose container with tmpfs storage and a random loopback PostgreSQL port. Real React controls created
and verified suppliers, blocked an unverified relationship, approved combined 7 and zero, excluded negative stock,
invalidated earlier approvals, and generated a fresh export after verification changed. The download's exact identity,
location, current/new values, BOM, and headers were checked. Case/whitespace duplicate SKU, invalid quantity, and
formula-like identity inputs could not offer unsafe exports. No external browser requests or Shopify operations occurred.

The README's archive commands were exercised against that disposable deployment. A new empty restore database received
the archive with `pg_restore --exit-on-error`; all three mappings, seven summaries, and five migration records matched
exactly. The API restarted against the restored database and produced a fresh safe export. Real API stop/restart and
owned-database stop also confirmed safe failure behavior. All resources owned by this invocation were cleaned up without removing existing persistent volumes.
A separate E2E container created on October 25 was left untouched; the report records its identity and cleanup scope. No existing development database or user secrets were used.

No blocking production defect was found. A Node fetch Host-header probe was corrected to raw HTTP after a local control
confirmed the intended header was not sent by fetch; no application fix was justified. Documentation corrections cover
stale planned-feature/CI statements and the distinction between tested local acceptance and an approved public release.
See [RELEASE_READINESS.md](RELEASE_READINESS.md) for the criterion matrix, evidence scope, exact commands, and checklist.
Live Shopify import, cross-context invalidation, real dealership recovery, and fresh-workstation user-secret entry remain
unverified or unsupported as explicitly recorded there. The acceptance exercise did not add another committed test
framework or change the 151/24 suite baseline.

## Results and failures

Milestone 3 passed 151 backend tests (including the populated upgrade regression) and all 24 Playwright tests. Backend
restore/build, clean frontend install/build, lint, TypeScript, whitespace, workflow syntax/shell parsing, and setup/proxy
verification passed locally. The backend build has zero warnings. Test-container and process cleanup checks passed.
The first upgrade run passed with two nullable warnings in the port-binding code; explicit guards removed those warnings
before the full build. Local workflow validation does not establish a successful GitHub CI run.


Milestone 2 passed all 150 backend tests and 24 Playwright tests, including the 143/19 Milestone 1 baseline. Backend
build, frontend production build with environment-file loading disabled, ESLint, test TypeScript checks, and Git
whitespace checks passed. The initial browser run reproduced three production failures (server error display, network
error display, and stale approval restoration); its fourth failure was an incorrect test expectation that omitted
unmatched products from Requires Review. Correcting that assertion required no table change. Initial database test
configuration was corrected before relying on its results; valid regressions then reproduced blank-setting startup,
unhandled/misclassified database failures, and arbitrary Host acceptance. The focused seven-case suite and full suites
passed after the fixes. Cleanup checks found no owned test containers or API/frontend test processes remaining.

The safe-export milestone, including the four duplicate-SKU API regression cases, passed 19 browser tests and
143 backend tests, including the recorded 14/104 baseline. The duplicate-SKU review required no production changes.
The backend build, frontend production build with environment-file loading disabled, lint, test TypeScript checks,
and `git diff --check` passed. Docker was initially stopped, so the first backend run could not initialize integration
fixtures; the full suite passed after Docker Desktop started. The runner's labelled container and test server processes
were absent after completion, and no volumes were removed. No dependencies or migrations were added.

Step 3A validation passed all 14 browser tests and 104 existing backend tests, the production build with environment-file loading disabled, lint, test TypeScript checks, and `git diff --check`. The runner cleaned up after both the reproduced regression failure and the fixed run. A separate Docker/process check found no remaining E2E containers or test servers. No volumes were removed. Only the mapping page's successful-creation callback changed in production; no backend code or approval rules changed.

Step 2B validation passed all 12 browser tests and 104 existing backend tests, the frontend production build, lint, and test TypeScript checks. `git diff --check` passed. The production build used the environment-file-disabled command below. The runner removed its owned PostgreSQL container, and a separate label-based Docker check found no remaining E2E containers. Application code and existing backend tests were unchanged.

The terminal reports test outcomes and source locations. For authenticated runs, the runner discards browser
output and retains the safe summary described in [4C.4](#v040-checkpoint-4c4-authenticated-regression).

The runner returns a nonzero exit code for startup, migration, test, or cleanup failures. Logs from the API and Vite remain visible in the terminal. A cleanup failure prints the exact test container name for investigation.

Normal success, failures, Ctrl+C, and SIGTERM trigger cleanup. An uncatchable kill or machine shutdown can leave a stopped or running test container. Inspect the exact named container and its `com.dealersync.e2e.run` label before removing it; do not remove development containers or volumes. This first runner supports macOS/Linux process groups and does not provide Windows support or automatic orphan cleanup.

## Other checks

Use the root-level command block under [Populated database upgrade and CI](#populated-database-upgrade-and-ci) for the
complete checks. Backend integration tests create their own PostgreSQL Testcontainers. The browser runner uses a separate
database because Chromium needs an API listening on a real network port; the xUnit in-process server is not reachable
from the browser. Build/lint, backend tests, and browser tests establish different behavior. These 24 browser tests do
not by themselves establish release readiness or live Shopify compatibility.

The normal `npm --prefix frontend run build` now disables `.env` loading through the shared Vite configuration. E2E-only
build variables and the test Vite configuration are unnecessary for a production build.
