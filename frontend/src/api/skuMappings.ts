import type {AuthController} from "../features/auth/AuthController";

import type {
    SkuMapping,
    CreateSkuMappingRequest,
} from "../types/skuMapping";

const guid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const utc = /^(\d{4}-\d\d-\d\d)T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,7})?Z$/;

function timestamp(value: unknown) {
    if (typeof value !== "string") return false;
    const parts = utc.exec(value);
    return !!parts && Number.isFinite(Date.parse(value)) &&
        new Date(value).toISOString().slice(0, 10) === parts[1];
}

function identifier(value: unknown) {
    return typeof value === "string" && value.length > 0 && value.length <= 255 && value.trim() === value;
}

export function isSkuMapping(value: unknown): value is SkuMapping {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const row = value as Partial<SkuMapping>;
    return typeof row.id === "string" && guid.test(row.id) && row.id !== "00000000-0000-0000-0000-000000000000" &&
        identifier(row.lightspeedPartNumber) && identifier(row.shopifySku) && typeof row.isVerified === "boolean" &&
        timestamp(row.createdAt) && timestamp(row.updatedAt);
}

function mapping(body: unknown, id?: string): SkuMapping {
    if (!isSkuMapping(body) || (id !== undefined && body.id !== id)) throw new Error("Invalid mapping identity");
    return body;
}

export function validateMappingList(body: unknown): SkuMapping[] | undefined {
    if (!Array.isArray(body)) return;
    const ids = new Set<string>();
    const parts = new Set<string>();
    for (const row of body) {
        if (!isSkuMapping(row)) return;
        const id = row.id.toLowerCase();
        if (ids.has(id) || parts.has(row.lightspeedPartNumber)) return;
        ids.add(id);
        parts.add(row.lightspeedPartNumber);
    }
    return body;
}

function list(body: unknown): SkuMapping[] {
    const rows = validateMappingList(body);
    if (!rows) throw new Error("Invalid or conflicting mapping list");
    return rows;
}

export async function getSkuMappings(
    send: AuthController["request"],
    signal?: AbortSignal,
): Promise<SkuMapping[]> {
    return send<SkuMapping[]>("/api/sku-mappings", {signal}, list);
}

export async function getSkuMapping(
    send: AuthController["request"],
    id: string,
    signal?: AbortSignal,
): Promise<SkuMapping> {
    return send<SkuMapping>(`/api/sku-mappings/${encodeURIComponent(id)}`, {signal}, body => mapping(body, id));
}

export async function createSkuMapping(
    send: AuthController["request"],
    request: CreateSkuMappingRequest,
    signal?: AbortSignal,
): Promise<SkuMapping> {
    return send<SkuMapping>("/api/sku-mappings", {
        method: "POST",
        signal,
        headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
        },
        body: JSON.stringify(request),
    }, body => {
        const row = mapping(body);
        if (row.isVerified || row.lightspeedPartNumber !== request.lightspeedPartNumber.trim() ||
            row.shopifySku !== request.shopifySku.trim()) throw new Error("Unexpected creation acknowledgement");
        return row;
    }, 201);
}

export async function verifySkuMapping(
    send: AuthController["request"],
    id: string,
    signal?: AbortSignal,
): Promise<SkuMapping> {
    return send<SkuMapping>(
        `/api/sku-mappings/${encodeURIComponent(id)}/verify`,
        {
            method: "PATCH",
            signal,
            headers: {
                Accept: "application/json",
            },
        },
        body => {
            const row = mapping(body, id);
            if (!row.isVerified) throw new Error("Unconfirmed verification");
            return row;
        },
    );
}
