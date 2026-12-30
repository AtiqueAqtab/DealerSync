import type {AuthController} from "../features/auth/AuthController";
import type {ReconciliationRun} from "../types/reconciliation";

import type {
    ReconciliationDetailedResponse,
} from "../types/reconciliation";

export function getReconciliationHistory(
    send: AuthController["request"],
    signal?: AbortSignal,
): Promise<ReconciliationRun[]> {
    return send<ReconciliationRun[]>("/api/reconciliation/history", {signal});
}

export async function runReconciliation(
    send: AuthController["request"],
    lightspeedFile: File,
    shopifyFile: File,
    signal?: AbortSignal,
): Promise<ReconciliationDetailedResponse> {
    const formData = new FormData();

    formData.append("lightspeedFile", lightspeedFile);
    formData.append("shopifyFile", shopifyFile);

    return send<ReconciliationDetailedResponse>(
        "/api/reconciliation?detailed=true",
        {
            method: "POST",
            signal,
            // Preserve the upload request's existing browser Accept default.
            headers: {Accept: "*/*"},
            body: formData,
        }
    );
}
