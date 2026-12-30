import {useLayoutEffect, useRef, useState, type FormEvent} from "react";
import {ArrowRight, Eye, EyeOff} from "lucide-react";
import {useAuth} from "../../hooks/useAuth";
import ApiErrorNotice from "../../components/ApiErrorNotice";
import type {AuthState} from "./AuthController";

type FormState = Extract<AuthState, {kind: "anonymous" | "signingIn"}>;

function Retry({seconds, onChange}: {seconds: number; onChange: (time: number) => void}) {
    const [until] = useState(() => performance.now() + seconds * 1000);
    const [left, setLeft] = useState(seconds);
    useLayoutEffect(() => {
        onChange(until);
        const tick = () => {
            const value = Math.max(0, Math.ceil((until - performance.now()) / 1000));
            setLeft(value);
            if (!value) { clearInterval(timer); onChange(0); }
        };
        const timer = setInterval(tick, 250);
        document.addEventListener("visibilitychange", tick);
        window.addEventListener("focus", tick);
        return () => {
            clearInterval(timer);
            document.removeEventListener("visibilitychange", tick);
            window.removeEventListener("focus", tick);
        };
    }, [until, onChange]);
    return <>
        <span aria-hidden="true">{left ? `Try again in ${left} s.` : ""}</span>
        <span role="status" className="sr-only">{left ? `Wait ${seconds} seconds before trying again.` : "You can try again now."}</span>
    </>;
}

export default function SignInForm({state}: {state: FormState}) {
    const {login} = useAuth();
    const user = useRef<HTMLInputElement>(null);
    const password = useRef<HTMLInputElement>(null);
    const [visible, reveal] = useState(false);
    const [until, setUntil] = useState(0);
    const locked = useRef(false);
    const pending = state.kind === "signingIn";
    const invalid = !pending && state.loginFailure === "credentials";
    const limited = !pending && state.loginFailure === "limited";
    const delay = limited ? state.retryAfterSeconds : undefined;

    useLayoutEffect(() => {
        if (invalid) password.current?.focus();
        else if (!pending && !state.error && matchMedia("(pointer:fine)").matches) user.current?.focus();
    }, [state, invalid, pending]);

    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (pending || locked.current || performance.now() < until || !user.current || !password.current) return;
        locked.current = true;
        const credentials = {username: user.current.value, password: password.current.value};
        password.current.value = "";
        reveal(false);
        setUntil(0);
        void login(credentials).finally(() => { locked.current = false; });
    }

    return <form onSubmit={submit} aria-busy={pending} method="post">
        <h1>Sign in</h1>
        <p>Use your DealerSync staff account.</p>
        {!pending && state.error && <div className="auth-notice" key={state.generation}>
            <ApiErrorNotice error={state.error}/>
            {invalid && <p>Check your username and password, then try again.</p>}
            {limited && !delay && <p>Wait a moment before trying again.</p>}
        </div>}
        <label htmlFor="staff-user">Username</label>
        <input id="staff-user" ref={user} name="username" autoComplete="username" autoCapitalize="none"
               required maxLength={256} spellCheck={false} readOnly={pending} aria-invalid={invalid}/>
        <label htmlFor="staff-password">Password</label>
        <div className="auth-password">
            <input id="staff-password" name="password" ref={password} autoComplete="current-password"
                   type={visible ? "text" : "password"} required maxLength={256} readOnly={pending}
                   aria-invalid={invalid}/>
            <button type="button" aria-label={visible ? "Hide password" : "Show password"}
                    onClick={() => reveal(!visible)}>{visible ? <EyeOff size={18}/> : <Eye size={18}/>}</button>
        </div>
        <button className="auth-action" aria-busy={pending} aria-disabled={pending || until > 0}>
            {pending ? "Signing in" : "Sign in"} <ArrowRight size={17}/>
        </button>
        {delay && <Retry key={state.generation} seconds={delay} onChange={setUntil}/>}
    </form>;
}
