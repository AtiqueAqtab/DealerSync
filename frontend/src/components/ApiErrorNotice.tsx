import {useId} from "react";
import type {ApiErrorDisplay} from "../api/client";

export default function ApiErrorNotice({error}: {error: string | ApiErrorDisplay}) {
    const id = useId();
    const message = typeof error === "string" ? error : error.message;
    const reference = typeof error === "string" ? undefined : error.correlationId;
    return (
        <div className="space-y-2 text-sm text-red-600 dark:text-red-400">
            <p role="alert" aria-describedby={reference ? `${id}-hint` : undefined}>{message}</p>
            {reference && (
                <div>
                    <label htmlFor={id} className="block">Error reference</label>
                    <input id={id} type="text" readOnly value={reference} size={32}
                           onFocus={(event) => event.currentTarget.select()}
                           className="max-w-full rounded border border-slate-300 bg-transparent p-1 font-mono dark:border-slate-700"/>
                    <p id={`${id}-hint`} className="text-slate-500 dark:text-slate-400">
                        Select and copy this reference when reporting the issue.
                    </p>
                </div>
            )}
        </div>
    );
}
