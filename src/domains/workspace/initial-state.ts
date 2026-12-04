import "server-only"

import { Effect } from "effect"

import { resolveCitationSources } from "@/domains/chat/citation-sources"
import type { ChatMessageView } from "@/domains/chat/types"
import type { ParsedChunkView } from "@/domains/chunks/types"
import { demoView } from "@/domains/demo/view"
import { resolveWorkspaceDemoSources } from "@/domains/demo/workspace-source-resolution"
import { chatThreadService } from "@/domains/chat/thread-service"
import { toChatMessageView, toChatThreadView } from "@/domains/chat/view"
import { listRemoteLibrarySourceViews } from "@/domains/sources/remote-library"
import { reconcileSourcesForWorkspace as reconcileDefaultSourcesForWorkspace } from "@/domains/sources/reconcile"
import { sourceService } from "@/domains/sources/service"
import {
  startBackgroundReconciliation as defaultStartBackgroundReconciliation,
} from "@/domains/sources/background-reconcile"
import { sourceWorkflowRuntime } from "@/domains/sources/workflow-runtime"

import { toFolderView } from "@/domains/folders/tree"
import type { FolderView } from "@/domains/folders/types"
import { folderWorkflowRuntime } from "@/domains/folders/workflow-runtime"
import type {
  OfficialLibrarySourceView,
  SourceView,
} from "@/domains/sources/types"
import { toSourceView } from "@/domains/sources/view"
import type { AuthUser } from "@/infrastructure/auth"
import type {
  ChatMessage,
  ChatThread,
  Folder,
  Source,
  Workspace,
} from "@/infrastructure/db/schema"
import {
  knowhereDemoApi,
  type DemoCatalog,
  type OfficialLibrarySource,
} from "@/integrations/knowhere-demo"
import { effectOperation } from "@/lib/effect-operation"
import { logger } from "@/lib/logger"
import { notebookRequestContext } from "./request-context"
import { workspaceClientCache } from "./client-cache"

type WorkspaceShellInitialState = {
  readonly demoCatalogUnavailable?: boolean
  readonly activeChatThreadId?: string | null
  readonly chatMessages?: ChatMessageView[]
  readonly chatThreads?: ReturnType<typeof toChatThreadView>[]
  readonly dashboardUrl?: string
  readonly initialPrefetchedChunksBySourceId?: Record<string, ParsedChunkView[]>
  readonly isGuest?: boolean
  readonly loginUrl?: string
  readonly officialLibrarySources?: OfficialLibrarySourceView[]
  readonly folders?: FolderView[]
  readonly sources?: SourceView[]
  readonly citationSources?: SourceView[]
  readonly user?: {
    readonly id: string
    readonly name: string | null
    readonly email: string | null
  }
  readonly workspace?: {
    readonly id: string
    readonly namespace: string
  }
}

// Aligned with workspaceClientConfig.sourceChunkPageSize so the SSR
// prefetch doesn't overlap with the first client-side page request.
const DEMO_CHUNK_PREFETCH_PAGE_SIZE = 50
const workspaceInitialStateContext = "Workspace initial state"

async function getDemoChunksForSource(
  demoSourceId: string,
  jobResultId: string,
): Promise<ParsedChunkView[]> {
  const chunkPage = await knowhereDemoApi.fetchChunkPage({
    demoSourceId,
    jobResultId,
    page: 1,
    pageSize: DEMO_CHUNK_PREFETCH_PAGE_SIZE,
  })
  // Only title and documentId are consumed by toParsedChunkView,
  // so a minimal SourceView is sufficient.
  const sourceView: SourceView = {
    id: chunkPage.demoSourceId,
    kind: "demo",
    demoSourceId: chunkPage.demoSourceId,
    title: chunkPage.title,
    mimeType: chunkPage.mimeType,
    status: "ready",
    documentId: chunkPage.canonicalDocumentId,
    namespace: chunkPage.namespace ?? "__knowhere_demo__",
    ...(chunkPage.jobResultId ? { jobResultId: chunkPage.jobResultId } : {}),
  }
  return chunkPage.chunks.map((chunk) =>
    demoView.toParsedChunkView(sourceView, chunk),
  )
}

type WorkspaceShellInitialStateClient =
  Parameters<typeof reconcileDefaultSourcesForWorkspace>[1] & {
    readonly documents: {
      readonly list: (params?: {
        readonly namespace?: string
      }) => Promise<{
        readonly documents: readonly {
          readonly documentId: string
          readonly namespace: string
          readonly status: string
          readonly sourceFileName?: string | null
          readonly documentMetadata?: Record<string, unknown>
        }[]
      }>
    }
  }

