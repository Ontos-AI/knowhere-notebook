import type { ChatDiagramSpec } from "@/domains/chat/diagram"
import type {
  ChatMessageView,
  ChatThreadView,
} from "@/domains/chat/types"
import type { ParsedChunkView } from "@/domains/chunks/types"
import type { FolderView } from "@/domains/folders/types"
import type {
  SourceView,
} from "@/domains/sources/types"
import { workspaceRouteClient } from "./route-client"

const workspaceClientKeys = {
  sources: "/api/sources",
  chatThreads: "/api/chat/threads",
  chatDiagram: "/api/chat/diagram",
  chat: "/api/chat",
  materializeDemoSources: "/api/demo-sources/materialize",
  selectDemoSources: "/api/demo-sources/select",
  folders: "/api/folders",
  archiveSource: "archive-source",
  retrySource: "retry-source",
  assignSourceFolder: "assign-source-folder",
  archiveChatThread: "archive-chat-thread",
} as const

const workspaceClientConfig = {
  sourceChunkPageSize: 50,
} as const

export type FetchChunksOptions = {
  readonly chunkType?: "text" | "image" | "table" | "page"
  readonly jobResultId?: string
  readonly namespace?: string
  readonly untilPageNumber?: number
}

type SourceChunksResponse = {
  chunks?: ParsedChunkView[]
  isProcessing?: boolean
  isUnavailable?: boolean
  message?: string
  pagination?: {
    page: number
    pageSize: number
    total: number
    totalPages: number
  }
}

type ChatThreadResponse = {
  thread?: ChatThreadView
  messages?: ChatMessageView[]
  message?: string
  citationSources?: SourceView[]
}

type ChatThreadDetailResponse = ChatThreadResponse & {
  requestedThreadId: string
}

type ChatMessageRequest = {
  message: string
  threadId?: string
  useAgentic: boolean
  excludedSourceIds: string[]
  folderId?: string
}

type MaterializeDemoSourcesRequest = {
  demoSourceIds: string[]
}

type SourcesResponse = {
  sources?: SourceView[]
}

type FoldersResponse = {
  folders?: FolderView[]
}

type FolderResponse = {
  folder?: FolderView
  message?: string
}

type CreateFolderRequest = {
  name: string
  parentId: string | null
}

type UpdateFolderRequest = {
  name?: string
  parentId?: string | null
}

type ChatThreadsResponse = {
  threads?: ChatThreadView[]
}

type ChatMessageResponse = {
  threadId?: string
  messages?: ChatMessageView[]
  message?: string
  citationSources?: SourceView[]
}

type ChatDiagramRequest = {
  answer: string
}

type ChatDiagramResponse = {
  diagram?: ChatDiagramSpec
  message?: string
}

type ArchiveResponse = {
  id?: string
  archived?: boolean
}

type RetrySourceResponse = {
  source?: SourceView
  message?: string
}

export const workspaceClient = {
  keys: workspaceClientKeys,
  fetchChunks,
  fetchChunkPage,
  fetchSources,
  fetchFolders,
  createFolder,
  updateFolder,
  deleteFolder,
  assignSourceFolder,
  fetchChatThreads,
  fetchChatThread,
  createChatThread,
  createChatDiagram,
  sendChatMessage,
  materializeDemoSources,
  selectDemoSources,
  archiveSource,
  retrySource,
  archiveChatThread,
} as const

async function fetchChunks(
  sourceId: string,
  options?: FetchChunksOptions,
): Promise<ParsedChunkView[]> {
  if (options?.untilPageNumber != null) {
    const { chunks } = await fetchChunkPagesUntil(sourceId, options)
    return chunks
  }

  try {
    const searchParams = new URLSearchParams()
    if (options?.chunkType) searchParams.set("chunkType", options.chunkType)
    if (options?.jobResultId) searchParams.set("jobResultId", options.jobResultId)
    if (options?.namespace) searchParams.set("namespace", options.namespace)
    const query = searchParams.toString()
    const body = await workspaceRouteClient.getJson<{
      chunks?: ParsedChunkView[]
    }>(
      `/api/sources/${encodeURIComponent(sourceId)}/chunks${query ? `?${query}` : ""}`,
    )
    return Array.isArray(body.chunks) ? body.chunks : []
  } catch {
    return []
  }
}

