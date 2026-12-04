import { connection } from "next/server"
import { WorkspaceShell } from "@/components/workspace-shell"
import { loadWorkspaceShellInitialState } from "@/domains/workspace/initial-state"
import { effectOperation } from "@/lib/effect-operation"
import { summarizeUnknownError } from "@/lib/format-log-value"
import { logger } from "@/lib/logger"

export async function HomeContent() {
  await connection()
  const initialState = await loadWorkspaceInitialState()
  return (
    <>
      {initialState.demoCatalogUnavailable && (
        <p role="status" className="bg-muted px-4 py-2 text-sm text-muted-foreground">
          Sample documents are temporarily unavailable.
        </p>
      )}
      <WorkspaceShell {...initialState} />
    </>
  )
}

async function loadWorkspaceInitialState(): ReturnType<
  typeof loadWorkspaceShellInitialState
> {
  try {
    return await loadWorkspaceShellInitialState()
  } catch (error) {
    logger.error("workspace: initial state failed", {
      error: summarizeUnknownError(error),
    })
    throw effectOperation.createBoundaryError(
      "Workspace initial state failed",
      error,
    )
  }
}
