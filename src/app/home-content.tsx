import { connection } from "next/server"
import { WorkspaceShell } from "@/components/workspace-shell"
import { loadWorkspaceShellInitialState } from "@/domains/workspace/initial-state"
import { effectOperation } from "@/lib/effect-operation"
import { summarizeUnknownError } from "@/lib/format-log-value"
import { logger } from "@/lib/logger"
import { isOfficialProjectRolloutEnabled } from "@/domains/projects/is-official-project-rollout-enabled"

export async function HomeContent() {
  await connection()
  const initialState = await loadWorkspaceInitialState()
  const showOfficialProjects: boolean = isOfficialProjectRolloutEnabled()
  return (
    <WorkspaceShell
      {...initialState}
      showOfficialProjects={showOfficialProjects}
      statusMessage={!showOfficialProjects && initialState.demoCatalogUnavailable ? "Sample documents are temporarily unavailable." : undefined}
    />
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
