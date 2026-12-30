import {isSkuMapping, validateMappingList} from "../../api/skuMappings";
import {ApiError} from "../../api/client";
import type {SkuMapping, CreateSkuMappingRequest} from "../../types/skuMapping";
import type {ReconciliationDetailedResponse} from "../../types/reconciliation";

type Change = CreateSkuMappingRequest & {id?: string};
type Outcome = "confirmed" | "rejected" | "uncertain";

export function matchesChange(change: Change, row: SkuMapping) {
    return isSkuMapping(row) && row.lightspeedPartNumber === change.lightspeedPartNumber &&
        row.shopifySku === change.shopifySku && (change.id === undefined ||
            (change.id === row.id && row.isVerified === true));
}

// Only endpoint branches that exit before persistence or reject the insert qualify.
export function rejectedWrite(error: unknown, operation: "create" | "verify") {
    if (!(error instanceof ApiError) || error.kind !== "http" || !error.correlatedEnvelope) return false;
    if (operation === "verify") return error.status === 404 && error.code === "mapping_not_found";
    return (error.status === 409 && error.code === "mapping_conflict") ||
        (error.status === 400 && (error.code === "mapping_identifiers_required" ||
            error.code === "mapping_identifier_too_long"));
}

// This store lives above the routes. Every guard reads the latest snapshot synchronously.
export function createWorkspace() {
    let snapshot = {result: null as ReconciliationDetailedResponse | null, version: 0,
        pending: false, uncertain: false, revision: 0, settlement: 0};
    const listeners = new Set<() => void>();
    const unresolved = new Set<Change>();
    let refreshCurrentPage: (() => void) | undefined;
    let readInFlight = false;

    function publish(next: Partial<typeof snapshot>) {
        snapshot = {...snapshot, ...next};
        listeners.forEach(listener => listener());
    }

    function setResult(result: typeof snapshot.result) {
        if (result && (snapshot.pending || snapshot.uncertain)) return;
        publish({result, version: snapshot.version + 1});
    }

    function beginChange(change: Change) {
        if (snapshot.pending) return null;
        const originalPage = refreshCurrentPage;
        publish({pending: true, revision: snapshot.revision + 1});
        let settled = false;
        return (outcome: Outcome) => {
            if (settled) return;
            settled = true;
            if (outcome === "uncertain") unresolved.add(change);
            // A lost response invalidates the old result in the same publication as settlement.
            const invalidation = outcome === "rejected" ? {} : {result: null, version: snapshot.version + 1};
            publish({
                ...invalidation, pending: false, uncertain: unresolved.size > 0,
                settlement: snapshot.settlement + 1, revision: snapshot.revision + 1,
            });
            // A remounted page may have finished its first GET before this response.
            if (refreshCurrentPage && (refreshCurrentPage !== originalPage || outcome !== "uncertain" || readInFlight)) {
                refreshCurrentPage();
            }
        };
    }

    function observeMappings(rows: SkuMapping[], revision: number) {
        if (snapshot.pending || snapshot.revision !== revision || !unresolved.size) return;
        // One complete post-settlement snapshot must account for every unresolved operation.
        // Never accumulate partial evidence across unrelated refreshes.
        const valid = validateMappingList(rows);
        if (!valid || !Array.from(unresolved).every(change => valid.some(row => matchesChange(change, row)))) return;
        unresolved.clear();
        publish({uncertain: false, revision: revision + 1});
    }

    return {
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        read: () => snapshot,
        markReading(value: boolean) { readInFlight = value; },
        watchMappingPage(refresh: () => void) {
            refreshCurrentPage = refresh;
            return () => { if (refreshCurrentPage === refresh) refreshCurrentPage = undefined; };
        },
        hasMappingPage: () => !!refreshCurrentPage,
        canDeliver(captured: typeof snapshot) {
            return !!captured.result && snapshot.result === captured.result && snapshot.version === captured.version &&
                snapshot.revision === captured.revision && !snapshot.pending && !snapshot.uncertain;
        },
        setResult,
        getResultVersion: () => snapshot.version,
        beginChange,
        observeMappings,
    };
}

export type Workspace = ReturnType<typeof createWorkspace>;
