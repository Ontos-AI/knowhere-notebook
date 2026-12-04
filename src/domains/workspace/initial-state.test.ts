import { afterEach, describe, expect, it, vi } from "vitest"

import { loadWorkspaceShellInitialState } from "./initial-state"
import type { AuthUser } from "@/infrastructure/auth"
import type {
  ChatMessage,
  ChatThread,
  Source,
  Workspace,
} from "@/infrastructure/db/schema"
import type { DemoCatalog } from "@/integrations/knowhere-demo"
import { formatUnknownForLog } from "@/lib/format-log-value"

type InitialStateDependencies = NonNullable<
  Parameters<typeof loadWorkspaceShellInitialState>[0]
>
type InitialStateClient = Awaited<
  ReturnType<InitialStateDependencies["getClientForWorkspace"]>
>["client"]

const originalDashboardOrigin = process.env.DASHBOARD_ORIGIN

describe("loadWorkspaceShellInitialState", () => {
  afterEach(() => {
    if (originalDashboardOrigin === undefined) {
      delete process.env.DASHBOARD_ORIGIN
      return
    }

    process.env.DASHBOARD_ORIGIN = originalDashboardOrigin
  })

  it("keeps the guest workspace and login available when the demo catalog is invalid", async () => {
    const state = await loadWorkspaceShellInitialState(createDependencies({
      getOptionalAuthenticated: vi.fn(async () => null),
      fetchDemoCatalog: vi.fn(async () => {
        throw new Error("Expected non-empty string from Knowhere demo API.")
      }),
    }))

    expect(state).toMatchObject({
      isGuest: true,
      loginUrl: expect.any(String),
      sources: [],
      demoCatalogUnavailable: true,
    })
  })

  it("returns guest demo state from the Knowhere demo API only", async () => {
    const deps = createDependencies({
      getOptionalAuthenticated: vi.fn(async () => null),
    })

    const state = await loadWorkspaceShellInitialState(deps)

    expect(state.isGuest).toBe(true)
    expect(state.sources).toEqual([
      {
        id: "demo-tsla-q4-2025",
        kind: "demo",
        namespace: "__knowhere_demo__",
        demoSourceId: "demo-tsla-q4-2025",
        title: "TSLA-Q4-2025-Update.pdf",
        mimeType: "application/pdf",
        status: "ready",
        documentId: "demo-doc-tsla-q4-2025",
        originalFile: {
          url: "/api/demo-sources/demo-tsla-q4-2025/original",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          canDownload: false,
          pdfPreviewMode: "browser",
        },
        officialLibrary: {
          librarySourceId: "financial-tsla-q4-2025",
          categoryId: "financial-reports",
          sourceUrl: "https://example.com/tsla-q4-2025.pdf",
        },
        chunkCount: 70,
      },
    ])
    expect(state.officialLibrarySources).toEqual([
      {
        librarySourceId: "financial-tsla-q4-2025",
        categoryId: "financial-reports",
        categoryLabel: "Financial reports",
        title: "TSLA-Q4-2025-Update.pdf",
        sourceUrl: "https://example.com/tsla-q4-2025.pdf",
        mimeType: "application/pdf",
        status: "ready",
        demoSourceId: "demo-tsla-q4-2025",
        chunkCount: 70,
      },
    ])
    expect(state.chatMessages).toEqual([
      {
        id: "demo-example-1-user",
        role: "user",
        content: "What happened in Tesla Q4?",
      },
      {
        id: "demo-example-1-assistant",
        role: "assistant",
        content: "Tesla delivered higher revenue. [[cite:1]]",
        citations: [
          {
            chunkType: "text",
            chunkId: "parser-chunk-1",
            chunkRowId: "demo-chunk-1",
            score: 0.95,
            content: "Automotive revenue increased.",
            source: {
              documentId: "demo-doc-tsla-q4-2025",
              sourceFileName: "TSLA-Q4-2025-Update.pdf",
              sectionPath: "Shareholder Deck",
            },
          },
        ],
      },
    ])
    expect(state.loginUrl).toBe("/login")
    expect(deps.listSourcesForWorkspace).not.toHaveBeenCalled()
  })

  it("keys guest prefetched demo chunks by namespace and immutable revision", async () => {
    const catalog: DemoCatalog = makeDemoCatalog()
    const source = catalog.sources[0]!
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ demo_source_id: source.demoSourceId, canonical_document_id: source.canonicalDocumentId, namespace: "__knowhere_demo__", job_result_id: "revision-one", title: source.title, mime_type: source.mimeType, chunks: [{ id: "row-one", chunk_id: "node-one", chunk_type: "text", content: "content", sort_order: 0, metadata: {} }], pagination: { page: 1, page_size: 50, total: 1, total_pages: 1 } }), { headers: { "content-type": "application/json" } }))
    vi.stubGlobal("fetch", fetcher)
    try {
      const state = await loadWorkspaceShellInitialState(createDependencies({ getOptionalAuthenticated: vi.fn(async () => null), fetchDemoCatalog: vi.fn(async () => ({ ...catalog, sources: [{ ...source, namespace: "__knowhere_demo__", jobResultId: "revision-one" }] })) }))
      const readKey: string = JSON.stringify([source.demoSourceId, "revision-one", "__knowhere_demo__", ""])
      expect(Object.keys(state.initialPrefetchedChunksBySourceId ?? {})).toEqual([readKey])
      expect(state.initialPrefetchedChunksBySourceId?.[readKey]?.[0]).toMatchObject({ jobResultId: "revision-one", namespace: "__knowhere_demo__" })
    } finally { vi.unstubAllGlobals() }
  })

  it("exposes the configured Dashboard origin to the shell", async () => {
    process.env.DASHBOARD_ORIGIN = "https://dashboard.staging.example"

    const state = await loadWorkspaceShellInitialState(createDependencies())

    expect(state.dashboardUrl).toBe("https://dashboard.staging.example")
  })

  it("lists visible API demos before authenticated workspace sources", async () => {
    const workspace = makeWorkspace()
    const source = makeSource(workspace.id, { chunkCount: 2 })
    const thread = makeThread(workspace.id)
    const deps = createDependencies({
      listChatThreads: vi.fn(async () => [thread]),
      listSourcesForWorkspace: vi.fn(async () => [source]),
    })

    const state = await loadWorkspaceShellInitialState(deps)

    expect(state.isGuest).toBeUndefined()
    expect(state.activeChatThreadId).toBe(thread.id)
    expect(state.sources).toEqual([
      expect.objectContaining({
        id: "demo-tsla-q4-2025",
        kind: "demo",
        namespace: "__knowhere_demo__",
        demoSourceId: "demo-tsla-q4-2025",
      }),
      {
        id: source.id,
        kind: "workspace",
        title: "notes.pdf",
        mimeType: "application/pdf",
        status: "ready",
        documentId: "document_1",
        chunkCount: 2,
      },
    ])
    expect(deps.ensureDemoChatThread).not.toHaveBeenCalled()
  })

  it("keeps authenticated workspace sources when the demo catalog is unavailable", async () => {
    const workspace = makeWorkspace()
    const source = makeSource(workspace.id, { chunkCount: 2 })
    const legacyFakeSource = makeSource(workspace.id, {
      id: "source_legacy_demo",
      demoKey: "demo-tsla-q4-2025",
      knowhereJobId: null,
      knowhereDocumentId: "demo-doc-tsla-q4-2025",
    })
    const deps = createDependencies({
      fetchDemoCatalog: vi.fn(async () => {
        throw new Error("Demo API unavailable.")
      }),
      listSourcesForWorkspace: vi.fn(async () => [legacyFakeSource, source]),
    })

    const state = await loadWorkspaceShellInitialState(deps)

    expect(state.sources).toEqual([
      {
        id: source.id,
        kind: "workspace",
        title: "notes.pdf",
        mimeType: "application/pdf",
        status: "ready",
        documentId: "document_1",
        chunkCount: 2,
      },
    ])
  })

  it("uses the shared catalog even when an old private demo copy exists", async () => {
    const workspace = makeWorkspace()
    const materializedSource = makeSource(workspace.id, {
      id: "source_demo",
      demoKey: "demo-tsla-q4-2025",
      title: "TSLA-Q4-2025-Update.pdf",
      knowhereDocumentId: "doc_user_copy",
      chunkCount: 70,
    })
    const deps = createDependencies({
      listHiddenDemoSourceIds: vi.fn(async () => ["another-demo"]),
      listSourcesForWorkspace: vi.fn(async () => [materializedSource]),
    })

    const state = await loadWorkspaceShellInitialState(deps)

    expect(state.sources).toEqual([
      expect.objectContaining({
        id: "demo-tsla-q4-2025",
        kind: "demo",
        namespace: "__knowhere_demo__",
        documentId: "demo-doc-tsla-q4-2025",
        chunkCount: 70,
      }),
    ])
  })

  it("does not treat legacy fake demo rows as materialized user copies", async () => {
    const workspace = makeWorkspace()
    const legacyFakeSource = makeSource(workspace.id, {
      id: "source_legacy_demo",
      demoKey: "demo-tsla-q4-2025",
      title: "TSLA-Q4-2025-Update.pdf",
      knowhereJobId: null,
      knowhereDocumentId: "demo-doc-tsla-q4-2025",
    })
    const deps = createDependencies({
      listSourcesForWorkspace: vi.fn(async () => [legacyFakeSource]),
    })

    const state = await loadWorkspaceShellInitialState(deps)

    expect(state.sources).toEqual([
      expect.objectContaining({
        id: "demo-tsla-q4-2025",
        kind: "demo",
        namespace: "__knowhere_demo__",
        demoSourceId: "demo-tsla-q4-2025",
        documentId: "demo-doc-tsla-q4-2025",
      }),
    ])
  })

  it("does not list non-ready legacy demo rows as workspace sources", async () => {
    const workspace = makeWorkspace()
    const nonReadyLegacySource = makeSource(workspace.id, {
      id: "source_non_ready_legacy_demo",
      status: "parsing",
      demoKey: "demo-tsla-q4-2025",
      knowhereJobId: null,
      knowhereDocumentId: null,
    })
    const deps = createDependencies({
      listSourcesForWorkspace: vi.fn(async () => [nonReadyLegacySource]),
    })

    const state = await loadWorkspaceShellInitialState(deps)

    expect(state.sources).toEqual([
      expect.objectContaining({
        id: "demo-tsla-q4-2025",
        kind: "demo",
        namespace: "__knowhere_demo__",
      }),
    ])
  })

  it("hides API-owned demos when deleted legacy rows were backfilled into visibility", async () => {
    const state = await loadWorkspaceShellInitialState(
      createDependencies({
        listHiddenDemoSourceIds: vi.fn(async () => ["demo-tsla-q4-2025"]),
      }),
    )

    expect(state.sources).toEqual([])
  })

  it("seeds authenticated empty workspaces with persisted demo chat", async () => {
    const workspace = makeWorkspace()
    const demoThread = makeThread(workspace.id, {
      id: "demo_thread_1",
      title: "What happened in Tesla Q4?",
      demoKey: "knowhere-demo-chat",
    })
    const demoMessages = [
      makeMessage(demoThread.id, {
        id: "demo_message_user",
        role: "user",
        content: "What happened in Tesla Q4?",
      }),
      makeMessage(demoThread.id, {
        id: "demo_message_assistant",
        role: "assistant",
        content: "Tesla delivered higher revenue.",
      }),
    ]
    const ensureDemoChatThread = vi.fn(async () => ({
      thread: demoThread,
      messages: demoMessages,
    }))
    const deps = createDependencies({
      getOptionalAuthenticated: vi.fn(async () => ({
        user: {
          id: "user_1",
          email: "ada@example.com",
          name: "Ada",
        },
        workspace,
      })),
      ensureDemoChatThread,
    })

    const state = await loadWorkspaceShellInitialState(deps)

    expect(ensureDemoChatThread).toHaveBeenCalledWith(
      workspace.id,
      makeDemoCatalog(),
    )
    expect(state.activeChatThreadId).toBe("demo_thread_1")
    expect(state.chatThreads).toEqual([
      expect.objectContaining({
        id: "demo_thread_1",
        title: "What happened in Tesla Q4?",
      }),
    ])
    expect(state.chatMessages).toEqual([
      {
        id: "demo_message_user",
        role: "user",
        content: "What happened in Tesla Q4?",
        citations: undefined,
      },
      {
        id: "demo_message_assistant",
        role: "assistant",
        content: "Tesla delivered higher revenue.",
        citations: undefined,
      },
    ])
  })

  it("lists workspace sources without blocking on reconciliation", async () => {
    const workspace = makeWorkspace()
    const readySource = makeSource(workspace.id, {
      status: "ready",
      knowhereDocumentId: "document_1",
    })
    const listSourcesForWorkspace = vi.fn(async () => [readySource])
    const deps = {
      ...createDependencies({
        getOptionalAuthenticated: vi.fn(async () => ({
          user: {
            id: "user_1",
            email: "ada@example.com",
            name: "Ada",
          },
          workspace,
        })),
      }),
      listSourcesForWorkspace,
    } satisfies InitialStateDependencies

    const state = await loadWorkspaceShellInitialState(deps)

    expect(listSourcesForWorkspace).toHaveBeenCalledWith(workspace.id)
    expect(deps.reconcileSourcesForWorkspace).not.toHaveBeenCalled()
    expect(state.sources).toEqual([
      expect.objectContaining({
        id: "demo-tsla-q4-2025",
        kind: "demo",
        namespace: "__knowhere_demo__",
      }),
      {
        id: readySource.id,
        kind: "workspace",
        title: "notes.pdf",
        mimeType: "application/pdf",
        status: "ready",
        documentId: "document_1",
      },
    ])
  })

  it("keeps matching Notebook uploads parsing while background reconciliation prepares artifacts", async () => {
    const workspace = makeWorkspace()
    const parsingSource = makeSource(workspace.id, {
      title: "uploaded.pdf",
      mimeType: "application/pdf",
      sizeBytes: 100,
      status: "parsing",
      knowhereJobId: "job_123",
      knowhereDocumentId: null,
    })
    const client = {
      documents: {
        list: vi
          .fn()
          .mockResolvedValueOnce({
            documents: [
              {
                documentId: "doc_uploaded",
                namespace: "default",
                status: "active",
                sourceFileName: "uploaded.pdf",
                documentMetadata: {
                  createdByClient: "notebook",
                  title: "uploaded.pdf",
                  mimeType: "application/pdf",
                  sizeBytes: 100,
                },
              },
            ],
          })
          .mockResolvedValueOnce({ documents: [] }),
        listChunks: vi.fn(async () => ({
          chunks: [],
          pagination: {
            page: 1,
            pageSize: 1,
            total: 0,
            totalPages: 0,
          },
        })),
      },
      jobs: {
        get: vi.fn(),
        load: vi.fn(),
      },
    } as unknown as InitialStateClient
    const reconcileSourcesForWorkspace = vi.fn(async () => [parsingSource])
    const startBackgroundReconciliation = vi.fn(async () => undefined)
    const deps = createDependencies({
      getClientForWorkspace: vi.fn(async () => ({ client, apiKey: "sk_test" })),
      getOptionalAuthenticated: vi.fn(async () => ({
        user: {
          id: "user_1",
          email: "ada@example.com",
          name: "Ada",
        },
        workspace,
      })),
      listSourcesForWorkspace: vi.fn(async () => [parsingSource]),
      reconcileSourcesForWorkspace,
      startBackgroundReconciliation,
    })

    const state = await loadWorkspaceShellInitialState(deps)

    expect(reconcileSourcesForWorkspace).not.toHaveBeenCalled()
    expect(startBackgroundReconciliation).toHaveBeenCalledWith(
      workspace.id,
      parsingSource.id,
      "sk_test",
    )
    expect(state.sources).toEqual([
      expect.objectContaining({
        id: "demo-tsla-q4-2025",
        kind: "demo",
        namespace: "__knowhere_demo__",
      }),
      {
        id: parsingSource.id,
        kind: "workspace",
        title: "uploaded.pdf",
        mimeType: "application/pdf",
        status: "parsing",
        documentId: undefined,
      },
    ])
  })

  it("adds operation context when initial state loading fails", async () => {
    const deps = createDependencies({
      listSourcesForWorkspace: vi.fn(async () => {
        throw new Error("database connection refused")
      }),
    })

    try {
      await loadWorkspaceShellInitialState(deps)
      throw new Error("Expected initial state loading to fail.")
    } catch (error) {
      const formatted = formatUnknownForLog(error)

      expect(formatted).toContain("listSourcesForWorkspace")
      expect(formatted).toContain("database connection refused")
    }
  })

})

