import "server-only"

import { databaseRuntime } from "@/domains/workspace/database-runtime"
import { demoView } from "@/domains/demo/view"
import { chatRepository } from "./repository"
import type { ChatMessage, ChatThread } from "@/infrastructure/db/schema"
import type { DemoCatalog } from "@/integrations/knowhere-demo"
import type {
  ChatArtifactView,
  ChatCitationView,
  CitationView,
  RetrievalResultView,
} from "./types"
import type { ChatAgentTrace } from "./agent-trace"

type AppendMessageInput = {
  readonly threadId: string
  readonly role: "user" | "assistant"
  readonly content: string
  readonly citations?:
    | readonly (ChatCitationView | CitationView | RetrievalResultView)[]
    | null
  readonly artifacts?: readonly ChatArtifactView[] | null
  readonly agentTrace?: ChatAgentTrace | null
}

type DemoChatThreadSeed = {
  readonly thread: ChatThread
  readonly messages: ChatMessage[]
}

type ChatThreadService = {
  readonly findInWorkspace: (
    workspaceId: string,
    threadId: string,
    officialProjectKey?: string,
  ) => Promise<ChatThread | null>
  readonly listForWorkspace: (workspaceId: string, officialProjectKey?: string) => Promise<ChatThread[]>
  readonly create: (workspaceId: string, officialProjectKey?: string) => Promise<ChatThread>
  readonly ensureDefault: (workspaceId: string, officialProjectKey?: string) => Promise<ChatThread>
  readonly ensureDemo: (
    workspaceId: string,
    catalog: DemoCatalog,
  ) => Promise<DemoChatThreadSeed | null>
  readonly listMessages: (
    workspaceId: string,
    threadId: string,
    officialProjectKey?: string,
  ) => Promise<ChatMessage[] | null>
  readonly softDelete: (
    workspaceId: string,
    threadId: string,
    officialProjectKey?: string,
  ) => Promise<boolean>
  readonly appendMessage: (
    workspaceId: string,
    input: AppendMessageInput,
    officialProjectKey?: string,
  ) => Promise<ChatMessage | null>
}

const seededDemoChatKey = "knowhere-demo-chat"

const findInWorkspace: ChatThreadService["findInWorkspace"] = (
  workspaceId: string,
  threadId: string,
  officialProjectKey?: string,
) =>
  databaseRuntime.runPromise(
    chatRepository.findThreadInWorkspaceEffect(workspaceId, threadId, officialProjectKey),
  )

const listForWorkspace: ChatThreadService["listForWorkspace"] = (
  workspaceId: string,
  officialProjectKey?: string,
) =>
  databaseRuntime.runPromise(
    chatRepository.listThreadsForWorkspaceEffect(workspaceId, officialProjectKey),
  )

const create: ChatThreadService["create"] = (workspaceId: string, officialProjectKey?: string) =>
  databaseRuntime.runPromise(chatRepository.createThreadEffect(workspaceId, officialProjectKey))

const ensureDefault: ChatThreadService["ensureDefault"] = (
  workspaceId: string,
  officialProjectKey?: string,
) =>
  databaseRuntime.runPromise(
    chatRepository.ensureDefaultThreadEffect(workspaceId, officialProjectKey),
  )

const ensureDemo: ChatThreadService["ensureDemo"] = (
  workspaceId: string,
  catalog: DemoCatalog,
) => {
  const messages = demoView.toChatMessages(catalog)
  const firstUserMessage = messages.find((message) => message.role === "user")
  if (!firstUserMessage) return Promise.resolve(null)

  return databaseRuntime.runPromise(
    chatRepository.ensureDemoThreadEffect(workspaceId, {
      demoKey: seededDemoChatKey,
      title: firstUserMessage.content,
      messages,
    }),
  )
}

const listMessages: ChatThreadService["listMessages"] = (
  workspaceId: string,
  threadId: string,
  officialProjectKey?: string,
) =>
  databaseRuntime.runPromise(
    chatRepository.listMessagesForThreadEffect(workspaceId, threadId, officialProjectKey),
  )

const softDelete: ChatThreadService["softDelete"] = (
  workspaceId: string,
  threadId: string,
  officialProjectKey?: string,
) =>
  databaseRuntime.runPromise(
    chatRepository.softDeleteThreadEffect(workspaceId, threadId, officialProjectKey),
  )

const appendMessage: ChatThreadService["appendMessage"] = (
  workspaceId: string,
  input: AppendMessageInput,
  officialProjectKey?: string,
) =>
  databaseRuntime.runPromise(
    chatRepository.appendMessageToThreadEffect(workspaceId, input, officialProjectKey),
  )

export const chatThreadService: ChatThreadService = {
  findInWorkspace,
  listForWorkspace,
  create,
  ensureDefault,
  ensureDemo,
  listMessages,
  softDelete,
  appendMessage,
}
