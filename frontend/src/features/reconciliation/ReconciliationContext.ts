import type {Workspace} from "./resultState";
import {createContext} from "react";

import type {
    ReconciliationDetailedResponse,
} from "../../types/reconciliation";

export interface ReconciliationContextValue {
    workspace: Workspace;
    blocked: boolean;
    pending: boolean;
    uncertain: boolean;
    result: ReconciliationDetailedResponse | null;
    setResult: (result: ReconciliationDetailedResponse | null) => void;
    getResultVersion: () => number;
}

export const ReconciliationContext =
    createContext<ReconciliationContextValue | undefined>(undefined);
