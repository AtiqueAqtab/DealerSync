import {AuthTransport, sameSessionSnapshot, type LoginCredentials, type SessionStatus} from "../../api/auth";
import {ApiError, getApiErrorDisplay, type ApiErrorDisplay} from "../../api/client";

type Recovery = "session" | "login" | "logout";
export type AuthState =
    | {kind: "checking"; generation: number}
    | {kind: "anonymous"; generation: number; error?: ApiErrorDisplay; loginFailure?: "credentials" | "limited"; retryAfterSeconds?: number}
    | {kind: "signingIn"; generation: number}
    | {kind: "authenticated"; generation: number; session: SessionStatus}
    | {kind: "signingOut"; generation: number}
    | {kind: "unavailable"; generation: number; recovery: Recovery; error: ApiErrorDisplay; session?: SessionStatus};

function isCode(error: unknown, status: number, code: string): error is ApiError {
    return error instanceof ApiError && error.status === status && error.code === code;
}

function safeError(error: unknown): ApiErrorDisplay {
    return getApiErrorDisplay(error, "DealerSync could not verify your session. Try again.");
}

/** Owns one tab's state. Mutations are serialized and never automatically replayed. */
export class AuthController {
    private state: AuthState = {kind: "checking", generation: 0};
    private readonly listeners = new Set<() => void>();
    private pending?: Promise<void>;
    private verification?: Promise<boolean>;
    // Keep the last confirmed comparison target private while a status read is unavailable.
    private expectedSession?: SessionStatus;
    private active = false;
    private readonly transport: AuthTransport;

    constructor(transport: AuthTransport) {
        this.transport = transport;
    }

