import {useEffect, useId, useRef, useState} from "react";
import {ChevronDown, LogOut} from "lucide-react";
import {useAuth} from "../../hooks/useAuth";

export default function AccountMenu() {
    const {state, logout} = useAuth();
    const [open, setOpen] = useState(false);
    const id = useId();
    const trigger = useRef<HTMLButtonElement>(null);
    const group = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!open) return;
        function dismiss(event: PointerEvent) {
            const target = event.target;
            if (!(target instanceof Element) || group.current?.contains(target)) return;
            setOpen(false);
            // Preserve the new focus when the pointer deliberately targets a control.
            if (!target.closest("button,a,input,textarea,select,[tabindex]:not([tabindex='-1'])")) {
                event.preventDefault();
                trigger.current?.focus({preventScroll: true});
            }
        }
        document.addEventListener("pointerdown", dismiss);
        return () => document.removeEventListener("pointerdown", dismiss);
    }, [open]);
    if (state.kind !== "authenticated") return null;
    const {username, absoluteExpiresAt} = state.session;
    const date = new Date(absoluteExpiresAt);
    const deadline = new Intl.DateTimeFormat(undefined, {dateStyle: "medium", timeStyle: "short"}).format(date);
    return <div className="ds-auth ds-account" ref={group}
        onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
        onKeyDown={event => {
            if (event.key === "Escape" && open) {
                setOpen(false);
                trigger.current?.focus();
            }
        }}>
        <button type="button" ref={trigger} aria-label={`Account: ${username}`} aria-expanded={open}
                aria-controls={id} onClick={() => setOpen(value => !value)}>
            <span className="ds-avatar" aria-hidden="true">{Array.from(username)[0]}</span>
            <bdi>{username}</bdi><ChevronDown size={16}/>
        </button>
        <div id={id} role="group" aria-label="Account details" hidden={!open}>
            <span>Signed in as</span>
            <strong><bdi>{username}</bdi></strong>
            <p>Session expires no later than <time dateTime={absoluteExpiresAt}>{deadline}</time>, or sooner after inactivity.</p>
            <button type="button" className="auth-action secondary" onClick={logout}><LogOut size={16}/>Sign out</button>
        </div>
    </div>;
}
