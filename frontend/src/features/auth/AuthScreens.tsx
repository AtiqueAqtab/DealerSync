import {useEffect, useRef} from "react";
import {Boxes, Moon, Sun} from "lucide-react";
import ApiErrorNotice from "../../components/ApiErrorNotice";
import {useTheme} from "../../hooks/useTheme";
import {useAuth} from "../../hooks/useAuth";
import type {AuthState} from "./AuthController";
import SignInForm from "./SignInForm";

type PublicState = Exclude<AuthState, {kind: "authenticated"}>;

function Recovery({state}: {state: Extract<PublicState, {kind: "unavailable"}>}) {
    const {logout, checkSession, continueSession} = useAuth();
    const account = state.session && <bdi>{state.session.username}</bdi>;
    const signingOut = state.recovery === "logout";
    const decision = state.recovery === "login" && state.session;
    return <>
        <h1 tabIndex={-1}>{signingOut ? "Sign-out not confirmed" :
            decision ? "Confirm the active account" : "Session could not be verified"}</h1>
        <div className="auth-notice"><ApiErrorNotice error={state.error}/></div>
        {signingOut ? <>
            <p>{account ? <>{account} may still be signed in on this device.</> : "A session may still be active."}</p>
            {account && <button className="auth-action" onClick={logout}>Sign out of {account}</button>}
            <button className="auth-action secondary" onClick={checkSession}>Check session status</button>
        </> : decision ? <>
            <p>Choose how you want to continue.</p>
            <button className="auth-action" onClick={continueSession}>Continue as {account}</button>
            <button className="auth-action secondary" onClick={logout}>Sign out of {account}</button>
        </> : <>
            {state.recovery === "login" && <p>Your sign-in will not be retried automatically.</p>}
            <button className="auth-action" onClick={checkSession}>Try again</button>
        </>}
    </>;
}

export default function AuthScreens({state}: {state: PublicState}) {
    const {theme, toggleTheme} = useTheme();
    const panel = useRef<HTMLDivElement>(null);
    const form = state.kind === "anonymous" || state.kind === "signingIn";
    useEffect(() => {
        if (!form) panel.current?.querySelector("h1")?.focus();
    }, [form, state.generation]);

    return <main className="ds-auth ds-frame">
        <div className="ds-main">
            <div className="ds-brand"><Boxes aria-hidden="true"/> DealerSync
                <button type="button" onClick={toggleTheme}
                    aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}>
                    {theme === "light" ? <Moon size={18}/> : <Sun size={18}/>}
                </button>
            </div>
            <div className="ds-panel" ref={panel} key={form ? "form" : state.generation}>
                {form ? <SignInForm state={state}/> : state.kind === "unavailable" ? <Recovery state={state}/> :
                    <div role="status" className={state.kind === "checking" ? "ds-check" : ""}>
                        <h1 tabIndex={-1}>{state.kind === "checking" ? "Checking your session" : "Signing out"}</h1>
                        <p>{state.kind === "checking" ? "Confirming with DealerSync." : "Waiting for DealerSync to confirm."}</p>
                        <div className="ds-progress" aria-hidden="true"/>
                    </div>}
            </div>
        </div>
        <div className="ds-art" aria-hidden="true">
            <svg viewBox="0 0 600 350" fill="none">
                <path d="M0 40 C270 40 210 175 400 175 H600"/>
                <path d="M0 310 C270 310 210 175 400 175 H600"/>
                <circle cx="400" cy="175" r="5" fill="currentColor"/>
                <text x="0" y="27">Lightspeed EVO</text><text x="0" y="297">Shopify</text>
                <text x="600" y="162" textAnchor="end">Reconciled</text>
            </svg>
            <p>Lightspeed and Shopify, reconciled.</p>
        </div>
    </main>;
}