type WorkspaceShellInitialStateDependencies = {
  readonly fetchDemoCatalog: () => Promise<DemoCatalog>
  readonly getClientForWorkspace: (
    workspace: Workspace,
  ) => Promise<{
    readonly apiKey: string
    readonly client: WorkspaceShellInitialStateClient
  }>
  readonly getGuest: () => Promise<{ readonly loginUrl: string }>
  readonly getOptionalAuthenticated: () => Promise<{
    readonly user: AuthUser
    readonly workspace: Workspace
  } | null>
  readonly ensureDemoChatThread: (
    workspaceId: string,
    catalog: DemoCatalog,
  ) => Promise<{
    readonly thread: ChatThread
    readonly messages: readonly ChatMessage[]
  } | null>
  readonly listChatThreads: (
    workspaceId: string,
  ) => Promise<readonly ChatThread[]>
  readonly listHiddenDemoSourceIds: (workspaceId: string) => Promise<string[]>
  readonly listSelectedDemoSourceIds?: (workspaceId: string) => Promise<string[]>
  readonly listLegacyDemoDocumentIds?: (workspaceId: string) => Promise<string[]>
  readonly listLegacyDemoSources?: (workspaceId: string) => Promise<Source[]>
  readonly listMessages: (
    workspaceId: string,
    threadId: string,
  ) => Promise<readonly ChatMessage[] | null>
  readonly listFoldersForWorkspace: (
    workspaceId: string,
  ) => Promise<readonly Folder[]>
  readonly listSourcesForWorkspace: (
    workspaceId: string,
  ) => Promise<readonly Source[]>
  readonly reconcileSourcesForWorkspace: (
    workspace: Workspace,
    client: WorkspaceShellInitialStateClient,
  ) => Promise<readonly Source[]>
  readonly startBackgroundReconciliation?: typeof defaultStartBackgroundReconciliation
}

const defaultDependencies: WorkspaceShellInitialStateDependencies = {
  fetchDemoCatalog: knowhereDemoApi.fetchCatalog,
  getClientForWorkspace: notebookRequestContext.getClientForWorkspace,
  getGuest: notebookRequestContext.getGuest,
  getOptionalAuthenticated: notebookRequestContext.getOptionalAuthenticated,
  ensureDemoChatThread: chatThreadService.ensureDemo,
  listChatThreads: chatThreadService.listForWorkspace,
  listHiddenDemoSourceIds: sourceService.listHiddenDemoSourceIds,
  listSelectedDemoSourceIds: sourceService.listSelectedDemoSourceIds,
  listLegacyDemoDocumentIds: sourceService.listLegacyDemoDocumentIds,
  listLegacyDemoSources: sourceService.listLegacyDemoSources,
  listMessages: chatThreadService.listMessages,
  listFoldersForWorkspace: folderWorkflowRuntime.listForWorkspace,
  listSourcesForWorkspace: sourceWorkflowRuntime.listForWorkspace,
  reconcileSourcesForWorkspace: reconcileDefaultSourcesForWorkspace,
  startBackgroundReconciliation: defaultStartBackgroundReconciliation,
}

// ---------------------------------------------------------------------------
// Effect core
// ---------------------------------------------------------------------------

