import ApiErrorNotice from "../../components/ApiErrorNotice";
import {getApiErrorDisplay, type ApiErrorDisplay} from "../../api/client";
import {useLayoutEffect, useRef, useState} from "react";
import {useReconciliation} from "../../hooks/useReconciliation";
import {FileSpreadsheet, Upload} from "lucide-react";
import {runReconciliation} from "../../api/reconciliation";
import {Download} from "lucide-react";
import {useVerifiedDownload} from "./useVerifiedDownload";
import {useAuth} from "../../hooks/useAuth";
import {usePageActive} from "../../hooks/usePageActive";
import ReconciliationResultsTable from "./ReconciliationResultsTable";


export default function ReconciliationPage() {
    const [lightspeedFile, setLightspeedFile] = useState<File | null>(null);
    const [shopifyFile, setShopifyFile] = useState<File | null>(null);
    const [error, setError] = useState<string | ApiErrorDisplay | null>(null);
    const [isSubmitting, setIsSubmitting] = useState(false);

    const {request: send} = useAuth();
    const pageActive = usePageActive();
    const {download, checking, failure} = useVerifiedDownload();
    const {result, setResult, getResultVersion, workspace, blocked, uncertain} = useReconciliation();
    const request = useRef<AbortController | null>(null);
    useLayoutEffect(() => () => {
        const owned = request.current;
        request.current = null;
        owned?.abort();
    }, []);

    const validateFile = (file: File): boolean => {
        const maxSize = 10 * 1024 * 1024;

        if (!file.name.toLowerCase().endsWith(".csv")) {
            setError("Please select a CSV file.");
            return false;
        }

        if (file.size === 0) {
            setError("The selected file is empty.");
            return false;
        }

        if (file.size > maxSize) {
            setError("CSV files must be smaller than 10 MB.");
            return false;
        }

        setError(null);
        return true;
    };

    const handleFileChange = (
        file: File | undefined,
        type: "lightspeed" | "shopify"
    ) => {
        if (!file) return;

        setResult(null);
        setError(null);

        if (!validateFile(file)) {
            if (type === "lightspeed") {
                setLightspeedFile(null);
            } else {
                setShopifyFile(null);
            }
            return;
        }

        if (type === "lightspeed") {
            setLightspeedFile(file);
        } else {
            setShopifyFile(file);
        }
    };

    const handleReconciliation = async () => {
        if (!pageActive() || !lightspeedFile || !shopifyFile || request.current || workspace.read().uncertain || isSubmitting) {
            return;
        }

        setIsSubmitting(true);
        setError(null);
        setResult(null);

        const version = getResultVersion();
        const revision = workspace.read().revision;
        const controller = new AbortController();
        request.current = controller;
        const active = () => request.current === controller && !controller.signal.aborted &&
            pageActive();
        try {
            const response = await runReconciliation(
                send,
                lightspeedFile,
                shopifyFile,
                controller.signal,
            );

            if (active()) {
                if (version === getResultVersion() && revision === workspace.read().revision && !workspace.read().pending) setResult(response);
                else setError("Reconciliation inputs or mappings changed. Run reconciliation again.");
            }
        } catch (err) {
            if (err instanceof Error && err.name === "AbortError") return;
            if (!active() || version !== getResultVersion() || revision !== workspace.read().revision ||
                workspace.read().pending) return;
            setError(
                getApiErrorDisplay(err, "Unable to reconcile inventory. Try again.")
            );
        } finally {
            if (active()) {
                request.current = null;
                setIsSubmitting(false);
            }
        }
    };

    return (
        <div className="mx-auto max-w-7xl space-y-8">
            <section>
                <h2 className="text-xl font-semibold text-slate-900 dark:text-white">
                    Inventory Reconciliation
                </h2>

                <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
                    Upload your Lightspeed and Shopify inventory exports
                    to compare quantities and identify discrepancies.
                </p>
            </section>

            <div className="grid gap-6 md:grid-cols-2">
                {[
                    {
                        title: "Lightspeed Inventory",
                        description: "Upload your Lightspeed EVO 505 report.",
                        type: "lightspeed" as const,
                        file: lightspeedFile,
                    },
                    {
                        title: "Shopify Inventory",
                        description: "Upload your Shopify inventory export.",
                        type: "shopify" as const,
                        file: shopifyFile,
                    },
                ].map((item) => (
                    <div
                        key={item.type}
                        className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
                    >
                        <div className="mb-4 flex items-center gap-3">
                            <FileSpreadsheet
                                size={24}
                                className="text-blue-600"
                            />

                            <div>
                                <h3 className="font-semibold text-slate-900 dark:text-white">
                                    {item.title}
                                </h3>

                                <p className="text-sm text-slate-500 dark:text-slate-400">
                                    {item.description}
                                </p>
                            </div>
                        </div>

                        <label
                            className="flex min-h-40 cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-slate-300 p-6 text-center transition-colors hover:border-blue-500 dark:border-slate-700 dark:hover:border-blue-500">
                            <Upload
                                size={28}
                                className="mb-3 text-slate-400"
                            />

                            <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
                                {item.file
                                    ? item.file.name
                                    : "Click to select a CSV file"}
                            </span>

                            <span className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                                CSV files up to 10 MB
                            </span>

                            <input
                                type="file"
                                accept=".csv,text/csv"
                                disabled={blocked || checking || isSubmitting}
                                className="sr-only"
                                onChange={(event) => {
                                    handleFileChange(
                                        event.target.files?.[0],
                                        item.type
                                    );
                                    event.target.value = "";
                                }}
                            />
                        </label>
                    </div>
                ))}
            </div>

            {blocked && <p role="status">{uncertain
                ? "A mapping change is uncertain. Refresh SKU Mappings to confirm it, then run reconciliation again."
                : "Waiting for a mapping change to finish."}</p>}
            {failure && <ApiErrorNotice error={failure}/>}
            {checking && <p role="status">Verifying your session before download…</p>}
            {error && (
                <ApiErrorNotice error={error}/>
            )}

            <div className="flex justify-end">
                <button
                    type="button"
                    onClick={() => void handleReconciliation()}
                    disabled={
                        uncertain || !lightspeedFile ||
                        !shopifyFile ||
                        isSubmitting
                    }
                    className="rounded-lg bg-blue-600 px-6 py-3 text-sm font-semibold text-white
                    transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">
                    {isSubmitting
                        ? "Running Reconciliation..."
                        : "Run Reconciliation"}
                </button>
            </div>
            {result && (
                <section
                    className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
                    <div className="mb-6">
                        <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                            Reconciliation Results
                        </h2>

                        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                            Inventory comparison completed successfully.
                        </p>
                    </div>

                    <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
                        <div>
                            <p className="text-sm text-slate-500 dark:text-slate-400">
                                Shopify Coverage
                            </p>

                            <p className="mt-2 text-3xl font-semibold text-slate-900 dark:text-white">
                                {result.summary.shopifyCoverage.toFixed(1)}%
                            </p>
                        </div>

                        <div>
                            <p className="text-sm text-slate-500 dark:text-slate-400">
                                Matched Products
                            </p>

                            <p className="mt-2 text-3xl font-semibold text-slate-900 dark:text-white">
                                {(
                                    result.summary.exactMatches +
                                    result.summary.verifiedMatches +
                                    result.summary.normalizedMatches
                                ).toLocaleString()}
                            </p>
                        </div>

                        <div>
                            <p className="text-sm text-slate-500 dark:text-slate-400">
                                Unmatched Products
                            </p>

                            <p className="mt-2 text-3xl font-semibold text-amber-600 dark:text-amber-400">
                                {result.summary.unmatched.toLocaleString()}
                            </p>
                        </div>

                        <div>
                            <p className="text-sm text-slate-500 dark:text-slate-400">
                                Eligible Updates
                            </p>

                            <p className="mt-2 text-3xl font-semibold text-blue-600 dark:text-blue-400">
                                {result.summary.inventoryUpdatesGenerated.toLocaleString()}
                            </p>
                        </div>
                    </div>

                    <p className="mt-6 text-sm text-slate-500 dark:text-slate-400">
                        {result.matches.length.toLocaleString()} inventory records
                        included in the reconciliation results.
                    </p>

                    <div
                        className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 pt-5 dark:border-slate-800">
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                            Diagnostics report only. Not for Shopify inventory import.
                        </p>

                        <button
                            type="button"
                            onClick={() => void download(false)}
                            disabled={blocked || checking || isSubmitting}
                            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                            <Download size={17}/>
                            Download Diagnostics CSV
                        </button>
                    </div>
                    <div className="mt-6 space-y-3 border-t border-slate-200 pt-5 dark:border-slate-700">
                        <h3 className="font-semibold text-slate-900 dark:text-white">Approved Shopify inventory updates</h3>
                        <p className="text-sm text-slate-500 dark:text-slate-400">
                            Download all backend-approved updates from this run, regardless of table filters.
                            Review the file before importing it in Shopify. Original current stock is retained for import validation.
                        </p>
                        {result.approvedInventoryExport.error && (
                            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
                                {result.approvedInventoryExport.error} No partial update file was generated.
                            </p>
                        )}
                        {result.approvedInventoryExport.updateCount === 0 && (
                            <p className="text-sm text-slate-500 dark:text-slate-400">No inventory updates were approved.</p>
                        )}
                        <button type="button" onClick={() => void download(true)}
                            disabled={blocked || checking || isSubmitting || !result.approvedInventoryExport.csv}
                            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">
                            <Download size={17}/>
                            Download Approved Shopify CSV
                        </button>
                    </div>
                </section>
            )}
            {result && (
                <ReconciliationResultsTable matches={result.matches}/>
            )}
        </div>
    );
}
