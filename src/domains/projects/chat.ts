import "server-only"

import { Either } from "effect"
import { parseChatRequestBody } from "@/domains/chat"
import type { ChatRepository, ChatTurnValue } from "@/domains/chat/service"
import { handleChatTurn } from "@/domains/chat/service"
import { chatThreadService } from "@/domains/chat/thread-service"
import { generateAgenticOutputManifest } from "@/domains/chat/prompt"
import { toChatMessageView, toChatThreadView } from "@/domains/chat/view"
import { notebookRequestContext } from "@/domains/workspace/request-context"
import { makeKnowhereClient } from "@/integrations/knowhere"
import { logger } from "@/lib/logger"
import { routeResult, type RouteResult } from "@/lib/route-result"
import { officialProjectDirectory } from "./directory"
import { isOfficialProjectRolloutEnabled } from "./is-official-project-rollout-enabled"
import { officialProjectRepository } from "./repository"
import { createOfficialProjectRetrieval } from "./retrieval"
import { toOfficialSourceView } from "./source-view"

type ProjectKey = (typeof officialProjectDirectory.keys)[number]
type Project = NonNullable<Awaited<ReturnType<typeof officialProjectRepository.findPublishedProject>>>
type Account = NonNullable<Awaited<ReturnType<typeof notebookRequestContext.getOptionalAuthenticated>>>
type ChatContext = { readonly projectKey: ProjectKey; readonly project: Project; readonly account: Account }

async function withProject(key: string, action: (context: ChatContext) => Promise<RouteResult>): Promise<RouteResult> {
  if (!isOfficialProjectRolloutEnabled() || !officialProjectDirectory.isProjectKey(key)) return routeResult.error(404, "Project not found.")
  try {
    const account: Account | null = await notebookRequestContext.getOptionalAuthenticated()
    if (!account) return routeResult.error(401, "Sign in to ask about this project.")
    const project: Project | null = await officialProjectRepository.findPublishedProject(key)
    if (!project) return routeResult.error(404, "Project not found.")
    return await action({ projectKey: key, project, account })
  } catch {
    logger.error("official project: chat request failed", { projectKey: key })
    return routeResult.error(503, "Project chat is temporarily unavailable.")
  }
}

async function answer(key: string, requestBody: unknown): Promise<RouteResult> {
  return withProject(key, async ({ projectKey, project, account }) => {
    const body = parseChatRequestBody(requestBody)
    if (!body.ok) return routeResult.error(body.status, body.message)
    if (body.value.folderId) return routeResult.badRequest("Official projects do not have private folders.")

    const apiKey: string | undefined = process.env.NOTEBOOK_OFFICIAL_PROJECTS_API_KEY
    if (!apiKey) return routeResult.error(503, "Project search is temporarily unavailable.")
    const projectSources = project.sources.flatMap(({ source, revisionKey }) => source.knowhereDocumentId ? [{
      ...source,
      id: officialProjectDirectory.getOfficialSourceId(projectKey, source.id),
      documentId: source.knowhereDocumentId,
      namespace: project.workspace.namespace,
      jobResultId: revisionKey,
    }] : [])
    const excluded: ReadonlySet<string> = new Set(body.value.excludedSourceIds)
    const revisions: ReadonlyMap<string, string> = new Map(projectSources
      .filter(({ id }) => !excluded.has(id))
      .map(({ documentId, jobResultId }): [string, string] => [documentId, jobResultId]))

    const result = await handleChatTurn({
      workspace: account.workspace,
      retrievalNamespace: project.workspace.namespace,
      sources: projectSources,
      question: body.value.question,
      threadId: body.value.threadId,
      useAgentic: body.value.useAgentic,
      excludedSourceIds: body.value.excludedSourceIds,
      retrieval: createOfficialProjectRetrieval({
        retrieval: makeKnowhereClient(apiKey).retrieval,
        namespace: project.workspace.namespace,
        revisions,
      }),
      generateAnswer: (input) => generateAgenticOutputManifest({
        ...input, workspaceId: account.workspace.id, skipWorkspaceMemory: true,
      }),
      repository: getThreadRepository(projectKey),
    })
    if (Either.isLeft(result)) return routeResult.error(result.left.status, result.left.message)
    const turn: ChatTurnValue = { ...result.right, citationSources: listSourceViews(projectKey, project) }
    return routeResult.ok(turn)
  })
}

function getThreadRepository(projectKey: ProjectKey): ChatRepository {
  return {
    ensureDefaultChatThread: (workspaceId) => chatThreadService.ensureDefault(workspaceId, projectKey),
    findChatThreadInWorkspace: (workspaceId, threadId) => chatThreadService.findInWorkspace(workspaceId, threadId, projectKey),
    listMessagesForThread: (workspaceId, threadId) => chatThreadService.listMessages(workspaceId, threadId, projectKey),
    appendMessageToThread: (workspaceId, input) => chatThreadService.appendMessage(workspaceId, input, projectKey),
  }
}

function listSourceViews(projectKey: ProjectKey, project: Project): ChatTurnValue["citationSources"] {
  return project.sources.map(({ source, revisionKey }) => toOfficialSourceView({
    projectKey, source, revisionKey, namespace: project.workspace.namespace,
  }))
}

export const officialProjectChat = {
  answer,
  listThreads: (key: string): Promise<RouteResult> => withProject(key, async ({ projectKey, account }) => {
    const threads = await chatThreadService.listForWorkspace(account.workspace.id, projectKey)
    return routeResult.ok({ threads: threads.map(toChatThreadView) })
  }),
  createThread: (key: string): Promise<RouteResult> => withProject(key, async ({ projectKey, account }) => {
    const thread = await chatThreadService.create(account.workspace.id, projectKey)
    return routeResult.ok({ thread: toChatThreadView(thread), messages: [] })
  }),
  getThread: (key: string, threadId: string): Promise<RouteResult> => withProject(key, async ({ projectKey, project, account }) => {
    const [thread, messages] = await Promise.all([
      chatThreadService.findInWorkspace(account.workspace.id, threadId, projectKey),
      chatThreadService.listMessages(account.workspace.id, threadId, projectKey),
    ])
    if (!thread || !messages) return routeResult.error(404, "Chat thread not found.")
    return routeResult.ok({
      thread: toChatThreadView(thread), messages: messages.map((message) => toChatMessageView(message)),
      citationSources: listSourceViews(projectKey, project),
    })
  }),
  archiveThread: (key: string, threadId: string): Promise<RouteResult> => withProject(key, async ({ projectKey, account }) => {
    const archived: boolean = await chatThreadService.softDelete(account.workspace.id, threadId, projectKey)
    return archived ? routeResult.ok({ id: threadId, archived }) : routeResult.error(404, "Chat thread not found.")
  }),
} as const