async function fetchChunkPage(
  sourceId: string,
  page: number,
  options?: Pick<FetchChunksOptions, "chunkType" | "jobResultId" | "namespace">,
): Promise<SourceChunksResponse> {
  const searchParams = new URLSearchParams({
    page: String(page),
    pageSize: String(workspaceClientConfig.sourceChunkPageSize),
  })
  if (options?.chunkType) searchParams.set("chunkType", options.chunkType)
  if (options?.jobResultId) searchParams.set("jobResultId", options.jobResultId)
  if (options?.namespace) searchParams.set("namespace", options.namespace)
  const body = await workspaceRouteClient.getJson<SourceChunksResponse>(
    `/api/sources/${encodeURIComponent(sourceId)}/chunks?${searchParams.toString()}`,
  )

  return {
    chunks: Array.isArray(body.chunks) ? body.chunks : [],
    ...(typeof body.message === "string" ? { message: body.message } : {}),
    ...(body.isUnavailable === true ? { isUnavailable: true } : {}),
    ...(typeof body.message === "string" && body.isUnavailable !== true
      ? { isProcessing: true }
      : {}),
    pagination: body.pagination,
  }
}

async function fetchChunkPagesUntil(
  sourceId: string,
  options: FetchChunksOptions,
): Promise<{
  readonly chunks: ParsedChunkView[]
  readonly pages: SourceChunksResponse[]
}> {
  const pages: SourceChunksResponse[] = []
  const chunks: ParsedChunkView[] = []
  let page = 1
  let totalPages = 1

  do {
    const result = await fetchChunkPage(sourceId, page, {
      chunkType: options.chunkType,
      jobResultId: options.jobResultId,
      namespace: options.namespace,
    })
    pages.push(result)
    chunks.push(...(result.chunks ?? []))
    if (
      options.untilPageNumber != null &&
      chunksContainPage(chunks, options.untilPageNumber)
    ) {
      return { chunks, pages }
    }
    totalPages = result.pagination?.totalPages ?? 1
    page += 1
  } while (page <= totalPages)

  return { chunks, pages }
}

function chunksContainPage(
  chunks: readonly ParsedChunkView[],
  pageNumber: number,
): boolean {
  return chunks.some(
    (chunk) =>
      (chunk.pageAssets ?? []).some(
        (pageAsset) => pageAsset.pageNumber === pageNumber,
      ) || (chunk.pageNums ?? []).includes(pageNumber),
  )
}

async function fetchSources(): Promise<SourceView[]> {
  const body = await workspaceRouteClient.getJson<SourcesResponse>(
    workspaceClientKeys.sources,
  )
  return Array.isArray(body.sources) ? body.sources : []
}

function withProject(path: string, projectKey: string | undefined): string {
  return projectKey ? `${path}?${new URLSearchParams({ project: projectKey })}` : path
}

async function fetchChatThreads(projectKey?: string): Promise<ChatThreadView[]> {
  const body = await workspaceRouteClient.getJson<ChatThreadsResponse>(
    withProject(workspaceClientKeys.chatThreads, projectKey),
  )
  return Array.isArray(body.threads) ? body.threads : []
}

async function fetchChatThread(
  threadId: string,
  projectKey?: string,
): Promise<ChatThreadDetailResponse> {
  const body = await workspaceRouteClient.getJson<ChatThreadResponse>(
    withProject(`/api/chat/threads/${encodeURIComponent(threadId)}`, projectKey),
  )
  return { ...body, requestedThreadId: threadId }
}

function createChatThread(projectKey?: string): Promise<ChatThreadResponse> {
  return workspaceRouteClient.postJson<ChatThreadResponse>(
    withProject(workspaceClientKeys.chatThreads, projectKey),
    {},
  )
}

function createChatDiagram(
  input: ChatDiagramRequest,
): Promise<ChatDiagramResponse> {
  return workspaceRouteClient.postJson<ChatDiagramResponse>(
    workspaceClientKeys.chatDiagram,
    input,
  )
}

