const routes = new Set(["/", "/reconcile", "/inventory", "/mappings", "/history", "/settings"]);

export function returnPath(value: unknown) {
    return typeof value === "string" && routes.has(value) ? value : "/";
}
