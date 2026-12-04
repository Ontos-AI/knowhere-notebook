import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Drizzle schema for Knowhere Notebook.
 *
 * Persistence rule:
 *   - Postgres stores only metadata, status, Knowhere IDs, and chat
 *     threads/messages.
 *   - It does NOT store file bytes or chunk copies in Postgres. Original
 *     uploads and parsed-source snapshots live in Blob storage; retrieval
 *     stays upstream in Knowhere.
 *
 * Soft delete:
 *   - Every user-visible resource has a nullable `deleted_at` timestamp.
 *   - Reads filter on `deleted_at IS NULL` by default (see helpers in
 *     src/lib/workspace.ts).
 *   - Hard delete is reserved for retention sweeps and admin paths.
 *
 * Portability rule:
 *   - Stay on portable Postgres. No Neon-only syntax, no pgvector, no
 *     extensions beyond `pgcrypto` (used implicitly by defaultRandom).
 *   - Migrating to AWS Aurora Postgres is a DATABASE_URL swap.
 */

/**
 * Each Dashboard user has one personal workspace. System-owned official projects
 * use workspaces without a Dashboard user id.
 *
 * `namespace` is the Knowhere namespace this workspace's sources all live
 * in. It is derived once from the workspace id and never mutated.
 */
export const workspaces = pgTable(
  "workspaces",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").unique(),
    namespace: text("namespace").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("workspaces_user_id_idx").on(t.userId)],
);

export type Workspace = typeof workspaces.$inferSelect;
export type NewWorkspace = typeof workspaces.$inferInsert;

export const officialProjects = pgTable("official_projects", {
  key: text("key").primaryKey(),
  workspaceId: uuid("workspace_id").notNull().unique().references(() => workspaces.id),
  publishedAt: timestamp("published_at", { withTimezone: true }),
});

/**
 * Notebook-owned folder tree for organizing workspace sources.
 *
 * Folders are an optional path used by the sidebar and by chat retrieval
 * scope. Knowhere never sees folder rows; retrieval converts a folder
 * (and its descendants) into document IDs.
 *
 * `parent_id` is null at the workspace root. Rename/move do not rewrite
 * a materialized path string — readers walk the adjacency list.
 */
export const folders = pgTable(
  "folders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id").references((): AnyPgColumn => folders.id, {
      onDelete: "restrict",
    }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    index("folders_workspace_parent_idx").on(t.workspaceId, t.parentId),
    uniqueIndex("folders_workspace_parent_name_idx")
      .on(t.workspaceId, t.parentId, t.name)
      .where(sql`deleted_at IS NULL AND parent_id IS NOT NULL`),
    uniqueIndex("folders_workspace_root_name_idx")
      .on(t.workspaceId, t.name)
      .where(sql`deleted_at IS NULL AND parent_id IS NULL`),
  ],
);

export type Folder = typeof folders.$inferSelect;
export type NewFolder = typeof folders.$inferInsert;

/**
 * One row per user-uploaded source. The row is the Notebook-owned record
 * of a Knowhere parse + index job; the actual chunks / file bytes live
 * upstream in Knowhere, not here.
 *
 * Fields:
 *   - `title`        — original file name as provided by the browser
 *   - `mime_type`    — the browser-reported content type (informational)
 *   - `size_bytes`   — original upload size (for display + quota)
 *   - `status`       — lifecycle: uploading | parsing | ready | failed
 *   - `failure_reason` — human-readable error text when status=failed
 *   - `failure_stage`  — which stage failed: parse | storage_sync; drives
 *                        whether a retry reparses or only resumes storage sync
 *   - `knowhere_job_id`      — set once the parse job is created
 *   - `knowhere_document_id` — set when parsing completes; used to import
 *                              parsed snapshots and to exclude a source from a
 *                              retrieval query
 *   - `original_blob_*` — public Blob pointer for the original upload preview
 *                         and download path
 *   - `staged_blob_*`   — legacy temporary Blob staging pointer retained for
 *                         older rows during the PR #28 transition
 *   - `demo_key`    — canonical demo source identifier when this row is a
 *                     materialized API-owned demo copy
 *   - `chunk_count`  — Knowhere document total written when parse completes
 *                      (or when a demo is materialized); homepage reads this
 *                      locally and does not refetch chunks for the sidebar
 *   - `folder_id`    — optional Notebook folder; null means the source sits
 *                      at the workspace root. Demo, Official Library, and
 *                      remote rows stay unfiled in v1.
 *   - `deleted_at`   — soft delete timestamp; reads filter it out
 *
 * Indexes:
 *   - `(workspace_id, created_at DESC)` partial on `deleted_at IS NULL`
 *     for the sidebar list, which is by far the hot read path.
 *   - `(workspace_id, status)` for quick "still parsing" reconcile sweeps.
 */
