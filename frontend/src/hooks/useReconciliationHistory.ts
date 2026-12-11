import {getApiErrorDisplay, type ApiErrorDisplay} from "../api/client";
import {useEffect, useState} from "react";
import {getReconciliationHistory} from "../api/reconciliation";
import type {ReconciliationRun} from "../types/reconciliation";

interface ReconciliationHistoryState {
    runs: ReconciliationRun[];
    loading: boolean;
    error: string | ApiErrorDisplay | null;
}

export function useReconciliationHistory(): ReconciliationHistoryState {
    const [runs, setRuns] = useState<ReconciliationRun[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | ApiErrorDisplay | null>(null);

    useEffect(() => {
        const controller = new AbortController();

        async function loadHistory() {
            try {
                setLoading(true);

                const data = await getReconciliationHistory();

                if (!controller.signal.aborted) {
                    setRuns(data);
                    setError(null);
                }
            } catch (err) {
                if (err instanceof Error && err.name === "AbortError") return;
                if (!controller.signal.aborted) {
                    setError(getApiErrorDisplay(err, "Unable to load reconciliation history. Reopen the dashboard to try again."));
                }
            } finally {
                if (!controller.signal.aborted) {
                    setLoading(false);
                }
            }
        }

        void loadHistory();

        return () => controller.abort();
    }, []);

    return {runs, loading, error};
}