export const loadWorkspaceShellInitialStateEffect = (
  deps: WorkspaceShellInitialStateDependencies = defaultDependencies,
) =>
  Effect.gen(function* () {
    const context = yield* effectOperation.tryPromise(
      {
        context: workspaceInitialStateContext,
        operation: "getOptionalAuthenticated",
      },
      () => deps.getOptionalAuthenticated(),
    )

    if (!context) {
      const demoCatalog = yield* effectOperation.tryPromise(
        {
          context: workspaceInitialStateContext,
          operation: "fetchDemoCatalog",
        },
        () => knowhereDemoApi.fetchOptionalCatalog(deps.fetchDemoCatalog),
      )
      const guestContext = yield* effectOperation.tryPromise(
        {
          context: workspaceInitialStateContext,
          operation: "getGuest",
        },
        () => deps.getGuest(),
      )

      const firstDemoSource = demoCatalog.sources[0]
      let initialPrefetchedChunksBySourceId: Record<
        string,
        ParsedChunkView[]
      > = {}
      if (firstDemoSource?.jobResultId) {
        const chunks = yield* Effect.catchAll(
          effectOperation.tryPromise(
            {
              context: workspaceInitialStateContext,
              operation: "getDemoChunksForSource",
            },
            () => getDemoChunksForSource(firstDemoSource.demoSourceId, firstDemoSource.jobResultId ?? ""),
          ),
          () => Effect.succeed<ParsedChunkView[]>([]),
        )
        if (chunks.length > 0) {
          initialPrefetchedChunksBySourceId = {
            [workspaceClientCache.getSourceReadKey(firstDemoSource.demoSourceId, { jobResultId: firstDemoSource.jobResultId, namespace: firstDemoSource.namespace ?? "__knowhere_demo__" })]: chunks,
          }
        }
      }

      return {
        isGuest: true,
        ...(demoCatalog.sources.length === 0 ? { demoCatalogUnavailable: true } : {}),
        officialLibrarySources: toOfficialLibrarySourceViews(demoCatalog),
        folders: [],
        sources: demoCatalog.sources.map(demoView.toSourceView),
        chatMessages: demoView.toChatMessages(demoCatalog),
        dashboardUrl: resolveDashboardUrl(),
        initialPrefetchedChunksBySourceId,
        loginUrl: guestContext.loginUrl,
      }
    }

    const { user, workspace } = context
    const demoCatalog = yield* effectOperation.tryPromise(
      {
        context: workspaceInitialStateContext,
        operation: "fetchOptionalCatalog",
      },
      () => knowhereDemoApi.fetchOptionalCatalog(deps.fetchDemoCatalog),
    )
    const listedFolders = yield* effectOperation.tryPromise(
      {
        context: workspaceInitialStateContext,
        operation: "listFoldersForWorkspace",
      },
      () => deps.listFoldersForWorkspace(workspace.id),
    )
    const listedSources = yield* effectOperation.tryPromise(
      {
        context: workspaceInitialStateContext,
        operation: "listSourcesForWorkspace",
      },
      () => deps.listSourcesForWorkspace(workspace.id),
    )
    const hiddenDemoSourceIds = new Set(
      yield* effectOperation.tryPromise(
        {
          context: workspaceInitialStateContext,
          operation: "listHiddenDemoSourceIds",
        },
        () => deps.listHiddenDemoSourceIds(workspace.id),
      ),
    )
    const listedChatThreads = yield* effectOperation.tryPromise(
      {
        context: workspaceInitialStateContext,
        operation: "listChatThreads",
      },
      () => deps.listChatThreads(workspace.id),
    )
    const seededDemoChatThread =
      listedChatThreads.length === 0
        ? yield* effectOperation.tryPromise(
            {
              context: workspaceInitialStateContext,
              operation: "ensureDemoChatThread",
            },
            () => deps.ensureDemoChatThread(workspace.id, demoCatalog),
          )
        : null
    const chatThreads = seededDemoChatThread
      ? [seededDemoChatThread.thread]
      : listedChatThreads
    const activeChatThread = chatThreads[0] ?? null
    const activeChatMessages = seededDemoChatThread
      ? seededDemoChatThread.messages
      : activeChatThread
        ? yield* effectOperation.tryPromise(
            {
              context: workspaceInitialStateContext,
              operation: "listMessages",
            },
            () => deps.listMessages(workspace.id, activeChatThread.id),
          )
        : []
    const chatMessages = activeChatMessages
      ? activeChatMessages.map((message) => toChatMessageView(message))
      : []
    const { client, apiKey } = yield* effectOperation.tryPromise(
      {
        context: workspaceInitialStateContext,
        operation: "getClientForWorkspace",
      },
      () => deps.getClientForWorkspace(workspace),
    )
    const sources = yield* effectOperation.tryPromise(
      {
        context: workspaceInitialStateContext,
        operation: "useListedSourcesForWorkspace",
      },
      () => Promise.resolve(listedSources),
    )
    const selectedDemoSourceIds: ReadonlySet<string> = new Set(yield* effectOperation.tryPromise({ context: workspaceInitialStateContext, operation: "listSelectedDemoSourceIds" }, () => deps.listSelectedDemoSourceIds?.(workspace.id) ?? Promise.resolve([])))
    const demoSourceResolution = resolveWorkspaceDemoSources(sources, demoCatalog, hiddenDemoSourceIds, selectedDemoSourceIds)
    const demoSources = demoSourceResolution.demoSources
    const workspaceSources = demoSourceResolution.workspaceSources
    const legacyDemoSources: readonly Source[] = yield* effectOperation.tryPromise({ context: workspaceInitialStateContext, operation: "listLegacyDemoSources" }, () => deps.listLegacyDemoSources?.(workspace.id) ?? Promise.resolve([]))
    const excludedLegacyDocumentIds: ReadonlySet<string> = new Set(yield* effectOperation.tryPromise({ context: workspaceInitialStateContext, operation: "listLegacyDemoDocumentIds" }, () => deps.listLegacyDemoDocumentIds?.(workspace.id) ?? Promise.resolve([])))
    const remoteSourceViews = yield* effectOperation.addContext(
      {
        context: workspaceInitialStateContext,
        operation: "listRemoteLibrarySourceViews",
      },
      listRemoteLibrarySourceViews({
        workspace,
        client,
        localSources: sources,
        excludedDocumentIds: excludedLegacyDocumentIds,
      }),
    )
    yield* Effect.sync(() =>
      triggerBackgroundReconciliationForParsingSources({
        workspaceId: workspace.id,
        sources: workspaceSources,
        apiKey,
        startBackgroundReconciliation:
          deps.startBackgroundReconciliation ??
          defaultStartBackgroundReconciliation,
      }),
    )

    return {
      user: {
        id: user.id,
        name: user.name ?? null,
        email: user.email ?? null,
      },
      workspace: {
        id: workspace.id,
        namespace: workspace.namespace,
      },
      dashboardUrl: resolveDashboardUrl(),
      sources: [
        ...demoSources,
        ...workspaceSources.map((source) => toSourceView(source)),
        ...remoteSourceViews,
      ],
      citationSources: resolveCitationSources({ messages: chatMessages, sources: [...sources, ...legacyDemoSources], catalog: demoCatalog, namespace: workspace.namespace }),
      officialLibrarySources: toOfficialLibrarySourceViews(demoCatalog),
      folders: listedFolders.map(toFolderView),
      chatThreads: chatThreads.map(toChatThreadView),
      activeChatThreadId: activeChatThread?.id ?? null,
      chatMessages,
    }
  })

