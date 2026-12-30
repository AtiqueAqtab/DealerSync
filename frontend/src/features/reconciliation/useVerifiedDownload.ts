import {useLayoutEffect, useRef, useState} from "react";
import {useAuth} from "../../hooks/useAuth";
import {useReconciliation} from "../../hooks/useReconciliation";
import {createDiagnosticsCsv} from "../../lib/csvExport";

function deliver(csv: string, filename: string, current: () => boolean) {
    const link = document.createElement("a");
    const url = URL.createObjectURL(new Blob(["\uFEFF", csv], {type: "text/csv;charset=utf-8"}));
    try {
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        if (current()) link.click();
    } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
}

export function useVerifiedDownload() {
    const {state, verifyForDownload, isAuthenticatedGeneration} = useAuth();
    const {workspace, result} = useReconciliation();
    const owner = useRef<symbol | null>(null);
    const [checking, setChecking] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);
    useLayoutEffect(() => () => { owner.current = null; }, []);

    async function download(approved: boolean) {
        const before = workspace.read();
        if (!result || result !== before.result || before.pending || before.uncertain || owner.current ||
            !isAuthenticatedGeneration(state.generation) || (approved && !result.approvedInventoryExport.csv)) return;
        const operation = Symbol();
        owner.current = operation;
        setChecking(true);
        setFailure(null);

        function current() {
            return owner.current === operation && isAuthenticatedGeneration(state.generation) &&
                workspace.canDeliver(before);
        }

        try {
            if (!await verifyForDownload(state.generation) || !current()) return;
            if (approved) {
                if (result.approvedInventoryExport.csv) {
                    deliver(result.approvedInventoryExport.csv, "dealersync_approved_shopify_inventory.csv", current);
                }
            } else {
                deliver(createDiagnosticsCsv(result.matches), "dealersync_diagnostics.csv", current);
            }
        } catch {
            if (current()) setFailure("Could not download this file. Check your session and try again.");
        } finally {
            if (owner.current === operation) {
                owner.current = null;
                setChecking(false);
            }
        }
    }
    return {download, checking, failure};
}
