import {type ReactNode} from "react";
import {Navigate, useLocation} from "react-router";
import {useAuth} from "../../hooks/useAuth";
import AuthScreens from "./AuthScreens";
import {returnPath} from "./returnPath";
import "./auth.css";

export default function AuthBoundary({children}: {children: ReactNode}) {
    const {state} = useAuth();
    const {pathname, state: navigation} = useLocation();
    if ((state.kind === "signingOut" || (state.kind === "unavailable" && state.session)) &&
        (pathname !== "/login" || navigation?.from)) return <Navigate replace to="/login"/>;

    if (state.kind === "authenticated") {
        if (pathname === "/login") return <Navigate replace to={returnPath(navigation?.from)}/>;
        if (returnPath(pathname) !== pathname) return <Navigate replace to="/"/>;
        return children;
    }
    if (state.kind === "anonymous" && pathname !== "/login") {
        return <Navigate replace to="/login" state={{from: returnPath(pathname)}}/>;
    }
    return <AuthScreens state={state}/>;
}
