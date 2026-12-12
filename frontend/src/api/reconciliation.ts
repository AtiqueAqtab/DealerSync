import {apiGet, requestJson} from "./client";
import type {ReconciliationRun} from "../types/reconciliation";

import type {
    ReconciliationDetailedResponse,
} from "../types/reconciliation";

export function getReconciliationHistory(): Promise<ReconciliationRun[]> {
    return apiGet<ReconciliationRun[]>("/api/reconciliation/history");
}

export async function runReconciliation(
    lightspeedFile: File,
    shopifyFile: File,
    signal?: AbortSignal,
): Promise<ReconciliationDetailedResponse> {
    const formData = new FormData();

    formData.append("lightspeedFile", lightspeedFile);
    formData.append("shopifyFile", shopifyFile);

    return requestJson<ReconciliationDetailedResponse>(
        "/api/reconciliation?detailed=true",
        {
            method: "POST",
            // Preserve the upload request's existing browser Accept default.
            headers: {Accept: "*/*"},
            body: formData,
            signal,
        }
    );
}