    getSnapshot = (): AuthState => this.state;

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    };

    private publish(state: AuthState): void {
        this.state = state;
        for (const listener of this.listeners) listener();
    }

    private begin(kind: "checking" | "signingIn" | "signingOut"): number {
        this.verification = undefined;
        this.expectedSession = undefined;
        this.transport.invalidate();
        const generation = this.state.generation + 1;
        this.publish({kind, generation});
        return generation;
    }

    private current(generation: number): boolean {
        return this.active && this.state.generation === generation;
    }

    // The explicit lifecycle also supports React StrictMode's setup/cleanup/setup sequence.
    start = (): Promise<void> => {
        if (this.active) return this.pending ?? Promise.resolve();
        this.active = true;
        return this.checkSession();
    };

    stop = (): void => {
        this.active = false;
        this.verification = undefined;
        this.expectedSession = undefined;
        this.transport.invalidate();
        this.pending = undefined;
        this.publish({kind: "checking", generation: this.state.generation + 1});
    };

    private run(work: () => Promise<void>): Promise<void> {
        if (!this.active) return Promise.resolve();
        if (this.pending) return this.pending;
        // Install the guard before work can notify subscribers or start a request.
        let finish!: () => void;
        let fail!: (error: unknown) => void;
        const pending = new Promise<void>((resolve, reject) => {
            finish = resolve;
            fail = reject;
        });
        this.pending = pending;
        void work().then(() => {
            if (this.pending === pending) this.pending = undefined;
            finish();
        }, error => {
            if (this.pending === pending) this.pending = undefined;
            fail(error);
        });
        return pending;
    }

    checkSession = (): Promise<void> => this.run(async () => {
        const before = this.state;
        const recovery = before.kind === "unavailable" ? before.recovery : "session";
        const expected = before.kind === "authenticated" ? before.session : this.expectedSession;
        const generation = this.begin("checking");
        await this.confirm(generation, recovery, before.kind === "unavailable" ? before.error : undefined, expected);
    });

    private requireDecision(generation: number, session: SessionStatus): void {
        this.publish({kind: "unavailable", generation, recovery: "login", session,
            error: {message: "The active session changed. Confirm the account before continuing."}});
    }

    private async confirm(generation: number, recovery: Recovery, previousError?: ApiErrorDisplay,
        expected?: SessionStatus): Promise<void> {
        let session: SessionStatus;
        try {
            session = await this.transport.readSession();
        } catch (error) {
            if (!this.current(generation)) return;
            if (isCode(error, 401, "authentication_required")) {
                this.publish({kind: "anonymous", generation,
                    error: recovery === "login" ? previousError : undefined});
            } else {
                this.expectedSession = expected;
                this.publish({kind: "unavailable", generation, recovery, error: previousError ?? safeError(error)});
            }
            return;
        }
        if (!this.current(generation)) return;
        if (expected && !sameSessionSnapshot(expected, session)) {
            this.requireDecision(generation, session);
            return;
        }
        if (recovery === "logout" || recovery === "login") {
            this.publish({kind: "unavailable", generation, recovery, session,
                error: previousError ?? {message: "Confirm how you want to continue with the active session."}});
            return;
        }
        try {
            await this.transport.tokenForRequest();
            if (this.current(generation)) this.publish({kind: "authenticated", generation, session});
        } catch (error) {
            if (this.current(generation)) {
                this.expectedSession = session;
                this.publish({kind: "unavailable", generation, recovery: "session", error: safeError(error)});
            }
        }
    }

    login = (credentials: LoginCredentials): Promise<void> => {
        if (this.pending) return this.pending;
        if (this.state.kind !== "anonymous") return Promise.resolve();
        return this.run(async () => {
            const generation = this.begin("signingIn");
            try {
                const issued = await this.transport.login(credentials);
                if (this.current(generation)) await this.confirm(generation, "session", undefined, issued);
            } catch (error) {
                if (!this.current(generation)) return;
                if (isCode(error, 400, "csrf_invalid")) {
                    this.transport.invalidate();
                    await this.confirm(generation, "login", safeError(error));
                    return;
                }
                if (error instanceof ApiError && (error.code === "invalid_credentials" ||
                    error.code === "login_rate_limited" ||
                    (error.kind === "http" && [400, 413, 415].includes(error.status)))) {
                    this.publish({kind: "anonymous", generation, error: safeError(error),
                        loginFailure: isCode(error, 401, "invalid_credentials") ? "credentials" :
                            isCode(error, 429, "login_rate_limited") ? "limited" : undefined,
                        retryAfterSeconds: error.retryAfterSeconds});
                    return;
                }
                // The cookie may have changed despite a lost, malformed, or conflicting response.
                await this.confirm(generation, "login", safeError(error));
            }
        });
    };

    logout = (): Promise<void> => {
        if (this.pending) return this.pending;
        const state = this.state;
        if (state.kind !== "authenticated" && !(state.kind === "unavailable" && state.session)) {
            return Promise.resolve();
        }
        return this.run(async () => {
            const generation = this.begin("signingOut");
            try {
                // Recheck the cookie before targeting the active session.
                const session = await this.transport.readSession();
                if (!this.current(generation)) return;
                if (!state.session || !sameSessionSnapshot(state.session, session)) {
                    this.publish({kind: "unavailable", generation, recovery: "logout", session,
                        error: {message: "The active account changed. Confirm sign-out for this account."}});
                    return;
                }
                await this.transport.logout();
                if (this.current(generation)) this.publish({kind: "anonymous", generation});
            } catch (error) {
                if (this.current(generation)) {
                    await this.confirm(generation, "logout", {
                        ...safeError(error), message: "Sign-out could not be confirmed. Check your session and try again.",
                    });
                }
            }
        });
    };

    continueSession = (): Promise<void> => this.run(async () => {
        if (this.state.kind !== "unavailable" || this.state.recovery !== "login" || !this.state.session) return;
        const presented = this.state.session;
        const generation = this.begin("checking");
        await this.confirm(generation, "session", undefined, presented);
    });

    // A passive read shares work only with other passive reads. Logout takes precedence
    // through begin(), even if the old read ignores cancellation and finishes much later.
    isAuthenticatedGeneration = (generation: number): boolean =>
        this.current(generation) && this.state.kind === "authenticated";

    verifyForDownload = async (generation: number): Promise<boolean> => {
        const before = this.state;
        if (before.kind !== "authenticated" || !this.isAuthenticatedGeneration(generation)) return false;
        const matched = await this.verifyProtectedSession(before);
        return matched && this.isAuthenticatedGeneration(generation);
    };

    private verifyProtectedSession(before: Extract<AuthState, {kind: "authenticated"}>): Promise<boolean> {
        if (this.verification) return this.verification;
        const pending = this.verifySnapshot(before).finally(() => {
            if (this.verification === pending) this.verification = undefined;
        });
        this.verification = pending;
        return pending;
    }

    private async verifySnapshot(before: Extract<AuthState, {kind: "authenticated"}>): Promise<boolean> {
        let session: SessionStatus;
        try {
            session = await this.transport.readSession();
        } catch (error) {
            if (!this.current(before.generation)) return false;
            const generation = this.begin("checking");
            if (isCode(error, 401, "authentication_required")) {
                this.publish({kind: "anonymous", generation});
            } else {
                this.expectedSession = before.session;
                this.publish({kind: "unavailable", generation, recovery: "session", error: safeError(error)});
            }
            return false;
        }
        if (!this.current(before.generation)) return false;
        if (!sameSessionSnapshot(before.session, session)) {
            this.requireDecision(this.begin("checking"), session);
            return false;
        }
        this.publish({...before, session});
        return true;
    }

    request = async <T>(
        path: string, options: RequestInit = {}, decode?: (body: unknown) => T, expectedStatus = 200,
    ): Promise<T> => {
        const before = this.state;
        if (!this.active || before.kind !== "authenticated") {
            throw new ApiError(401, "Authentication is required to complete this request.", "http", {code: "authentication_required"});
        }
        try {
            const result = await this.transport.request<T>(path, options, decode, expectedStatus);
            if (!this.current(before.generation)) throw new DOMException("Authentication changed.", "AbortError");
            return result;
        } catch (error) {
            if (!this.current(before.generation)) throw new DOMException("Authentication changed.", "AbortError");
            if (isCode(error, 401, "authentication_required") || isCode(error, 400, "csrf_invalid")) {
                await this.checkSession();
            } else if (isCode(error, 503, "database_unavailable") ||
                (error instanceof ApiError && error.status === 401)) {
                await this.verifyProtectedSession(before);
            }
            throw error;
        }
    };
}
