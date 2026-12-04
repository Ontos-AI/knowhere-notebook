import "server-only"

import { and, asc, eq, isNotNull, isNull, lte } from "drizzle-orm"
import { Effect } from "effect"
import { databaseRuntime } from "@/domains/workspace/database-runtime"
import { DbClient } from "@/infrastructure/db"
import { officialProjectImports, officialProjects, sourceParseResults, sources, workspaces, type Source, type Workspace } from "@/infrastructure/db/schema"
import type { officialProjectDirectory } from "./directory"

type ProjectKey = (typeof officialProjectDirectory.keys)[number]
type PublishedSource = { readonly source: Source; readonly revisionKey: string }
type PublishedProject = { readonly workspace: Workspace; readonly sources: readonly PublishedSource[] }

async function findPublishedProject(key: ProjectKey): Promise<PublishedProject | null> {
  return databaseRuntime.runPromise(Effect.gen(function* () {
    const db = yield* DbClient
    const [project] = yield* Effect.promise(() => db.select({ workspace: workspaces, publishedAt: officialProjects.publishedAt })
      .from(officialProjects)
      .innerJoin(workspaces, eq(workspaces.id, officialProjects.workspaceId))
      .where(and(eq(officialProjects.key, key), isNotNull(officialProjects.publishedAt), isNull(workspaces.userId)))
      .limit(1))
    if (!project?.publishedAt) return null
    const publishedAt: Date = project.publishedAt

    const rows = yield* Effect.promise(() => db.select({ source: sources, revisionKey: sourceParseResults.revisionKey })
      .from(officialProjectImports)
      .innerJoin(sources, eq(sources.id, officialProjectImports.sourceId))
      .innerJoin(sourceParseResults, eq(sourceParseResults.sourceId, sources.id))
      .where(and(
        eq(officialProjectImports.projectKey, key),
        eq(sources.workspaceId, project.workspace.id),
        eq(sources.status, "ready"),
        isNull(sources.deletedAt),
        isNotNull(sources.knowhereDocumentId),
        eq(sourceParseResults.syncStatus, "completed"),
        isNotNull(sourceParseResults.revisionKey),
        lte(sourceParseResults.updatedAt, publishedAt),
      ))
      .orderBy(asc(sources.title), asc(sources.id)))

    return {
      workspace: project.workspace,
      sources: rows.flatMap((row): PublishedSource[] => row.revisionKey ? [{ source: row.source, revisionKey: row.revisionKey }] : []),
    }
  }))
}

export const officialProjectRepository = { findPublishedProject } as const
