import {usePageActive} from "./usePageActive";
import {useAuth} from "./useAuth";
import {getApiErrorDisplay, type ApiErrorDisplay} from "../api/client";
import {useLayoutEffect, useState} from "react";
import {getReconciliationHistory} from "../api/reconciliation";
import type {ReconciliationRun} from "../types/reconciliation";

interface ReconciliationHistoryState {
    runs: ReconciliationRun[];
    loading: boolean;
    error: string | ApiErrorDisplay | null;
}

export function useReconciliationHistory(): ReconciliationHistoryState {
    const {request} = useAuth();
    const active = usePageActive();
    const [runs, setRuns] = useState<ReconciliationRun[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | ApiErrorDisplay | null>(null);

    useLayoutEffect(() => {
        const controller = new AbortController();
        const current = () => active() && !controller.signal.aborted;

        async function loadHistory() {
            try {
                setLoading(true);

                const data = await getReconciliationHistory(request, controller.signal);

                if (current()) {
                    setRuns(data);
                    setError(null);
                }
            } catch (err) {
                if (err instanceof Error && err.name === "AbortError") return;
                if (current()) {
                    setError(getApiErrorDisplay(err, "Unable to load reconciliation history. Reopen the dashboard to try again."));
                }
            } finally {
                if (current()) {
                    setLoading(false);
                }
            }
        }

        void loadHistory();

        return () => controller.abort();
    }, [active, request]);

    return {runs, loading, error};
}