function createDependencies(
  overrides: Partial<InitialStateDependencies> = {},
): InitialStateDependencies {
  const workspace = makeWorkspace()
  const user: AuthUser = {
    id: "user_1",
    email: "ada@example.com",
    name: "Ada",
  }
  const client = {} as InitialStateClient

  return {
    fetchDemoCatalog: vi.fn(async () => makeDemoCatalog()),
    getClientForWorkspace: vi.fn(async () => ({ client, apiKey: "sk_test" })),
    getGuest: vi.fn(async () => ({ loginUrl: "/login" })),
    getOptionalAuthenticated: vi.fn(async () => ({ user, workspace })),
    ensureDemoChatThread: vi.fn(async () => null),
    listChatThreads: vi.fn(async () => []),
    listHiddenDemoSourceIds: vi.fn(async () => []),
    listMessages: vi.fn(async () => []),
    listFoldersForWorkspace: vi.fn(async () => []),
    listSourcesForWorkspace: vi.fn(async () => []),
    reconcileSourcesForWorkspace: vi.fn(async () => []),
    ...overrides,
  }
}

function makeDemoCatalog(): DemoCatalog {
  return {
    officialLibrary: {
      categories: [
        {
          categoryId: "financial-reports",
          label: "Financial reports",
          description: "Company filings.",
        },
        {
          categoryId: "stem-books",
          label: "STEM books",
          description: "Course materials.",
        },
      ],
      sources: [
        {
          librarySourceId: "financial-tsla-q4-2025",
          categoryId: "financial-reports",
          title: "TSLA-Q4-2025-Update.pdf",
          sourceUrl: "https://example.com/tsla-q4-2025.pdf",
          mimeType: "application/pdf",
          status: "ready",
          demoSourceId: "demo-tsla-q4-2025",
          canonicalDocumentId: "demo-doc-tsla-q4-2025",
          sizeBytes: 1024,
          chunkCount: 70,
        },
        {
          librarySourceId: "stem-transformers",
          categoryId: "stem-books",
          title: "Transformers.pdf",
          sourceUrl: "https://example.com/transformers.pdf",
          mimeType: "application/pdf",
          status: "planned",
        },
      ],
    },
    sources: [
      {
        demoSourceId: "demo-tsla-q4-2025",
        canonicalDocumentId: "demo-doc-tsla-q4-2025",
        title: "TSLA-Q4-2025-Update.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1024,
        status: "ready",
        chunkCount: 70,
        originalFile: {
          url: "/api/v1/demo/sources/demo-tsla-q4-2025/original",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          canDownload: false,
        },
        officialLibrary: {
          librarySourceId: "financial-tsla-q4-2025",
          categoryId: "financial-reports",
          title: "TSLA-Q4-2025-Update.pdf",
          sourceUrl: "https://example.com/tsla-q4-2025.pdf",
          mimeType: "application/pdf",
          status: "ready",
          demoSourceId: "demo-tsla-q4-2025",
        },
        examples: [
          {
            id: "demo-example-1",
            question: "What happened in Tesla Q4?",
            answer: "Tesla delivered higher revenue.",
            citations: [
              {
                demoSourceId: "demo-tsla-q4-2025",
                canonicalDocumentId: "demo-doc-tsla-q4-2025",
                canonicalChunkId: "demo-chunk-1",
                chunkId: "parser-chunk-1",
                chunkType: "text",
                content: "Automotive revenue increased.",
                source: {
                  documentId: "demo-doc-tsla-q4-2025",
                  sourceFileName: "TSLA-Q4-2025-Update.pdf",
                  sectionPath: "Shareholder Deck",
                },
              },
            ],
          },
        ],
      },
    ],
  }
}