export const sources = pgTable(
  "sources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    status: text("status").notNull(),
    failureReason: text("failure_reason"),
    failureStage: text("failure_stage"),
    knowhereJobId: text("knowhere_job_id"),
    knowhereDocumentId: text("knowhere_document_id"),
    stagedBlobPathname: text("staged_blob_pathname"),
    stagedBlobUrl: text("staged_blob_url"),
    originalBlobPathname: text("original_blob_pathname"),
    originalBlobUrl: text("original_blob_url"),
    demoKey: text("demo_key"),
    chunkCount: integer("chunk_count"),
    folderId: uuid("folder_id").references(() => folders.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    index("sources_workspace_created_idx")
      .on(t.workspaceId, t.createdAt.desc())
      .where(sql`deleted_at IS NULL`),
    index("sources_workspace_status_idx").on(t.workspaceId, t.status),
    uniqueIndex("sources_workspace_demo_key_idx").on(t.workspaceId, t.demoKey),
    uniqueIndex("sources_workspace_document_idx")
      .on(t.workspaceId, t.knowhereDocumentId)
      .where(sql`knowhere_document_id IS NOT NULL AND deleted_at IS NULL`),
    index("sources_workspace_folder_idx")
      .on(t.workspaceId, t.folderId)
      .where(sql`deleted_at IS NULL`),
  ],
);

export type Source = typeof sources.$inferSelect;
export type NewSource = typeof sources.$inferInsert;

export const officialProjectImports = pgTable("official_project_imports", {
  projectKey: text("project_key").notNull().references(() => officialProjects.key),
  hipoSourceId: text("hipo_source_id").notNull(),
  sha256: text("sha256").notNull(),
  sourceId: uuid("source_id").unique().references(() => sources.id),
}, (table) => [uniqueIndex("official_project_imports_identity_idx").on(table.projectKey, table.hipoSourceId)]);

/**
 * User presentation state for canonical demo sources before they are copied
 * into a real workspace source.
 */
export const demoSourceVisibilities = pgTable(
  "demo_source_visibilities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    demoSourceId: text("demo_source_id").notNull(),
    hiddenAt: timestamp("hidden_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("demo_source_visibilities_workspace_source_idx").on(
      t.workspaceId,
      t.demoSourceId,
    ),
    index("demo_source_visibilities_workspace_idx").on(t.workspaceId),
  ],
);

export type DemoSourceVisibility = typeof demoSourceVisibilities.$inferSelect;
export type NewDemoSourceVisibility = typeof demoSourceVisibilities.$inferInsert;

/**
 * Notebook-owned parse-result artifact index for one source.
 *
 * Blob is the Notebook-owned read model for parsed chunks after source
 * reconciliation completes. The parsed snapshot itself (manifest, chunk pages,
 * assets, and resumable sync progress) lives in Vercel Blob under
 * `workspaces/{ws}/parsed-documents/{documentId}/{revisionKey}/...`, managed by
 * the SDK `ParsedDocumentStorage`. This row records:
 *   - `revision_key`  — current parsed revision (jobResultId ?? jobId); the
 *                       storage fast-path key passed into SDK reads
 *   - `sync_status`   — pending | running | completed | failed for the
 *                       background/parse-time storage sync
 *   - `sync_error`    — last storage-sync error detail when sync_status=failed
 *   - `result_blob_url` / `snapshot_manifest_*` — legacy columns retained for
 *                       rows written by the pre-migration manifest format
 *   - `asset_urls`    — legacy file-path-to-public-URL map for older rows
 */
