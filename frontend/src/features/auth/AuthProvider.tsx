import {useEffect, useState, useSyncExternalStore, type ReactNode} from "react";
import {AuthTransport} from "../../api/auth";
import {AuthController} from "./AuthController";
import {AuthContext} from "./AuthContext";

export default function AuthProvider({children}: {children: ReactNode}) {
    const [controller] = useState(() => new AuthController(new AuthTransport(window.location.origin)));
    const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);

    useEffect(() => {
        void controller.start();
        return controller.stop;
    }, [controller]);

    return (
        <AuthContext.Provider value={{
            state,
            checkSession: controller.checkSession,
            login: controller.login,
            logout: controller.logout,
            continueSession: controller.continueSession,
            isAuthenticatedGeneration: controller.isAuthenticatedGeneration,
            verifyForDownload: controller.verifyForDownload,
            request: controller.request,
        }}>
            {children}
        </AuthContext.Provider>
    );
}