function makeWorkspace(): Workspace {
  return {
    id: "workspace_1",
    userId: "user_1",
    namespace: "notebook-workspace_1",
    createdAt: new Date("2026-05-10T00:00:00.000Z"),
  }
}

function makeSource(
  workspaceId: string,
  overrides: Partial<Source> = {},
): Source {
  return {
    id: "source_1",
    workspaceId,
    title: "notes.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1024,
    status: "ready",
    failureReason: null,
    failureStage: null,
    knowhereJobId: "job_1",
    knowhereDocumentId: "document_1",
    stagedBlobPathname: null,
    stagedBlobUrl: null,
    originalBlobPathname: null,
    originalBlobUrl: null,
    demoKey: null,
    chunkCount: null,
    folderId: null,
    createdAt: new Date("2026-05-10T00:00:00.000Z"),
    updatedAt: new Date("2026-05-10T00:00:00.000Z"),
    deletedAt: null,
    ...overrides,
  }
}

function makeThread(
  workspaceId: string,
  overrides: Partial<ChatThread> = {},
): ChatThread {
  return {
    id: "thread_1",
    workspaceId,
    demoKey: null,
    title: "Revenue",
    createdAt: new Date("2026-05-10T00:00:00.000Z"),
    updatedAt: new Date("2026-05-10T00:00:00.000Z"),
    
    deletedAt: null,
    ...overrides,
  }
}

function makeMessage(
  threadId: string,
  overrides: Partial<ChatMessage> = {},
): ChatMessage {
  return {
    id: "message_1",
    threadId,
    role: "user",
    content: "Hello",
    citations: null,
    artifacts: null,
    agentTrace: null,
    createdAt: new Date("2026-05-10T00:00:00.000Z"),
    ...overrides,
  }
}