export const sourceParseResults = pgTable(
  "source_parse_results",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" })
      .unique(),
    resultBlobUrl: text("result_blob_url"),
    snapshotManifestUrl: text("snapshot_manifest_url"),
    snapshotManifestKey: text("snapshot_manifest_key"),
    revisionKey: text("revision_key"),
    syncStatus: text("sync_status"),
    syncError: text("sync_error"),
    assetUrls: jsonb("asset_urls")
      .$type<Readonly<Record<string, string>>>()
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("source_parse_results_source_id_idx").on(t.sourceId)],
);

export type SourceParseResult = typeof sourceParseResults.$inferSelect;
export type NewSourceParseResult = typeof sourceParseResults.$inferInsert;

/**
 * Durable active-work leases for Notebook-owned parsed-document Blob sync.
 *
 * The sync workers acquire one row before calling the Knowhere SDK's
 * Vercel-Blob mirror. Active rows (`released_at IS NULL`) are counted globally,
 * per workspace, and per document so Vercel can scale route invocations without
 * allowing one user or one document to consume all sync capacity. Expired rows
 * are released during the next acquire attempt; normal workers release in a
 * `finally` block after their bounded sync segment exits.
 */
export const parsedDocumentSyncLeases = pgTable(
  "parsed_document_sync_leases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    documentId: text("document_id").notNull(),
    revisionKey: text("revision_key"),
    leaseToken: text("lease_token").notNull(),
    acquiredAt: timestamp("acquired_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releaseReason: text("release_reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("parsed_document_sync_leases_token_idx").on(t.leaseToken),
    index("parsed_document_sync_leases_active_idx")
      .on(t.expiresAt)
      .where(sql`released_at IS NULL`),
    index("parsed_document_sync_leases_workspace_active_idx")
      .on(t.workspaceId)
      .where(sql`released_at IS NULL`),
    index("parsed_document_sync_leases_document_active_idx")
      .on(t.documentId)
      .where(sql`released_at IS NULL`),
  ],
);

export type ParsedDocumentSyncLease =
  typeof parsedDocumentSyncLeases.$inferSelect;
export type NewParsedDocumentSyncLease =
  typeof parsedDocumentSyncLeases.$inferInsert;

/**
 * A chat thread is a conversation within a workspace. `demo_key` is retained
 * for legacy seeded demo conversations.
 */
export const chatThreads = pgTable(
  "chat_threads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    title: text("title"),
    officialProjectKey: text("official_project_key").references(() => officialProjects.key),
    demoKey: text("demo_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    // Threads sidebar / history list: newest activity first, soft-deleted
    // hidden. We order by updated_at so a recently-active thread floats
    // to the top even if it was created long ago.
    index("chat_threads_workspace_updated_idx")
      .on(t.workspaceId, t.updatedAt.desc())
      .where(sql`deleted_at IS NULL`),
    uniqueIndex("chat_threads_workspace_demo_key_idx").on(
      t.workspaceId,
      t.demoKey,
    ),
  ],
);

export type ChatThread = Omit<typeof chatThreads.$inferSelect, "officialProjectKey"> & {
  readonly officialProjectKey?: string | null;
};
export type NewChatThread = typeof chatThreads.$inferInsert;

/**
 * One row per user or assistant turn in a thread.
 *
 * `citations` is JSONB of citation metadata
 * (see `src/lib/types.ts#CitationView[]`). Stored only on assistant
 * rows. It intentionally excludes retrieval `content`, because that is
 * source chunk text and must stay upstream in Knowhere.
 *
 * `artifacts` is JSONB of the agent-selected display artifacts
 * (see `ChatArtifactView[]`): the exact images/tables the harness chose to
 * show, with their asset URLs and labels. Persisted so artifact selection
 * (e.g. "only two charts") survives reload instead of falling back to every
 * retrieved media citation. It carries no upstream chunk text.
 */
export const chatMessages = pgTable(
  "chat_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => chatThreads.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    content: text("content").notNull(),
    citations: jsonb("citations"),
    artifacts: jsonb("artifacts"),
    agentTrace: jsonb("agent_trace"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // Thread transcript: oldest first (natural reading order).
    index("chat_messages_thread_created_idx").on(t.threadId, t.createdAt),
  ],
);

export type ChatMessage = typeof chatMessages.$inferSelect;
export type NewChatMessage = typeof chatMessages.$inferInsert;
