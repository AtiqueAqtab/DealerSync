import {useCallback, useLayoutEffect, useRef} from "react";
import {useAuth} from "./useAuth";

// UI callbacks can outlive a route even when their workspace is still valid.
export function usePageActive() {
    const {state, isAuthenticatedGeneration} = useAuth();
    const mounted = useRef(false);
    useLayoutEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    return useCallback(() => mounted.current && isAuthenticatedGeneration(state.generation),
        [isAuthenticatedGeneration, state.generation]);
}
