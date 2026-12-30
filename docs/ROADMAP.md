# DealerSync development roadmap

I started DealerSync after encountering inventory reconciliation problems at Ottawa Goodtime Centre. It is also one of my Computer Science portfolio projects. I want to build a useful application and understand its code and architecture well enough to maintain and explain it.

The roadmap contains **15 milestones**, grouped into six phases. Version numbers describe planned scope, not a delivery schedule. Later features remain planned until their implementation and behavior have been verified.

## Current position

Planning inspection on 2026-10-27 found a clean `planning/v0.4.0` checkout at `08e37ca` before these documentation changes.

- [v0.3.0 is officially published](https://github.com/AtiqueAqtab/DealerSync/releases/tag/v0.3.0), tagged at release commit `7b1d800`.
- Post-release README cleanup is merged into main at `08e37ca`.
- Release validation recorded 151 passing backend tests and 24 Playwright tests, plus GitHub Actions on Ubuntu 24.04.
  These are existing results documented in [TESTING.md](TESTING.md), not tests rerun for v0.4.0 planning.
- v0.3 already includes safe approved CSV export, same-context invalidation, error recovery, isolated upgrade testing,
  and CI. Authentication, staff policies, attributable audit records, and measured performance gates are not implemented.
- History/Settings routes remain placeholders; saved history is summaries. Live Shopify CSV import compatibility remains
  unverified, and invalidation does not synchronize across tabs or external changes.
- v0.4.0 Milestone 1 prepares the roadmap and [architecture proposal](ARCHITECTURE_v0.4.0.md). Implementation choices
  remain provisional and require review. No application behavior, schema, dependencies, or published tag changes here.

The roadmap's 15 milestones are version-level milestones; the nine v0.4.0 delivery milestones below subdivide one version.
Earlier implementation notes retain their dated state and test counts. Read them as history, not the current release state.

## Historical inspection: October 18, 2026

Repository inspection on October 18, 2026 found:

- Branch: `feature/multi-supplier-inventory`, with a clean working tree before this documentation task and no ahead/behind count relative to its local origin reference. No remote fetch was performed.
- Latest commit: `c5c1fda`, adding frontend mapping verification actions.
- Local tags: `v0.1.0` and `v0.2.0`. There is no local `v0.3.0` tag. Tags do not establish deployment status.
- The v0.3 dashboard, multi-supplier backend, review diagnostics, CSV diagnostics, and mapping verification are implemented.
- The History and Settings routes are placeholders. The dashboard already displays recent reconciliation summaries from the API.
- No automated frontend/browser test runner or GitHub Actions workflow was found in the inspected repository.

Earlier development checks recorded 104 passing backend tests, successful frontend build/lint, and manual checks for aggregation, blocked updates, approved zero quantities, diagnostics CSV output, and verification followed by reconciliation. These are historical results, not tests rerun for this documentation task.

Status convention: checked items have supporting repository implementation. Unchecked items are not complete or have not been verified. A feature being checked does not imply the whole version is released, production-ready, or free of defects. Release acceptance requires tests and review as well as implementation.

## Phase 1: Reconciliation foundation

### v0.1.0 — CSV Reconciliation MVP

Status: implemented; local version tag exists.

Purpose: compare Lightspeed EVO and Shopify exports without manually reconciling every inventory row.

- [x] Lightspeed EVO CSV imports.
- [x] Shopify CSV imports.
- [x] Exact and normalized SKU matching.
- [x] Inventory quantity comparison.
- [x] Duplicate and invalid quantity protection.
- [x] Shopify inventory update CSV generation through the CLI/exporter.
- [x] Automated backend tests.

Dependencies: compatible inventory headers and explicit matching and quantity rules.

Expected outcome: a repeatable CSV comparison that produces reviewable inventory changes and excludes unsafe matches. This is a file-based workflow, not a live Shopify integration.

Evidence: `backend/DealerSync.Runner/Program.cs`, Core matching services, Infrastructure importers/exporters, and importer/matching/exporter tests in `backend/DealerSync.Tests`.

### v0.2.0 — Backend API and Persistence

Status: implemented historical release; local version tag exists. The README retains its earlier final-release checkbox as historical information, not an active v0.3 release gate.

Purpose: make reconciliation accessible over HTTP and retain verified SKU relationships between runs.

- [x] ASP.NET Core API.
- [x] PostgreSQL database integration.
- [x] Entity Framework Core migrations.
- [x] Persistent SKU mappings.
- [x] Manual mapping verification through the API.
- [x] Saved reconciliation history summaries and retrieval endpoints.
- [x] Diagnostic JSON/CSV exports.
- [x] Automated integration tests using Testcontainers.

Dependencies: v0.1 matching/export behavior and a configured PostgreSQL database.

Expected outcome: clients can reconcile uploads, manage mappings, and retrieve saved run summaries. Individual historical match records are not persisted; advanced history belongs to v1.2.0.

Evidence: `backend/DealerSync.Api/Endpoints`, `backend/DealerSync.Infrastructure/Persistence`, and `backend/DealerSync.Tests/Api`.

## Phase 2: Dashboard and release reliability

### v0.3.0 — React Dashboard and Multi-Supplier Support

Status: officially published as `v0.3.0` at `7b1d800`. Post-release README cleanup is merged at `08e37ca`; the earlier acceptance evidence below remains tied to its tested revisions.

Purpose: let staff reconcile files and verify supplier mappings without manual API calls, including products supplied by more than one Lightspeed part number.

- [x] React/TypeScript dashboard.
- [x] Inventory reconciliation interface and summaries.
- [x] CSV file selection and uploads.
- [x] Searchable results and filtering.
- [x] SKU mapping list and creation.
- [x] Supplier mapping verification from the UI.
- [x] Multi-supplier quantity aggregation.
- [x] Supplier contribution diagnostics in results and diagnostics CSVs.
- [x] Mapping-aware approved Shopify inventory download with preserved variant identity and current-stock validation fields.
- [x] Inventory safety rules for unverified/missing suppliers, invalid quantities, ambiguous data, and approved-update separation.
- [x] Complete scoped local end-to-end acceptance: fresh clone, synthetic browser workflow, 24 automated browser tests, populated upgrade, and isolated backup/restore drill.
- [x] Finish release preparation, documentation, branch review/merge, and the published `v0.3.0` tag at `7b1d800`.

Dependencies: v0.2 API/persistence, the `AllowMultipleSuppliersPerShopifySku` migration, and consistent API/frontend contracts. The developer reported successfully applying the migration locally; other environments must be checked separately.

Expected outcome: a staff-facing local reconciliation workflow showing current Shopify quantity, trusted supplier contributions, calculated combined quantity, and a separate backend-approved quantity. A missing approval is blank; an approved zero remains `0`.

Evidence: `frontend/src/features/dashboard`, `frontend/src/features/reconciliation`, `frontend/src/features/mappings`, `frontend/src/features/inventory`, `frontend/src/lib/csvExport.ts`, API DTOs, Core matching/diagnostic services, and backend regression tests. Related commits are `e17b4c6`, `296300f`, `36270c3`, and `c5c1fda`.

#### Playwright Step 1

The first browser test now runs one exact-match reconciliation against a separate API and disposable PostgreSQL container. It verifies current quantity `2`, calculated quantity `7`, and approved quantity `7`. The smoke test, its TypeScript check, frontend build/lint, and all 104 existing backend tests passed during implementation. SIGTERM cleanup was also checked, and no E2E runner containers remained afterward.

Step 1 established the environment and exact-match smoke test. Steps 2A, 2B, and 3A cover supplier safety, quantity validation, diagnostic downloads, and mapping creation/verification workflows as described below. Later milestones below record broader UI behavior and completed CI. See [TESTING.md](TESTING.md) for local commands and isolation details. The baseline inventory above describes the repository before this infrastructure was added.

#### Playwright Step 2A: Multi-supplier inventory safety

Three additional browser tests use the real frontend, API, and disposable PostgreSQL database. They create mappings through the existing API, verify the intended suppliers, and reconcile synthetic CSVs through the browser.

- Two verified suppliers with quantities 3 and 4 produce combined and approved quantities of 7 and one eligible update.
- An unverified second supplier is excluded from the combined quantity. The verified contribution is 3, the approved quantity is null, and `UnverifiedSupplier` blocks updates.
- A missing verified supplier leaves the available contribution at 3, with a null approved quantity and `MissingSupplierInventory` blocking updates.

Each scenario checks the actual API contract, visible supplier contributions and quantities, and inclusion or exclusion under Approved Updates. The missing-supplier response flags the reason but does not name the missing part; the test verifies the omitted supplier's persisted mapping as part of setup.

Per-test SKU namespaces keep mappings independent without reset SQL. The existing runner still owns the separate API, frontend, and temporary database. All four browser tests, 104 existing backend tests, the frontend production build, lint, and test TypeScript checks passed during this step. The supplier scenarios also passed in reverse order against a fresh isolated stack. The full end-to-end acceptance milestone remains open. See [TESTING.md](TESTING.md) for fixtures, expected values, and commands.

#### Playwright Step 2B: Quantity validation and diagnostics

Eight additional browser tests cover positive and negative supplier stock together, approved zero, four representative malformed inputs, fully verified aggregate overflow, and CSV text/formula protection. The three Step 2A supplier tests also check actual frontend downloads for calculated quantities, blank blocked approvals, statuses, reasons, and contributions. A test-only CSV parser checks the downloaded file independently of the exporter.

The negative-stock case returns combined 5 and null approval for contributions of 7 and -2. Approved zero remains 0 in the API, table, Approved Updates filter, and export. Malformed quantities return HTTP 400. Fully verified quantities of 2147483647 and 1 also return HTTP 400 rather than generating an unsafe update; existing xUnit coverage separately handles overflow in a product blocked by an unverified mapping.

The current overflow message describes conflicting data, the frontend displays errors as raw JSON text, and negative stock has `InvalidQuantity` with an empty mapping-reason array. These behaviors are documented in [TESTING.md](TESTING.md); production validation and business logic are unchanged. Full acceptance and release preparation remain open.

Validation passed all 12 browser tests and 104 existing backend tests, the frontend production build with environment-file loading disabled, lint, test TypeScript checks, and `git diff --check`. The runner removed its owned container; a separate Docker check found no remaining E2E containers. These results establish the tested cases, not completion of v0.3 acceptance.

#### Playwright Step 3A: SKU mapping workflows

Two additional browser tests create and verify mappings through React controls, independently check persisted state, and reconcile before and after verification. With supplier quantities of 3 and 4 and Shopify stock of 2, the pending supplier leaves combined inventory at 3 and blocks approval. Verifying it clears stored results; a new upload produces combined and approved quantities of 7 and one eligible update.

The regression test reproduced a creation-invalidation defect before the fix: 13 tests passed, but the Inventory page retained an old approval after a new unverified mapping was saved. `MappingsPage` now clears the shared reconciliation result after successful creation, then refreshes the mappings list. A duplicate creation returning HTTP 409 preserves the existing result and download. Backend approval rules and verification's existing invalidation remain unchanged.

The tests reuse existing CSVs, unique test identifiers, and the disposable database runner. Sidebar navigation and uploads on the current page preserve React state so page reloads cannot conceal stale results. No dependencies were added. Cross-tab invalidation and in-flight reconciliation races remain outside this coverage. Full v0.3 acceptance remains open.

Validation passed 14 browser tests, all 104 existing backend tests, the frontend production build with environment-file loading disabled, lint, test TypeScript checks, and `git diff --check`. Cleanup ran after the failing and passing suites; a separate check found no E2E containers or test servers remaining. No Docker volumes were removed.

#### Release milestone 1: Safe Shopify inventory export

The importer retains exact source handles, option values/names, SKU, title, and location separately from normalized
matching fields. Approved updates carry that identity without changing supplier trust or quantity rules. The API generates
the complete All states update CSV from the same mapping-aware reconciliation result returned to React. The web page
offers separate approved-update and diagnostics downloads; table filters cannot change approval or download scope.

Export validation blocks the whole file for incomplete or ambiguous source identity, missing applicable option values,
formula-like text, inconsistent source data, or excessive size. No identifiers are fabricated or apostrophe-prefixed in
machine-import files. Backend diagnostics escape formula-like text. Legacy CLI output remains standalone and does not
load PostgreSQL mappings; it is explicitly excluded from the mapping-aware web workflow.

Five new browser tests cover mixed approved/blocked products, default and multi-option variants, zero, current/new stock,
actual downloads, invalid identity, and late-response invalidation. The browser cancels/discards pending reconciliation
responses on navigation so they cannot restore an obsolete export. Existing invalidation tests also check the new
download. No database migrations, dependencies, external Shopify calls, or live-store imports are part of this milestone.
Contract verification follows Shopify's published schema and synthetic examples; a live import has not been validated.

Four additional API regression cases confirm that distinct variants sharing a SKU/location are already rejected,
including case and surrounding-whitespace differences. No production safeguard change was needed.

Validation passed 19 Playwright tests, 143 backend tests, the backend build, frontend production build, lint, test
TypeScript checks, and whitespace review. The existing 14 browser and 104 backend tests remain included. The test
container and server processes were cleaned up without removing volumes. These checks do not mark v0.3.0 released or
finish the remaining setup, upgrade, CI, and release-candidate gates.

#### Release milestone 2: Reliability and safety stabilization

Status: complete, committed and pushed as `2f093ca`.

Five additional browser tests cover corrected uploads, HTTP/network failure recovery, loading and duplicate-submission
controls, a mapping saved during an in-flight reconciliation, and search/filter/pagination with 57 synthetic products.
Existing navigation cancellation, disabled upload inputs, and completed-mapping invalidation remain in place. A reproduced
race allowed an old approval to return after a new mapping was saved. Shared-state version checking now discards that
response and asks the user to reconcile again. Server failures no longer display raw response bodies.

Seven backend cases cover missing/blank configuration, safe database-outage responses without credentials or approvals,
untrusted Host rejection, and lack of CORS permission for an untrusted Origin. The API now returns 503 for database
failures, rejects blank connection settings at startup, and restricts accepted hosts to loopback names/addresses.
The reviewed Compose, API launch-profile, Vite, and E2E bindings are local; deployment overrides still need review on
the release machine. Host filtering and CORS do not provide authentication.

Validation passed 150 backend tests and 24 Playwright tests, backend and frontend builds, lint, TypeScript checks, Git
whitespace checks, and test-container/process cleanup. No supplier approval rules, CSV contract, dependencies, or
migrations changed. See [TESTING.md](TESTING.md#milestone-2-recovery-stale-results-and-local-safety) for reproduced defects,
verified existing behavior, architecture, and limits. Cross-tab/direct-database changes and ambiguous mutation outcomes
are not tracked by the browser's local version. Health is liveness only; live Shopify import remains unverified.
This records Milestone 2 completion; subsequent milestone status is recorded below.

#### Release milestone 3: Reproducible setup, populated upgrades, and CI

Status: complete, committed and pushed as `4b67ae2`, with the shallow-history whitespace correction in `9fb74ea`. CI passed for `9fb74ea`.

The README defines one loopback-only workstation workflow, tool versions, configuration, migrations, synthetic browser
upload/download, stopping without deleting volumes, recovery, and backup/downgrade limits. `global.json`, `.node-version`,
and the local EF tool manifest select .NET 10.0.401 (same-feature-band patch roll-forward), Node 24.22.1, and EF 10.0.12.
Vite explicitly binds `127.0.0.1:5173`, fails on a busy port, proxies to `127.0.0.1:5233`, and does not load `.env` files.
Backend test databases also bind to loopback. No application dependency or migration was upgraded.

A new Testcontainers regression migrates a real v0.2 database, inserts synthetic verified/unverified mappings, applies
the remaining migration, and verifies all mapping fields survive. It confirms the old Shopify uniqueness constraint,
new multi-supplier support, and retained identifier/primary-key integrity. The four historical migrations match tag
`v0.2.0`. This test uses only temporary data and does not test destructive downgrade or a real backup restore.

A SHA-pinned, read-only GitHub Actions job on Ubuntu 24.04 runs backend checks, locked frontend installation/build/lint/
types, and the existing isolated Chromium runner. It retains synthetic diagnostics and checks cleanup without deleting
volumes. Actionlint and shell parsing pass locally.
[GitHub run 40578983483](https://github.com/AtiqueAqtab/DealerSync/actions/runs/40578983483) independently passed Linux
browser installation, application checks, the corrected whitespace step, cleanup, and artifact upload for `9fb74ea`.

Local validation passed 151 backend tests, 24 Playwright tests, backend and frontend builds, clean npm installation,
lint, TypeScript, whitespace, and cleanup checks using the pinned Node version. A separate temporary-database exercise
verified the documented API/frontend listeners, normal Vite proxy, root sample reconciliation, and three-row approved
CSV download. The development database, user-secret entry, and private inventory were not used.

Milestone 3 is complete. Milestone 4 below records final acceptance; operator recovery for important data and the
local-only/health/CLI/Shopify limits remain separate from synthetic validation.

#### Release milestone 4: Final release-candidate validation

Status: complete. Acceptance passed at `9fb74ea`; release documentation was committed as `494f704`, followed by release merge/tag `7b1d800`. The results below are historical acceptance evidence, not a new validation run.
No blocking production defect was found; no feature, dependency, application-code, or migration change was needed.

A fresh temporary HTTPS clone restored the pinned tools and dependencies. Both builds, all 151 backend tests, all 24
Playwright tests, lint, TypeScript, whitespace, and cleanup checks passed. The backend run included the actual populated
v0.2 upgrade regression. The exact committed revision also passed GitHub CI on Ubuntu 24.04.5.

A separate temporary Compose deployment verified loopback listeners, the normal Vite proxy, the complete synthetic
mapping/verification/reconciliation/export workflow, blocked inputs, stale approval clearing, and real API/database
outage handling. An actual archive/list/restore drill preserved three mappings, seven summaries, and five migration
records, then generated a fresh approved file through the restored API. No development database, private inventory,
normal secrets, or persistent volume was used. Supported mapping changes are creation and verification; identifier
editing/deletion was not invented as part of acceptance.

[RELEASE_READINESS.md](RELEASE_READINESS.md) records PASS/NOT VERIFIED criteria, evidence, commands, known limits, and the
approval/commit/CI/merge/tag sequence. [RELEASE_NOTES_v0.3.0.md](RELEASE_NOTES_v0.3.0.md) preserves the prepared release text; the published release is linked above.
Live Shopify import remains unverified, invalidation does not synchronize across browser tabs or external changes,
and authentication/cloud/multi-user operation are outside this release. Real dealership recovery requires its own
operator-reviewed restore verification. The earlier report's uncommitted/no-tag checklist records its preparation state;
the release has since been published.

#### v0.3 release closeout and continuing limits

Release preparation, documentation commit, merge, and tagging are complete. The earlier review checklist in
[RELEASE_READINESS.md](RELEASE_READINESS.md) is historical evidence, not a pending instruction to recreate the tag.
No v0.3 implementation or release gate is reopened by this planning task.

File selection is implemented; drag-and-drop and dedicated History/Settings workflows were not release requirements.
Real dealership recovery and live Shopify import still need separately authorized verification. v0.3 remains a trusted,
single-user local CSV application. Shared staff access, attributable actions, and deployment changes need v0.4 review.
Preserve these limits and existing supplier/quantity/export safeguards as work continues.

### v0.4.0 — Reliability, Security and Workflow Improvements

Status: in development. Milestone 1's documentation and Milestone 2 Checkpoints 2A/2B are committed locally.
Checkpoint 2C is committed locally at `0b233f6` and Milestone 3 Checkpoint 3A at `ebd8f93`.
Checkpoint 3B is committed locally at `92301c8` and Checkpoint 3C at `90382d1`. Milestone 3 is locally
implementation-complete through Checkpoint 3D; its changes await review and commit. Milestones 4–9 remain planned.
The [architecture proposal](ARCHITECTURE_v0.4.0.md) records provisional choices and unresolved decisions. Authorizing this
plan does not authorize packages, migrations, hosting, or implementation of later milestones.

Purpose: prepare the released reconciliation workflow for a controlled single-dealership pilot with no public exposure.
Retain the existing xUnit/Testcontainers/Playwright infrastructure and CI. Do not rebuild completed v0.3 safeguards.
No direct Shopify writes, unrelated UI redesign, automatic inventory overrides, or full item-history system are in scope.

#### Milestone 1: Roadmap and architecture planning

Scope: correct release status, preserve dated evidence, define these nine delivery milestones, and record the proposed
identity, session, policy, audit, consistency, storage, and deployment boundaries.

Dependencies: published v0.3 baseline and reviewed assessment. Acceptance: current release facts are accurate; provisional
choices are distinguished from approvals; all unresolved decisions have a review gate. Verification: inspect Git/release
references, document links, scope and historical evidence; run `git diff --check`. No application tests or migrations
are required for this documentation-only step. Risk: treating a proposed architecture or historical test count as current proof.

#### Milestone 2: Shared frontend error handling

Scope: unify error parsing and safe messages in `frontend/src/api/client.ts`, `reconciliation.ts`, and `skuMappings.ts`,
preserving current backend contracts and cancellation. React consumers use the shared display helper with safe
operation-specific fallbacks; existing invalidation and manual retry behavior stay in place.

Dependencies: Milestone 1 scope review; no identity/schema decision needed. Acceptance: network, 400, 401, 403, 409, and
503 errors are distinguishable, raw server bodies are not exposed, corrected requests retry successfully, and failed
requests never restore approvals. Verification: focused controlled-failure/recovery Playwright cases, existing browser
suite, build/lint/types; run backend checks if API behavior is touched. Risk: losing actionable validation details or
mistaking an intentional abort for a failure. Do not implement authentication merely to recognize 401/403.

Checkpoint evidence: 2A is committed at `19c4c0a`; 2B at `4a06f77`. Local Checkpoint 2C validation on 2026-10-29,
using `4a06f77` plus uncommitted changes, passed 64 client-level tests and 32 browser acceptance tests (96 combined),
frontend production build/application types, ESLint, E2E types, whitespace checks, and isolated cleanup. Eight browser
cases add mapping load/create/verify recovery, safe 401/403 presentation, malformed/non-JSON reconciliation recovery,
and dashboard history recovery. Existing tests retain approval invalidation, silent navigation cancellation, and rejected
mapping preservation. See [TESTING.md](TESTING.md#v040-milestone-2-shared-frontend-errors-and-recovery) for details and commands.
Those Checkpoint 2C checks did not include backend tests or a new CI run. Checkpoint 2C was subsequently committed
at `0b233f6`; the dated results above remain its original validation evidence. This does not complete v0.4.0.

#### Milestone 3: API error contracts and operational logging

Status: locally implementation-complete through Checkpoint 3D; final review/commit pending. v0.4.0 remains in development.

Scope: review stable error codes/correlation and a compatible Problem Details transition; add consistent operation
outcomes, durations, and redaction through the existing logging framework. Keep known inventory conflicts and database
outages distinct. Durable audit records remain Milestone 6.

Dependencies: Milestone 2's compatible client and approved error/log fields. Acceptance: expected failures remain useful,
unknown errors are safe, and operators can correlate responses with logs without credentials, cookies, tokens, raw CSV,
or unnecessary inventory details. Verification: API failure and captured-log/redaction tests using synthetic values,
client compatibility tests, then full backend/browser and frontend checks. Risk: API-contract breakage or sensitive logging;
request approval before adding a logging dependency or sink. Record timing values without imposing unmeasured budgets.

Checkpoint 3A adds `{error, code, correlationId}` for explicit HTTP errors, a centralized code catalogue/factory, and
server-generated `X-Correlation-ID` headers. Existing statuses/messages, successful payloads, CSV contents, and export
blocking remain unchanged. Local validation on 2026-10-29 against `0b233f6` plus uncommitted changes passed 22 focused
backend tests, the complete 166-test backend suite, 64 client tests, 32 browser tests, backend/frontend builds, lint,
TypeScript checks, whitespace, and isolated cleanup. No new CI result is claimed. See [TESTING.md](TESTING.md#v040-milestone-3-checkpoint-3a) for scope and limits. Checkpoint 3A was subsequently committed at `ebd8f93`; these remain its original validation results.

Checkpoint 3B adds the safe exception/binding boundary and reviewed CSV/export messages. Known validation failures use
explicit exception types, so unexpected format/operation failures return HTTP 500 instead of being mislabeled as input
errors. Correlation is preserved; expected disconnects and already-started failures abort without replacement JSON.
Known blocked exports retain HTTP 200, diagnostics/counts, and null CSV. No matching or exporter decision/output logic
changed. Local validation on 2026-10-29 against `ebd8f93` plus uncommitted changes passed 189 backend tests, 67 client tests,
32 browser tests, backend/frontend builds, lint, application/E2E types, whitespace, and disposable cleanup. These are local
results, not a CI run. See [TESTING.md](TESTING.md#v040-milestone-3-checkpoint-3b). Checkpoint 3B was subsequently committed at `92301c8`; its dated results above remain historical evidence.
Milestone 3 and v0.4.0 are not complete.

Checkpoint 3C adds five structured application events: request completion, reconciliation, mapping creation/verification,
and approved-export generation/decisions. The outer request logger observes final handled statuses, monotonic duration,
correlation, cancellation, and incomplete transfers. Fixed fields, route templates, and category filters exclude raw
inventory, URLs/headers, SQL, and exception details. Events distinguish confirmed persistence and CSV generation from
browser receipt or Shopify import. Local validation on 2026-10-29 against `92301c8` plus uncommitted changes passed 205
backend tests, 67 client tests, 32 browser tests, backend/frontend builds, lint, application/E2E types, whitespace, and owned
resource cleanup. No new CI result is claimed. See [TESTING.md](TESTING.md#v040-milestone-3-checkpoint-3c) for the exact
catalogue, filters, and remaining retention/access/collection/monitoring decisions. Checkpoint 3C was subsequently
committed at `90382d1`; its dated results above remain historical evidence. Operational logs do not complete the later audit trail.

Checkpoint 3D recognizes all 18 current status/code pairs using reviewed client messages, preserves legacy error handling,
and validates correlation IDs independently. Invalid/mismatched metadata never authorizes raw text or a misleading
reference. A shared accessible error notice presents the full selectable request ID only for applicable failures; normal
success and export-blocking warnings remain distinct. Existing recovery and invalidation are unchanged. Final local
validation on 2026-10-29 against `90382d1` plus uncommitted changes passed 205 backend tests, 154 client tests, 32 browser
tests (186 combined Playwright), both builds, lint, application/E2E types, whitespace, and owned-resource cleanup.
See [TESTING.md](TESTING.md#v040-milestone-3-checkpoint-3d) for pairs, reference agreement rules, evidence, and limits.
Milestone 3 is committed through `95a9674`. The recorded local results above are historical. Operational
ownership decisions remain open.

#### Milestone 4: Authentication, sessions, and CSRF

4A selected local ASP.NET Core Identity so staff can sign in with a username without an email account. Google SSO is
deferred. 4B.1 adds a separate Identity context, schema, and migration history. Administrator-controlled provisioning
without public registration is approved for later work. The approved session design uses same-origin HTTPS, Secure
and HttpOnly cookies, server-side revocation, configurable 30-minute idle and 12-hour absolute limits, and ASP.NET
Core antiforgery. Absolute expiry starts at issuance. There are no working-hours rules or remember-me sessions.
Passive checks do not renew inactivity. Logout revokes only the current session. Disablement and password recovery
invalidate all sessions. The lockout policy is five failed attempts and 15 minutes per account. The proposed request
limits default to 10 attempts per source per minute and 60 per minute globally. Administrator-assisted recovery and privileged-account MFA are required before staff pilot access.
Role inheritance, self-verification, export permissions, actor attribution, and shared run visibility remain open.

4B.2 adds the host-local first-administrator command and the Identity-only migration that records its completion.
The [bootstrap checks](TESTING.md#v040-milestone-4-checkpoint-4b2) cover concurrent attempts, rollback, and safe
terminal output. 4B.3 establishes SDK `10.0.405` and a minimum of `10.0.16` for both shared runtimes.
See the [runtime verification and local results](TESTING.md#v040-checkpoint-4b3-runtime-security-baseline).
4C.1 adds default-deny cookie authentication and header-only CSRF checks over HTTPS. 4C.2 adds persistent
sessions, account disablement, session-bound antiforgery, and a final session check before reconciliation results
are sent. 4C.3 adds HTTPS login, passive session status, logout, and login abuse controls.
4C.1a adds disposable HTTPS browser and API infrastructure. The [HTTPS smoke suite](TESTING.md#v040-checkpoint-4c1a-trusted-https-test-infrastructure)
passed on macOS ARM64 and on Ubuntu 24.04 in GitHub Actions run `48931658572`. The published run stopped at
a backend test failure before the inventory browser suite. 4C.4 restores the legacy backend and inventory
browser workflows using real login, revocable sessions, and paired antiforgery tokens. Local validation on
macOS ARM64 passed 309 backend and 32 inventory browser tests on fresh repeat runs, plus 168 frontend client tests
and five HTTPS/authentication smoke tests. See the
[authenticated regression checks](TESTING.md#v040-checkpoint-4c4-authenticated-regression).
4D.1 adds the frontend authentication transport and state controller, including session response validation,
in-memory antiforgery tokens, and serialized login and logout in one controller.
4D.2 connects the provider to sign-in, recovery, sign-out
and protected routes. Business requests now use the controller. Both CSV actions require a passive session check.
An uncertain mapping write clears approvals until a fresh mapping list confirms the change and staff reconcile again.
The local implementation awaits independent review. See [browser coverage](TESTING.md#frontend-authentication-integration).
Session timers and cross-tab coordination follow in 4D.3. Integrated security validation is 4E.

See [architecture](ARCHITECTURE_v0.4.0.md#identity-sessions-and-csrf) and
[4B.1 migration verification](TESTING.md#v040-milestone-4-checkpoint-4b1). The application still runs as an
isolated development build. The HTTP browser setup predates the 4C.1 security boundary.

Scope: implement the reviewed identity source, restricted provisioning, sign-in/out/session status, secure cookies,
expiry/revocation, and request-token protection for JSON and multipart mutations. Require authentication by default.

Dependencies: approved identity/provider, recovery/MFA, HTTPS/session/key-management decisions and any additive migration;
Milestones 2–3. Acceptance: anonymous protected requests fail, real sessions work, invalid CSRF fails, and logout/expiry
clears local results and rejects late responses. Verification: real cookie/CSRF browser tests, API authentication cases,
account recovery/lockout checks, and populated migration tests for any schema change. Seed only disposable test accounts;
retain explicit unauthenticated tests instead of a global Testing bypass. Risk: cookie/proxy misconfiguration, accidental
public registration, or session loss/reuse after restart/restore. No private-network rollout occurs at this step.

#### Milestone 5: Authorization policies and account lifecycle

Scope: implement the reviewed Operator, Supervisor, and Administrator capabilities. Propose Supervisor-only approved
exports and no self-verification initially. Include server-assigned creator/provenance fields needed for this rule;
they cannot be deferred until Milestone 6. Review their additive migration first.

Dependencies: Milestone 4, approved role inheritance/staffing, legacy-creator and revocation decisions. Acceptance:
Operator cannot verify or obtain approved CSV through any response variant; even an authorized verifier cannot verify
their own mapping; account disablement/role changes revoke access within the approved interval. No Administrator bypass
is assumed. The existing inline `approvedInventoryExport.csv` must obey policy, not just its download button.
Verification: direct-API policy matrix, two distinct staff identities, browser denied/allowed flows, session revocation,
and populated v0.3 upgrade preserving legacy records. Risk: stale cookie claims, unknown legacy creators, or an inline
payload bypass. Confirm the exact API contract before coding; storage/issuance selection remains Milestone 7's review gate.

#### Milestone 6: Attributable actions and durable audit records

Scope: extend Milestone 5 provenance with a minimal durable record for account/security-sensitive actions, mapping
changes, and reconciliation/export generation. Keep operational logging and full future inventory history separate.

Dependencies: identity/policy model, reviewed retention/access and schema, Milestones 3–5. Acceptance: actor identity
comes from the server; successful mutations and required audit entries are consistent; denied/failed actions are never
recorded as successes; existing IDs/verification states survive and legacy actors remain explicitly unknown.
Verification: transaction/failure tests, actor spoofing and restricted-access tests, populated migration tests, and full
regression checks. Risk: fabricated history, cascading deletion of evidence, or sensitive retention. Define failure and
export-event semantics before implementation; generation does not prove file receipt or Shopify import.

#### Milestone 7: Shared-state consistency and safe export issuance

Scope: review a transactional server mapping revision, run/source provenance, current permission checks, and export
freshness across staff clients while retaining same-provider protection. Evaluate original-file re-upload against
short-lived server snapshots as described in the architecture document. Neither option is selected.

Dependencies: Milestones 5–6 and explicit approval of run visibility, review confirmation, source binding, storage/TTL,
cleanup, and concurrency semantics. Acceptance: another client's mapping change cannot issue an obsolete server-approved
export; changed inputs/results require fresh review; unauthorized or expired requests fail; CSV identity/quantity rules
stay unchanged. Verification: deterministic two-client races with real APIs/PostgreSQL, spoofed input/revision tests,
permission/expiry tests, exact CSV checks, and the complete suites. Risk: check-then-download races, sensitive retention,
or unexpected recomputation. A file already downloaded offline cannot be revoked; do not promise otherwise.

#### Milestone 8: Performance measurement and demonstrated improvements

Scope: generate synthetic workloads around 1,000/10,000/50,000 products where upload limits permit. Measure stage
latency, memory, queries, payload size, browser filtering, and agreed concurrency; optimize only demonstrated bottlenecks.

Dependencies: Milestone 3 instrumentation and approved workload/budgets; final measurements include the selected auth
and export paths. Acceptance: repeatable baseline artifacts, agreed latency/memory/concurrency limits, and identical
approvals/exclusions under load. Verification: opt-in controlled performance runs, correctness comparisons and full
regressions for optimizations; use calibrated CI checks rather than arbitrary shared-runner timing thresholds.
Risk: noisy measurements or weakening safeguards for speed. Existing redundant review passes/full mapping loads are
candidates to investigate, not assumed blocking defects. Additional benchmark dependencies need separate approval.

#### Milestone 9: Private pilot deployment and final gates

Scope: prepare the approved single-dealership target with one HTTPS origin, built frontend assets, private PostgreSQL,
restricted hosts/proxy handling, protected session keys/secrets, and documented operation/recovery. Extend existing CI
with the new checks and an explicitly approved deployment promotion; no public hosting or direct Shopify operations.

Dependencies: Milestones 4–8 acceptance, operational owners, approved topology, TLS, backup/restore and deployment access.
Acceptance: fresh setup, staff policies, session revocation, migrations, backup/restore, failure recovery, measured limits,
and cleanup pass on the intended private topology. Verification: complete backend/browser/build/lint/types checks,
populated upgrades, isolated deployment/recovery exercise, CI for the exact revision, and a manual approval gate.
Risk: exposing Vite/PostgreSQL, trusting arbitrary forwarded headers, leaked deployment secrets, or unsafe automatic
migration. Packaging does not itself authorize exposure or use of real dealership data.

Each coding milestone uses **Plan → Review → Implement → Test → Explain → Review → Commit**. Preserve the released
inventory assertions while adding focused coverage. Explain which checks actually ran; do not promise future test counts
or call an unexecuted CI revision green. No later milestone, dependency, migration, commit, or deployment is authorized
by this documentation draft. v0.5 remains the separately approved real-data pilot; v1.1/v1.2 retain direct Shopify writes
and advanced inventory history.

### v0.5.0 — Dealership Pilot

Status: planned; the synthetic demonstrations do not constitute a dealership pilot.

Purpose: validate the application against representative dealership work before production release.

- [ ] Test representative dealership inventory exports with permission.
- [ ] Measure reconciliation performance.
- [ ] Improve workflows based on actual usage.
- [ ] Create operating documentation.
- [ ] Validate backup and recovery procedures, including a restore exercise.

Dependencies: v0.4 access controls/reliability, an agreed pilot environment, authorized data access, and staff participation.

Expected outcome: documented pilot findings, usable operating procedures, measured limits, and evidence that data can be recovered. Keep dealership exports and database backups out of Git.

### v1.0.0 — First Production Release

Status: planned.

Purpose: release the validated reconciliation workflow for staff use.

- [ ] Deliver a stable inventory reconciliation platform.
- [ ] Provide secure staff access.
- [ ] Validate reliable Shopify inventory CSV exports in the production workflow.
- [ ] Validate safety controls against agreed acceptance cases.
- [ ] Complete production deployment and documentation.

Dependencies: v0.5 pilot outcomes, security checks, tested backup/recovery, and operational ownership.

Expected outcome: a supported, documented production CSV workflow. An existing CSV exporter does not by itself establish production export reliability. Direct Shopify API updates remain outside v1.0 scope.

## Phase 3: Approved Shopify updates and traceability

### v1.1.0 — Shopify API Integration

Status: planned.

Purpose: retrieve Shopify data and apply explicitly approved updates without moving CSV files manually.

- [ ] Integrate the Shopify Admin GraphQL API.
- [ ] Retrieve inventory and product information.
- [ ] Preview proposed changes.
- [ ] Add a human approval workflow.
- [ ] Apply approved inventory updates.
- [ ] Handle API failures and uncertain update outcomes.

Dependencies: v1.0 reliability/security, authorized Shopify access, an agreed approval model, and a safe test-store workflow.

Expected outcome: staff can inspect and authorize live updates. Retain safeguards and reconcile uncertain outcomes before retrying writes.

### v1.2.0 — Audit Logging and Advanced History

Status: planned. Current saved run summaries are a starting point, not a completed audit trail.

Purpose: explain which changes were proposed, approved, rejected, and applied.

- [ ] Record inventory changes.
- [ ] Track approvals and rejections.
- [ ] Record previous quantities.
- [ ] Preserve reconciliation details.
- [ ] Support investigation of synchronization problems.

Dependencies: v1.1 update/approval events, staff identity, and a retention/storage design. Basic safety logging needed for v1.1 must not wait for this richer milestone.

Expected outcome: traceable inventory changes and historical details sufficient to investigate an incident.

## Phase 4: Supplier catalogs and publishing

### v2.0.0 — Supplier Import Framework

Status: planned. Inventory CSV importers are not a supplier product-catalog framework.

Purpose: normalize varied supplier catalogs before adding supplier-specific integrations.

- [ ] Define a standardized supplier product model.
- [ ] Build reusable supplier adapters.
- [ ] Identify products and variants.
- [ ] Validate catalogs.
- [ ] Support selective product importing.

Dependencies: sample supplier formats, agreed product identity rules, and established validation/persistence boundaries. Publishing later depends on Shopify access; parsing itself need not.

Expected outcome: validated common product records that retain their supplier identifiers and source context.

### v2.1.0 — KLIM Supplier Integration

Status: planned.

Purpose: implement the first supplier adapter against actual KLIM catalog formats.

- [ ] Process KLIM ZIP archives.
- [ ] Parse spreadsheets.
- [ ] Extract product images.
- [ ] Associate images with products.
- [ ] Compare imported products against Shopify.

Dependencies: v2.0 framework, authorized example archives, and Shopify product retrieval for comparison.

Expected outcome: a repeatable KLIM import with reviewed product/image associations and differences against Shopify.

### v2.2.0 — JSON/XML Supplier Feeds

Status: planned.

Purpose: extend the shared framework to structured supplier feeds.

- [ ] Parse JSON and XML.
- [ ] Map supplier-specific fields.
- [ ] Normalize products.
- [ ] Validate feeds.

Dependencies: v2.0 product model/adapters and representative feed contracts. Lessons from KLIM should inform reusable behavior without making unrelated feeds depend on KLIM-specific rules.

Expected outcome: consistent validated records from multiple feed formats without discarding supplier-specific meaning.

### v2.3.0 — Shopify Product Publishing

Status: planned.

Purpose: turn reviewed supplier catalog differences into selectively published Shopify products.

- [ ] Identify missing Shopify products.
- [ ] Generate product drafts and variants.
- [ ] Import descriptions, images, and pricing.
- [ ] Allow staff to select and publish products.

Dependencies: validated supplier adapters, Shopify API access, product/variant identity rules, and staff approval/audit workflows.

Expected outcome: staff-reviewed product creation without duplicate listings or automatic publication of every supplier record.

## Phase 5: Matching assistance and scheduled work

### v3.0.0 — Advanced Product Matching

Status: planned. Existing deterministic SKU normalization does not complete this milestone.

Purpose: suggest relationships when identifiers alone do not establish a match.

- [ ] Compare product title similarity.
- [ ] Match manufacturer part numbers.
- [ ] Compare brand, size, and color.
- [ ] Suggest SKU mappings.
- [ ] Provide interpretable confidence scores.
- [ ] Require manual verification of uncertain matches.

Dependencies: normalized catalog data, reviewed matching examples, and the existing mapping/approval workflow.

Expected outcome: useful suggestions with enough evidence for staff review. A score must not silently authorize inventory updates.

### v3.1.0 — Scheduled Reconciliation

Status: planned.

Purpose: run recurring comparisons and feed checks with visible job status.

- [ ] Run background jobs.
- [ ] Schedule supplier feed checks.
- [ ] Send inventory discrepancy alerts.
- [ ] Monitor jobs and failures.
- [ ] Generate automated reports.

Dependencies: reliable adapters and reconciliation, operational logging, safe retries, and agreed notification/update authorization rules.

Expected outcome: monitored recurring work and actionable reports. Scheduling comparisons must not implicitly authorize live inventory writes.

## Phase 6: Direct inventory source integration

### v4.0.0 — Direct Lightspeed EVO Integration

Status: exploratory; feasibility depends on the access and capabilities Lightspeed EVO makes available.

Purpose: reduce reliance on manually exported Lightspeed inventory files where supported.

- [ ] Investigate available API access and usage terms.
- [ ] Retrieve inventory directly.
- [ ] Support incremental synchronization if the source exposes reliable change information.
- [ ] Detect conflicts.
- [ ] Evaluate automated Lightspeed-to-Shopify reconciliation.

Dependencies: a completed access/feasibility investigation, stable Shopify integration, auditability, and reliable scheduling/approval controls.

Expected outcome: a validated direct integration if feasible. Do not promise automated synchronization, a delivery date, or unsupported API capabilities before the investigation.

## Maintaining this plan

Consult [../AGENTS.md](../AGENTS.md) before changes. Keep the author involved: explain proposed work, affected files, algorithms, and important trade-offs before implementation. Update status with repository/test evidence and record scope decisions explicitly. Do not mark later milestones complete because a related foundation exists. Commit, push, merge, database changes, and live Shopify writes require the appropriate explicit authorization.
