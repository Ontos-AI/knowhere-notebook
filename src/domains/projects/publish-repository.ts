import "server-only"

import { and, eq, isNull, lt, or, sql } from "drizzle-orm"
import { Effect } from "effect"
import { databaseRuntime } from "@/domains/workspace/database-runtime"
import { DbClient } from "@/infrastructure/db"
import { officialProjectImports, officialProjects, sourceParseResults, sources, workspaces, type Source, type Workspace } from "@/infrastructure/db/schema"
import type { SourceBlobUploadInput } from "@/domains/sources/blob-upload"
import { officialProjectDirectory } from "./directory"

type ProjectKey = (typeof officialProjectDirectory.keys)[number]
type PreparedImport = { readonly kind: "owned" | "existing"; readonly source: Source; readonly workspace: Workspace }
type ImportConflict = { readonly kind: "conflict"; readonly message: string }

const CLAIM_TTL_MS = 10 * 60_000

async function prepareImport(input: {
  readonly key: ProjectKey
  readonly hipoSourceId: string
  readonly sha256: string
  readonly upload: SourceBlobUploadInput
}): Promise<PreparedImport | ImportConflict> {
  return databaseRuntime.runPromise(Effect.gen(function* () {
    const db = yield* DbClient
    const namespace: string = `notebook-official-${input.key}`
    const sourceId: string = crypto.randomUUID()

    yield* Effect.promise(() => db.execute(sql`
      insert into ${workspaces} (namespace) values (${namespace})
      on conflict (namespace) do nothing
    `))
    const [workspace] = yield* Effect.promise(() => db.select().from(workspaces)
      .where(and(eq(workspaces.namespace, namespace), isNull(workspaces.userId))).limit(1))
    if (!workspace) return { kind: "conflict", message: "The official workspace is unavailable." } as const

    yield* Effect.promise(() => db.insert(officialProjects).values({ key: input.key, workspaceId: workspace.id }).onConflictDoNothing())
    const [project] = yield* Effect.promise(() => db.select().from(officialProjects)
      .where(and(eq(officialProjects.key, input.key), eq(officialProjects.workspaceId, workspace.id))).limit(1))
    if (!project) return { kind: "conflict", message: "The official project is unavailable." } as const

    yield* Effect.promise(() => db.execute(sql`
      with reservation as (
        insert into ${officialProjectImports} (project_key, hipo_source_id, sha256, source_id)
        select ${input.key}, ${input.hipoSourceId}, ${input.sha256}, ${sourceId}::uuid
        where exists (select 1 from ${officialProjects} where key = ${input.key} and published_at is null)
        on conflict (project_key, hipo_source_id) do nothing
        returning source_id
      )
      insert into ${sources} (id, workspace_id, title, mime_type, size_bytes, status, original_blob_pathname, original_blob_url)
      select source_id, ${workspace.id}::uuid, ${input.upload.fileName}, ${input.upload.mimeType}, ${input.upload.sizeBytes}, 'uploading', ${input.upload.pathname}, ${input.upload.url}
      from reservation
    `))

    const [entry] = yield* Effect.promise(() => db.select({ source: sources, sha256: officialProjectImports.sha256 })
      .from(officialProjectImports)
      .innerJoin(sources, eq(sources.id, officialProjectImports.sourceId))
      .where(and(eq(officialProjectImports.projectKey, input.key), eq(officialProjectImports.hipoSourceId, input.hipoSourceId),
        eq(sources.workspaceId, workspace.id), isNull(sources.deletedAt))).limit(1))
    if (!entry || entry.sha256 !== input.sha256) {
      return { kind: "conflict", message: "The project is published or the Hipo source already has a different checksum." } as const
    }
    if (entry.source.id === sourceId) return { kind: "owned", source: entry.source, workspace } as const
    if (project.publishedAt || (entry.source.status !== "failed" && entry.source.status !== "uploading")) {
      return { kind: "existing", source: entry.source, workspace } as const
    }

    const staleBefore: Date = new Date(Date.now() - CLAIM_TTL_MS)
    const [retry] = yield* Effect.promise(() => db.update(sources)
      .set({ status: "uploading", failureReason: null, failureStage: null, updatedAt: sql`now()` })
      .where(and(eq(sources.id, entry.source.id), isNull(sources.deletedAt),
        or(eq(sources.status, "failed"), and(eq(sources.status, "uploading"), lt(sources.updatedAt, staleBefore)))))
      .returning())
    return retry ? { kind: "owned", source: retry, workspace } as const : { kind: "existing", source: entry.source, workspace } as const
  }))
}

async function publishProjects(): Promise<boolean> {
  return databaseRuntime.runPromise(Effect.gen(function* () {
    const db = yield* DbClient
    const [result] = yield* Effect.promise(() => db.select({ count: sql<number>`count(*)::integer` })
      .from(officialProjects).where(sql`${officialProjects.publishedAt} is not null`))
    if (result?.count === officialProjectDirectory.keys.length) return true
    const [research, financial] = officialProjectDirectory.keys
    const rows = yield* Effect.promise(() => db.update(officialProjects).set({ publishedAt: sql`now()` })
      .where(sql`${officialProjects.key} in (${research}, ${financial}) and (
        select count(*) from (
          select imports.project_key from ${officialProjectImports} as imports
          join ${officialProjects} as project on project.key = imports.project_key
          join ${workspaces} as workspace on workspace.id = project.workspace_id and workspace.user_id is null
          left join ${sources} as source on source.id = imports.source_id and source.workspace_id = workspace.id
          left join ${sourceParseResults} as parsed on parsed.source_id = source.id
          where imports.project_key in (${research}, ${financial})
          group by imports.project_key
          having count(*) = case when imports.project_key = ${research} then ${officialProjectDirectory.projects.research.sourceCount}::integer else ${officialProjectDirectory.projects.financial.sourceCount}::integer end
          and count(*) filter (where source.deleted_at is null and source.status = 'ready' and source.knowhere_document_id is not null
            and source.original_blob_url is not null and parsed.sync_status = 'completed' and parsed.revision_key is not null) = count(*)
        ) as ready_projects
      ) = ${officialProjectDirectory.keys.length}`)
      .returning({ key: officialProjects.key }))
    return rows.length === officialProjectDirectory.keys.length
  }))
}

const getParseResult = (sourceId: string) => databaseRuntime.runPromise(Effect.gen(function* () {
  const db = yield* DbClient
  const [result] = yield* Effect.promise(() => db.select({ syncStatus: sourceParseResults.syncStatus, revisionKey: sourceParseResults.revisionKey })
    .from(sourceParseResults).where(eq(sourceParseResults.sourceId, sourceId)).limit(1))
  return result ?? null
}))

export const officialProjectPublishRepository = { prepareImport, publishProjects, getParseResult } as const