// ---------------------------------------------------------------------------
// Async wrapper (backward-compatible)
// ---------------------------------------------------------------------------

export async function loadWorkspaceShellInitialState(
  deps: WorkspaceShellInitialStateDependencies = defaultDependencies,
): Promise<WorkspaceShellInitialState> {
  return Effect.runPromise(loadWorkspaceShellInitialStateEffect(deps))
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function resolveDashboardUrl(): string | undefined {
  return process.env.DASHBOARD_ORIGIN
}

function triggerBackgroundReconciliationForParsingSources(input: {
  readonly workspaceId: string
  readonly sources: readonly Source[]
  readonly apiKey: string
  readonly startBackgroundReconciliation: typeof defaultStartBackgroundReconciliation
}): void {
  const parsingSources = input.sources.filter(
    (source) => source.status === "parsing" && source.knowhereJobId,
  )
  if (parsingSources.length === 0) return

  logger.info("initial-state: re-triggering reconciliation for parsing sources", {
    workspaceId: input.workspaceId,
    count: parsingSources.length,
    sourceIds: parsingSources.map((source) => source.id),
  })

  for (const source of parsingSources) {
    void input
      .startBackgroundReconciliation(input.workspaceId, source.id, input.apiKey)
      .catch((error: unknown) => {
        logger.warn("initial-state: background reconciliation trigger failed", {
          workspaceId: input.workspaceId,
          sourceId: source.id,
          error: error instanceof Error ? error.message : String(error),
        })
      })
  }
}

function toOfficialLibrarySourceViews(
  catalog: DemoCatalog,
): OfficialLibrarySourceView[] {
  const categoryLabelById = new Map(
    catalog.officialLibrary.categories.map((category) => [
      category.categoryId,
      category.label,
    ]),
  )
  return catalog.officialLibrary.sources
    .filter(isReadyOfficialLibrarySource)
    .map((source) => ({
      librarySourceId: source.librarySourceId,
      categoryId: source.categoryId,
      categoryLabel:
        categoryLabelById.get(source.categoryId) ?? source.categoryId,
      title: source.title,
      sourceUrl: source.sourceUrl,
      mimeType: source.mimeType,
      status: source.status,
      demoSourceId: source.demoSourceId,
      ...(source.chunkCount !== undefined
        ? { chunkCount: source.chunkCount }
        : {}),
    }))
}

function isReadyOfficialLibrarySource(
  source: OfficialLibrarySource,
): source is OfficialLibrarySource & {
  readonly status: "ready"
  readonly demoSourceId: string
} {
  return source.status === "ready" && source.demoSourceId !== undefined
}
