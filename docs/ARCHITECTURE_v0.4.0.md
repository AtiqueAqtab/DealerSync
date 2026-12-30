# v0.4.0 architecture proposal

Status: Checkpoint 4A approved the local Identity design described below. Checkpoints 4B.1 and 4B.2 add persistence and host-local administrator bootstrap. Checkpoint 4B.3 establishes the .NET runtime baseline.
Checkpoint 4C.1 adds the HTTPS, cookie authentication, and antiforgery boundary. 4C.2 through 4C.4 cover revocable sessions,
sign-in and backend security tests. The 4D.2 frontend integration awaits review. Staff rollout still needs
business authorization and integrated security validation.
See the [nine delivery milestones](ROADMAP.md#v040--reliability-security-and-workflow-improvements) for sequencing.

## Scope and boundaries

Prepare one dealership for a controlled pilot without public network exposure. Keep loopback defaults until a specific
private deployment is reviewed. No direct Shopify inventory writes are in v0.4.0 scope. Authentication does not make
the application ready for public hosting or certify live Shopify CSV import compatibility.

Keep HTTP/session/policy concerns in the API, persistence in Infrastructure, and matching/approval rules in Core.
Unverified or missing suppliers, invalid/overflowing stock, ambiguity, and untrusted normalized matches must still block
updates. Preserve approved zero, null approval, source identity, CSV headers, formula protection, and whole-file export
blocking. A staff role cannot override these safeguards. The published v0.3.0 tag remains unchanged.

## Identity, sessions, and CSRF

DealerSync uses local ASP.NET Core Identity with PostgreSQL. Staff accounts use usernames and need neither a
Google Workspace account nor a personal email address. Provisioning will be administrator-controlled, with no public
registration. Google SSO is deferred.

Checkpoint 4B.1 adds `DealerSyncIdentityDbContext` in Infrastructure. It uses the existing database, with standard
`AspNet*` tables under the `identity` schema and a separate `identity.__EFMigrationsHistory`. User and role IDs are
UUIDs. A username can change without changing the user ID that future audit records can reference. Identity's built-in
username normalization and unique index enforce case-insensitive username uniqueness. Identity also owns password
hashing and role membership storage. The domain context and its migration history retain ownership of inventory data.

Later checkpoints will use Secure, HttpOnly, host-only cookies on a same-origin HTTPS application and server-side
revocable sessions. The server will default to 30 minutes of inactivity and 12 hours from session issuance.
Both limits will be configurable. There are no working-hours restrictions or persistent remember-me sessions.
Passive session checks do not extend inactivity. Simultaneous sessions are independently revocable. Logout
revokes the current session. Account disablement and password recovery invalidate all sessions.
The approved lockout policy is five failed login attempts per account and a 15-minute temporary lockout.
The proposed request limits are 10 attempts per source per minute and 60 per minute globally, pending testing.
Data Protection key storage, rotation, and restore procedures still need review. Account recovery will be
administrator-assisted. Privileged staff must enroll in MFA before pilot access.

Require authentication by default with explicit exceptions for sign-in and minimal liveness. Return API
401/403 responses, not successful HTML login pages. React may guide navigation, but server policies govern access.
Logout, expiry, and account changes must clear reconciliation state and abort/discard pending work in that browser.

Cookie authentication requires CSRF protection for state-changing requests, including sign-in/sign-out, JSON mapping
creation/verification, multipart reconciliation, and any export-issuance action. 4C.1 removes the multipart
opt-out. It issues a request token from `GET /api/auth/antiforgery` over HTTPS and requires `X-CSRF-Token`
before binding any unsafe application request. The liveness endpoint stays anonymous and does not run cookie
authentication. Development OpenAPI requires authentication.

4C.2 validates the protected cookie against PostgreSQL on every authenticated request. The cookie carries an
opaque random session ID and the existing UUID account identifier. The Identity schema stores only a SHA-256
digest of the session ID, the account reference, UTC timestamps, and the issuance-time security stamp. The
digest is the primary key. An index on the account reference supports account-wide revocation. Deleting an
account cascades to its sessions. Prefer disabling accounts and revoking their sessions in one transaction.
The nullable disablement timestamp belongs to the existing Identity user table and is separate from lockout.

Disabling an account sets the timestamp, rotates both Identity stamps, and revokes its sessions in one
transaction. The concurrency stamp rejects Identity saves based on an older account version. The security
stamp invalidates earlier credential checks, including after a later re-enable. EF excludes the disablement
timestamp from ordinary tracked and detached updates. The explicit lifecycle operation owns that field.
A repeated disablement preserves the original timestamp and stamps.

Account-wide revocation affects sessions that exist when it runs under the account lock. Issuance that
commits before the revocation is included. Issuance that takes the lock afterward can succeed for an enabled
account with current credential verification. Disablement prevents later issuance. A future password recovery
must rotate the security stamp so earlier verification cannot issue another session.

Login verifies the password against a fresh snapshot with the standard Identity hasher. Under the account
row lock, it reloads the user and checks the verified stamp and hash, disablement, and temporary lockout.
Counter updates, any hash upgrade, and session insertion share one transaction. A rehash of the same
password preserves the security stamp. The cookie is issued only after commit and a fresh session check.
An unknown user gets one verification against a process-local dummy hash. Locked and disabled accounts
with password hashes still perform hash verification. Response messages are uniform, but database work and
hash parameters can differ in timing.

Five failed attempts trigger a 15-minute lockout. The deadline uses the server clock. Attempts during an
active lockout do not extend it, and existing sessions stay valid. A successful eligible login clears the counter.
The process-local limiter allows 10 attempts per immediate peer and 60 overall in each one-minute window
by default. HTTPS, authentication, authorization, and antiforgery checks run before credential admission.
Missing or invalid CSRF tokens leave both budgets available. Admitted requests use a permit before the server
reads credential bodies, looks up accounts for login, or verifies passwords.

One lock protects both counters and the window reset. A peer gets an entry only when a request is admitted,
so the dictionary holds at most the global permit count. Entries clear on rollover. Requests are never queued.
A fixed window allows short bursts when traffic arrives near the end of one window and the start of the next.
Employees behind one IP share a budget, and each application instance has its own counts.

A separate coarse request limit could reduce load on early middleware. It would need its own budget and
shared-address policy to avoid recreating the same availability problem. 4C.3 leaves that control for
deployment review. TLS, cookie validation, and CSRF still take work before credential admission, and callers
that obtain a valid token pair can consume the credential budget.

New sessions get a fixed absolute deadline at issuance. The configured idle timeout applies to existing
sessions after restart. Changes to the absolute lifetime apply to new sessions. The cookie ticket must expire
no later than the stored deadline. Requests fail at either deadline, including the exact expiry instant.
Cookie sliding expiration remains off. Database errors fail closed. Rejected tickets do not clear browser cookies.

Mapping operations and reconciliation history reads count as activity, as does a reconciliation submission once
admitted. Liveness, status, antiforgery issuance, and Development OpenAPI are passive. Mutations pass CSRF before
activity is recorded. A PostgreSQL user-row lock serializes session writes for the same account with disablement
and security-stamp changes. The conditional activity update checks current eligibility and preserves the latest
activity timestamp. Absolute expiry never moves. Protected antiforgery tokens carry session-specific additional
data through the ASP.NET Core provider. Anonymous tokens authorize login.

The reconciliation endpoint prepares its summary, detailed JSON, or diagnostics file before rechecking the
session against the database. Rejection sends no inventory response or download headers. A history summary
already saved stays committed. Revocation can still race with transmission after the final check, and bytes
already sent cannot be recalled. Business export permissions and mapping consistency remain later work.

Login and logout expire the antiforgery cookie. The client fetches a fresh token after the transition.
Logout revokes the current session before expiring its cookies. Concurrent requests from one browser may
receive Set-Cookie responses out of order. Server-side revocation still denies a revoked ticket, but a late
transition response can replace or delete a newer browser cookie. The 4D client serializes transitions
and rechecks session status after uncertain failures. An interrupted response can leave a committed session
without a usable browser cookie.

Backend integration tests and Chromium acceptance tests sign in through the production endpoints against disposable
PostgreSQL. Each client or browser context gets a separate revocable session and a fresh antiforgery token after
login. The production transport sets the request header on unsafe requests.
The test fixture sends tokens for its own API setup and teardown. Browser interception preserves the original headers.
The authenticated runner keeps secret-bearing diagnostics
out of retained artifacts. See the [test setup and commands](TESTING.md#v040-checkpoint-4c4-authenticated-regression).

### Browser workspace ownership in 4D.2

The HTTPS check runs before the authentication provider mounts. Protected routes mount only after session and
antiforgery checks succeed. The authentication generation owns the workspace. Sign-out or a new account removes
that workspace, including cached approvals. Switching routes within the same generation preserves completed work.

A second counter tracks each result replacement or clear. The mapping revision changes at the start and finish
of each write. This lets a definite rejection preserve an existing result while canceling any pending delivery.
One workspace can dispatch only one mapping write at a time. If acknowledgement is lost, a later read must find
the exact mapping (including its verified state for verification) before a fresh run can supply approvals.
An absent row cannot prove rollback. A write in another tab can still change the server independently.

Both downloads check passive session status without renewing the idle deadline. A matching username and absolute
expiry preserve the workspace. Neither value uniquely identifies a session. The browser checks ownership, result
version and mapping revision again immediately before clicking the download link. A server change after that
check can go undetected. Server-side export issuance and authorization remain separate work.

The 30-minute idle and 12-hour absolute defaults remain in use. The existing 365-day configuration ceiling
is unchanged pending a policy decision. A 24-hour ceiling would cap misconfiguration at a day while
allowing the approved 12-hour shift. Recovery ownership, session retention, password blocklist maintenance,
deployment configuration, and business authorization remain open.

4C.1a runs Kestrel and Vite on separate HTTPS loopback ports. Each run creates a private CA and separate
server certificates. Chromium loads that CA as a trust anchor in its disposable profile. Vite uses a dedicated
Node HTTPS agent that trusts the run CA for API requests. Both clients still check hostnames. The runner
isolates the API's Data Protection key directory and checks the disposable database separately from liveness.
This configuration is specific to the test runner. Deployment TLS and key management remain open.

### Administrator bootstrap and recovery

An authorized host operator runs the API executable in `bootstrap-admin` mode. It uses the existing Identity
managers and password hasher. A transaction inserts a singleton row in `identity."AdministratorBootstrap"`,
creates the user, and assigns the `Administrator` role. A second process waits on the singleton's unique key
until the first transaction commits or rolls back. The marker has no account foreign key, so it survives account
deletion. The role has no inventory permissions at this checkpoint.

For a forgotten password, temporary lockout, or later loss of MFA recovery material, the proposed procedure is
to verify the employee out of band, then have an authorized operator follow a reviewed recovery workflow.
Temporary lockout can also expire normally once 4C introduces enforcement. For offboarding, disable the account
and remove privileged assignments through the reviewed account lifecycle. Revoke sessions on recovery and
offboarding once 4C provides that capability. Do not remove the bootstrap marker or rerun initial provisioning
as a recovery step.

Before implementing recovery commands, name the dealership owner and backup approver, decide how host access
and sensitive recovery material are controlled, and review a procedure for loss of the last administrator.
If restoring a backup, preserve both Identity migrations and the bootstrap marker and check for stale account state.
A backup from before initialization has no marker. Keep the restored system isolated until an authorized operator
reconciles its security state. Privileged MFA enrollment and an audited recovery workflow remain pilot requirements.

## Proposed authorization and provenance

| Operation | Proposed server policy |
| --- | --- |
| Read permitted mappings/summaries, reconcile, create pending mappings, obtain diagnostics | Operator or Supervisor capability; run visibility still needs a decision |
| Verify a mapping | Supervisor capability AND authenticated actor differs from recorded creator |
| Obtain an approved Shopify inventory CSV | Supervisor capability; inventory approval rules still apply |
| Manage staff/accounts/role assignments | Administrator capability |

No self-verification is proposed initially. The creator must be assigned from the authenticated server context, never a
client-supplied user ID. Milestone 5 needs creator/provenance persistence to enforce this, before the broader audit work
in Milestone 6. A single staff member cannot satisfy a two-person requirement; staffing and recovery need review.
Administrator does not provisionally bypass inventory safeguards or the no-self-verification rule. Whether Administrator
inherits business capabilities or needs an explicit Supervisor assignment remains unresolved.

The current detailed response embeds `approvedInventoryExport.csv`. Hiding the download button would leave the file
available to an Operator through the API. Enforce the export policy on every response variant that could return it,
including the existing detailed JSON path. Coordinate any JSON contract change; preserve the inventory CSV contract.
Diagnostics and approved imports remain distinct. This policy controls server-issued exports, not copying visible data
or modifying a file after downloading it. Endpoint shape and issuance storage are not selected by this document.

## Auditability and shared-state consistency

Propose stable actor identifiers for new mapping creation/verification and reconciliation activity, plus a small durable
record of security-sensitive actions. Operational logs need correlation, outcome, counts, duration, and redaction;
they are not a durable audit trail. Record export generation/issuance accurately, without claiming browser receipt or
Shopify import. Full historical item snapshots remain later roadmap work.

Review additive migrations separately. Preserve existing mapping IDs, verification states, quantities, and timestamps.
Legacy actors are unknown; do not fabricate a verifier or silently reset trusted mappings. How legacy records can be
reviewed under the no-self-verification policy is unresolved. Define account deactivation, foreign-key behavior, audit
retention/access, and failure handling; account removal must not cascade-delete inventory mappings or evidence.
Successful mapping mutations and required audit/revision changes should be transactionally consistent.

The React provider's version is local to one context. Propose a server-backed mapping revision updated with mapping
mutations. Before export issuance, recheck account/policy, access to the run, source identity, and mapping consistency.
Use a consistent snapshot or guarded transaction and reject changes detected during generation. A separate revision
check followed by downloading old embedded CSV has a race. Decide the actual consistency mechanism before coding it.
An exported offline file cannot be revoked, and changes after issuance cannot be prevented by browser invalidation.

## Export issuance options: decision deferred

| Option | Benefits | Security, storage, and workflow costs |
| --- | --- | --- |
| Re-upload original CSV files and recompute on issuance | Avoids a retained inventory snapshot; reuses real import/matching/export safeguards | Extra transfer/CPU and repeated file selection; prove which reviewed inputs are being used with server-derived provenance. Changed inputs or mapping revisions need fresh review, not a silently different download. |
| Retain a temporary server-side snapshot | Supervisor can review the same inputs/result without another upload | Sensitive inventory retention; requires ownership/access checks, expiry, size limits, cleanup on failure/restart, protected storage, and revision checks. Choose memory vs disk/database and recovery behavior explicitly. |

Neither option is selected. Both must derive approval on the server, deny Operator access to approved CSV content,
preserve exact variant/location/current/new fields, and reject stale/unauthorized issuance. Never accept client-provided
approved quantities as authority. A client-supplied hash alone is not trusted provenance. Review source-binding, review
confirmation, run sharing, retention, encryption/access control, concurrency, and measured cost before choosing.
Persisting full uploads or detailed history is not implied by proposing a revision or an audit record.

## Deployment and unresolved decisions

Propose a single application instance for one dealership, built React assets and API under one HTTPS origin, with
PostgreSQL private. Keep development Vite separate from the eventual pilot runtime. Choose direct hosting or an approved
private reverse proxy, certificate ownership, trusted forwarded headers/hosts, firewall rules, service identity, secrets,
Data Protection key storage, and backup/restore procedures before changing listeners. No public/cloud rollout is approved.
Extend existing CI; any deployment promotion needs a reviewed target and separate authorization.

The v0.4.0 development branch uses SDK `10.0.405` with same-feature-band patch roll-forward. Both shared
frameworks must resolve to stable .NET 10 patches at or above `10.0.16`. CI checks the built API's framework
resolution after the build. A deployment host needs its own patched runtime verification. Review Microsoft
security releases and raise the SDK and runtime floors together when a new advisory requires it.
[Microsoft .NET 10.0.16 release](https://github.com/dotnet/dotnet/releases/tag/v10.0.405)

| Decision | Status / required review |
| --- | --- |
| Identity provider | Local ASP.NET Core Identity approved. Google SSO deferred. |
| Operator/Supervisor/Administrator capabilities | Provisional; approve inheritance, provisioning, disablement and least-privilege administration |
| Supervisor-only exports and no self-verification | Provisional supplied constraints; resolve staffing, unknown legacy creators, and exception/recovery process without a hidden bypass |
| Sessions and CSRF | Configurable idle and absolute limits, server-side revocation, and ASP.NET Core antiforgery are approved directions. Review token delivery, key persistence, and restore/logout behavior. |
| Run visibility and export source binding | Unresolved; decide shared vs private runs and who can review another operator's input |
| Re-upload vs temporary snapshots | Unresolved; review both options above before implementing issuance or storage |
| Schema | Separate Identity context, schema, and history approved. Actor attribution, audit, mapping revisions, legacy data treatment, and retention remain open. |
| Pilot topology and operational owners | Provisional single dealership/no public exposure; exact private target, TLS, backups and deployment approvals unresolved |
| Performance budgets | Unresolved; agree product/supplier/mapping counts, concurrency, latency and memory limits before a performance gate |

Milestones 4–7 require the relevant decisions to be approved before their implementation. General staff provisioning and recovery commands require separate review.

References: [Identity for browser APIs](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/identity-api-authorization?view=aspnetcore-10.0),
[antiforgery](https://learn.microsoft.com/en-us/aspnet/core/security/anti-request-forgery?view=aspnetcore-10.0),
[authorization policies](https://learn.microsoft.com/en-us/aspnet/core/security/authorization/policies?view=aspnetcore-10.0),
and [Data Protection](https://learn.microsoft.com/en-us/aspnet/core/security/data-protection/configuration/overview?view=aspnetcore-10.0).
