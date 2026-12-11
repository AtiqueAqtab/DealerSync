import {getApiErrorDisplay, type ApiErrorDisplay} from "../api/client";
import {useCallback, useEffect, useState} from "react";

import {getSkuMappings} from "../api/skuMappings";

import type {SkuMapping} from "../types/skuMapping";

export function useSkuMappings() {
    const [mappings, setMappings] = useState<SkuMapping[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | ApiErrorDisplay | null>(null);

    const refreshMappings = useCallback(async () => {
        setLoading(true);
        setError(null);

        try {
            const data = await getSkuMappings();
            setMappings(data);
        } catch (err) {
            if (err instanceof Error && err.name === "AbortError") return;
            setError(
                getApiErrorDisplay(err, "Unable to load SKU mappings. Refresh and try again.")
            );
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        let cancelled = false;

        async function loadMappings() {
            try {
                const data = await getSkuMappings();

                if (!cancelled) {
                    setMappings(data);
                    setError(null);
                }
            } catch (err) {
                if (err instanceof Error && err.name === "AbortError") return;
                if (!cancelled) {
                    setError(
                        getApiErrorDisplay(err, "Unable to load SKU mappings. Refresh and try again.")
                    );
                }
            } finally {
                if (!cancelled) {
                    setLoading(false);
                }
            }
        }

        void loadMappings();

        return () => {
            cancelled = true;
        };
    }, []);

    const updateMapping = useCallback((updated: SkuMapping) => {
        setMappings((current) => current.map((mapping) =>
            mapping.id === updated.id ? updated : mapping
        ));
    }, []);

    return {
        updateMapping,
        mappings,
        loading,
        error,
        refreshMappings,
    };
}