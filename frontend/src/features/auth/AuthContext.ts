import {createContext} from "react";
import type {AuthController, AuthState} from "./AuthController";

export interface AuthContextValue {
    state: AuthState;
    checkSession: AuthController["checkSession"];
    login: AuthController["login"];
    logout: AuthController["logout"];
    continueSession: AuthController["continueSession"];
    request: AuthController["request"];
}

export const AuthContext = createContext<AuthContextValue | undefined>(undefined);
