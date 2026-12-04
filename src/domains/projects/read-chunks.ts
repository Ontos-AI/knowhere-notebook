import "server-only"

import { readAllSourceChunks, readSourceChunkPage } from "@/domains/chunks/read"
import { resolveChunkConnectionTargets } from "@/domains/chunks"
import { makeKnowhereClientWithParsedStorage } from "@/integrations/knowhere"
import { logger } from "@/lib/logger"
import { routeResult } from "@/lib/route-result"
import type { LoadSourceChunksInput } from "@/domains/sources/route-types"
import { officialProjectDirectory } from "./directory"
import { isOfficialProjectRolloutEnabled } from "./is-official-project-rollout-enabled"
import { officialProjectRepository } from "./repository"

export async function readOfficialProjectChunks(
  reference: NonNullable<ReturnType<typeof officialProjectDirectory.parseOfficialSourceId>>,
  input: LoadSourceChunksInput,
) {
  const { projectKey, sourceId } = reference
  if (!isOfficialProjectRolloutEnabled()) return routeResult.error(404, "Source not found.")
  try {
    const project = await officialProjectRepository.findPublishedProject(projectKey)
    const entry = project?.sources.find(({ source }) => source.id === sourceId)
    if (!project || !entry?.source.knowhereDocumentId) return routeResult.error(404, "Source not found.")

    const { workspace } = project
    const { pageParams } = input
    if ((pageParams.namespace && pageParams.namespace !== workspace.namespace) ||
        (pageParams.jobResultId && pageParams.jobResultId !== entry.revisionKey)) {
      return routeResult.error(404, "This source revision is unavailable.")
    }

    const apiKey: string | undefined = process.env.NOTEBOOK_OFFICIAL_PROJECTS_API_KEY
    if (!apiKey) throw new Error("Official project storage is not configured.")
    const resources = makeKnowhereClientWithParsedStorage(apiKey, { workspaceId: workspace.id })
    const readInput = {
      ...resources,
      source: {
        documentId: entry.source.knowhereDocumentId,
        title: entry.source.title,
        namespace: workspace.namespace,
        revisionKey: entry.revisionKey,
      },
    }
    if (input.shouldLoadAll) {
      const chunks = await readAllSourceChunks({ ...readInput, chunkType: pageParams.chunkType })
      return routeResult.ok({ chunks: resolveChunkConnectionTargets(chunks) })
    }

    const page = await readSourceChunkPage({ ...readInput, params: pageParams })
    return routeResult.ok(page)
  } catch {
    logger.warn("official project: source read failed", { projectKey, sourceId })
    return routeResult.error(503, "This source is temporarily unavailable.")
  }
}
