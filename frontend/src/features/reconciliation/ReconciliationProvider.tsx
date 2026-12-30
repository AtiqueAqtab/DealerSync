import {useState, useSyncExternalStore, type ReactNode} from "react";
import {ReconciliationContext} from "./ReconciliationContext";
import {createWorkspace} from "./resultState";

export default function ReconciliationProvider({children}: {children: ReactNode}) {
    const [workspace] = useState(createWorkspace);
    const {result, pending, uncertain} = useSyncExternalStore(workspace.subscribe, workspace.read);

    return (
        <ReconciliationContext.Provider value={{
            workspace, result, pending, blocked: pending || uncertain, uncertain,
            setResult: workspace.setResult,
            getResultVersion: workspace.getResultVersion,
        }}>
            {children}
        </ReconciliationContext.Provider>
    );
}
