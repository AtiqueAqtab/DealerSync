import {useAuth} from "./useAuth";
import {useReconciliation} from "./useReconciliation";
import {usePageActive} from "./usePageActive";
import {getApiErrorDisplay, type ApiErrorDisplay} from "../api/client";
import {useCallback, useLayoutEffect, useRef, useState} from "react";

import {getSkuMappings} from "../api/skuMappings";

import type {SkuMapping} from "../types/skuMapping";

export function useSkuMappings() {
    const [mappings, setMappings] = useState<SkuMapping[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | ApiErrorDisplay | null>(null);

    const {request} = useAuth();
    const {workspace} = useReconciliation();
    const active = usePageActive();
    const latest = useRef<AbortController | null>(null);

    const refreshMappings = useCallback(async () => {
        if (!active()) return;
        latest.current?.abort();
        const controller = new AbortController();
        latest.current = controller;
        const {revision, settlement} = workspace.read();
        const owner = () => active() && !controller.signal.aborted && latest.current === controller;
        const current = () => owner() && settlement === workspace.read().settlement;
        workspace.markReading(true);
        setLoading(true);
        setError(null);
        try {
            const rows = await getSkuMappings(request, controller.signal);
            if (!current()) return;
            workspace.observeMappings(rows, revision);
            setMappings(rows);
        } catch (err) {
            if (current() && !(err instanceof Error && err.name === "AbortError")) {
                setError(getApiErrorDisplay(err, "Unable to load SKU mappings. Refresh and try again."));
            }
        } finally {
            if (current()) {
                workspace.markReading(false);
                setLoading(false);
            }
        }
    }, [active, request, workspace]);

    useLayoutEffect(() => {
        // Defer the initial read until StrictMode has completed its setup/cleanup cycle.
        const detach = workspace.watchMappingPage(() => void refreshMappings());
        let cancelled = false;
        queueMicrotask(() => { if (!cancelled) void refreshMappings(); });
        return () => {
            cancelled = true;
            detach();
            workspace.markReading(false);
            const read = latest.current;
            latest.current = null;
            read?.abort();
        };
    }, [refreshMappings, workspace]);

    return {
        mappings,
        loading,
        error,
        refreshMappings,
    };
}