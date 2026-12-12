import {apiGet, requestJson} from "./client";

import type {
    SkuMapping,
    CreateSkuMappingRequest,
} from "../types/skuMapping";

export async function getSkuMappings(): Promise<SkuMapping[]> {
    return apiGet<SkuMapping[]>("/api/sku-mappings");
}

export async function getSkuMapping(
    id: string
): Promise<SkuMapping> {
    return apiGet<SkuMapping>(`/api/sku-mappings/${encodeURIComponent(id)}`);
}

export async function createSkuMapping(
    request: CreateSkuMappingRequest
): Promise<SkuMapping> {
    return requestJson<SkuMapping>("/api/sku-mappings", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
        },
        body: JSON.stringify(request),
    });
}

export async function verifySkuMapping(
    id: string
): Promise<SkuMapping> {
    return requestJson<SkuMapping>(
        `/api/sku-mappings/${encodeURIComponent(id)}/verify`,
        {
            method: "PATCH",
            headers: {
                Accept: "application/json",
            },
        }
    );
}