function sendChatMessage(
  input: ChatMessageRequest,
  projectKey?: string,
): Promise<ChatMessageResponse> {
  return workspaceRouteClient.postJson<ChatMessageResponse>(
    withProject(workspaceClientKeys.chat, projectKey),
    input,
  )
}

async function materializeDemoSources(
  input: MaterializeDemoSourcesRequest,
): Promise<SourceView[]> {
  const response = await workspaceRouteClient.postJsonWithStatus<
    SourcesResponse & { readonly message?: string }
  >(
    workspaceClientKeys.materializeDemoSources,
    input,
  )
  if (response.status < 200 || response.status >= 300) {
    throw new Error(
      response.body.message ?? "Demo sources could not be prepared right now.",
    )
  }
  const body = response.body
  return Array.isArray(body.sources) ? body.sources : []
}

async function selectDemoSources(
  input: MaterializeDemoSourcesRequest,
): Promise<SourceView[]> {
  const response = await workspaceRouteClient.postJsonWithStatus<SourcesResponse & { message?: string }>(
    workspaceClientKeys.selectDemoSources,
    input,
  )
  if (response.status < 200 || response.status >= 300) {
    throw new Error(response.body.message ?? "Demo sources could not be selected right now.")
  }
  if (!Array.isArray(response.body.sources)) {
    throw new Error("Demo selection returned an invalid source list.")
  }
  return response.body.sources
}

function archiveSource(sourceId: string): Promise<ArchiveResponse> {
  return workspaceRouteClient.patchJson(
    `/api/sources/${encodeURIComponent(sourceId)}`,
    {
      archived: true,
    },
  )
}

async function retrySource(sourceId: string): Promise<SourceView> {
  const response = await workspaceRouteClient.patchJsonWithStatus<
    RetrySourceResponse
  >(`/api/sources/${encodeURIComponent(sourceId)}`, {
    retry: true,
  })
  if (response.status < 200 || response.status >= 300) {
    throw new Error(response.body.message ?? "Source could not be retried.")
  }
  if (!response.body.source) {
    throw new Error("Source could not be retried.")
  }

  return response.body.source
}

function archiveChatThread(threadId: string, projectKey?: string): Promise<ArchiveResponse> {
  return workspaceRouteClient.patchJson(
    withProject(`/api/chat/threads/${encodeURIComponent(threadId)}`, projectKey),
    {
      archived: true,
    },
  )
}

async function fetchFolders(): Promise<FolderView[]> {
  const body = await workspaceRouteClient.getJson<FoldersResponse>(
    workspaceClientKeys.folders,
  )
  return Array.isArray(body.folders) ? body.folders : []
}

async function createFolder(
  input: CreateFolderRequest,
): Promise<FolderView> {
  const response = await workspaceRouteClient.postJsonWithStatus<FolderResponse>(
    workspaceClientKeys.folders,
    input,
  )
  if (response.status < 200 || response.status >= 300 || !response.body.folder) {
    throw new Error(response.body.message ?? "Folder could not be created.")
  }
  return response.body.folder
}

async function updateFolder(
  folderId: string,
  input: UpdateFolderRequest,
): Promise<FolderView> {
  const response = await workspaceRouteClient.patchJsonWithStatus<FolderResponse>(
    `/api/folders/${encodeURIComponent(folderId)}`,
    input,
  )
  if (response.status < 200 || response.status >= 300 || !response.body.folder) {
    throw new Error(response.body.message ?? "Folder could not be updated.")
  }
  return response.body.folder
}

async function deleteFolder(folderId: string): Promise<void> {
  const body = await workspaceRouteClient.deleteJson<{
    readonly archived?: boolean
    readonly message?: string
  }>(`/api/folders/${encodeURIComponent(folderId)}`, {})
  if (body.archived !== true) {
    throw new Error(body.message ?? "Folder could not be deleted.")
  }
}

async function assignSourceFolder(
  sourceId: string,
  folderId: string | null,
): Promise<SourceView> {
  const response = await workspaceRouteClient.patchJsonWithStatus<RetrySourceResponse>(
    `/api/sources/${encodeURIComponent(sourceId)}`,
    { folderId },
  )
  if (response.status < 200 || response.status >= 300 || !response.body.source) {
    throw new Error(response.body.message ?? "Source could not be moved.")
  }
  return response.body.source
}
