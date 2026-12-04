import { Cause, Effect, Either } from "effect"

import {
  answerQuestionWithRetrieval,
  type AnswerQuestionInput,
  type ChatHistoryMessage,
  type GenerateAnswer,
  type RetrievalClient,
} from "."
import type { SourceView } from "@/domains/sources/types"
import type { ChatSource } from "./contracts"
import { toChatMessageView } from "./view"
import type { ChatMessage, ChatThread, Workspace } from "@/infrastructure/db/schema"
import { sharedLibraryNamespace } from "@/domains/sources/namespace"
import type {
  ChatArtifactView,
  ChatCitationView,
  ChatMessageView,
} from "@/domains/chat/types"
import type { ChatAgentTrace } from "./agent-trace"

export type ChatRepository = {
  ensureDefaultChatThread(workspaceId: string): Promise<ChatThread>
  findChatThreadInWorkspace(
    workspaceId: string,
    threadId: string,
  ): Promise<ChatThread | null>
  listMessagesForThread(
    workspaceId: string,
    threadId: string,
  ): Promise<ChatMessage[] | null>
  appendMessageToThread(
    workspaceId: string,
    input: {
      threadId: string
      role: "user" | "assistant"
      content: string
      citations?: readonly ChatCitationView[] | null
      artifacts?: readonly ChatArtifactView[] | null
      agentTrace?: ChatAgentTrace | null
    },
  ): Promise<ChatMessage | null>
}

export type ChatTurnError =
  | { _tag: "NoReadySources"; message: string; status: 409 }
  | { _tag: "NoSelectedSources"; message: string; status: 409 }
  | { _tag: "ThreadNotFound"; message: string; status: 404 }

const noReadySources = {
  _tag: "NoReadySources" as const,
  message: "Upload and process a document before asking questions.",
  status: 409 as const,
}

const threadNotFound = {
  _tag: "ThreadNotFound" as const,
  message: "Chat thread not found.",
  status: 404 as const,
}

export type ChatTurnValue = {
  threadId: string
  messages: [ChatMessageView, ChatMessageView]
  citationSources?: readonly SourceView[]
}

type ChatTurnInput = {
  workspace: Workspace
  retrievalNamespace?: string
  sources: readonly ChatSource[]
  question: string
  threadId?: string
  useAgentic?: boolean
  excludedSourceIds: readonly string[]
  retrievalPreparationFailures?: AnswerQuestionInput["retrievalPreparationFailures"]
  excludedWorkspaceDemoDocumentIds?: readonly string[]
  folderId?: string
  resolveFolderScopeSourceIds?: (
    workspaceId: string,
    folderId: string,
  ) => Promise<readonly string[]>
  retrieval: RetrievalClient
  knowledge?: AnswerQuestionInput["knowledge"]
  generateAnswer: GenerateAnswer
  hardenChatAssetUrl?: AnswerQuestionInput["hardenChatAssetUrl"]
  hardenMediaAssetUrls?: AnswerQuestionInput["hardenMediaAssetUrls"]
  resolveConnectedAssets?: AnswerQuestionInput["resolveConnectedAssets"]
  repository: ChatRepository
}

/** Wrap a Promise as an Effect, treating rejections as defects. */
const tryPromiseOrDie = <A>(f: () => Promise<A>) =>
  Effect.tryPromise(f).pipe(Effect.catchAllCause((cause) => Effect.die(Cause.squash(cause))))

export const handleChatTurnEffect = (input: ChatTurnInput) =>
  Effect.gen(function* () {
    const readySources = input.sources.filter(
      (source) => source.status === "ready" && source.knowhereDocumentId && (!source.demoKey || source.namespace === "__knowhere_demo__"),
    )
    if (readySources.length === 0) {
      return yield* Effect.fail(noReadySources)
    }

    const folderScopeSourceIds = yield* resolveFolderScopeSourceIdsEffect(input)
    const excludedSourceIds: ReadonlySet<string> = new Set(input.excludedSourceIds)
    const hasSelectedReadySource: boolean = readySources.some((source) => !excludedSourceIds.has(source.id) &&
      (folderScopeSourceIds === undefined || (!source.demoKey && folderScopeSourceIds.includes(source.id))))
    if (!hasSelectedReadySource) {
      return yield* Effect.fail({ _tag: "NoSelectedSources" as const, status: 409 as const,
        message: "Select at least one ready source before asking questions." })
    }

    const thread = input.threadId
      ? yield* tryPromiseOrDie(() =>
          input.repository.findChatThreadInWorkspace(
            input.workspace.id,
            input.threadId!,
          ),
        )
      : yield* tryPromiseOrDie(() =>
          input.repository.ensureDefaultChatThread(input.workspace.id),
        )
    if (!thread) {
      return yield* Effect.fail(threadNotFound)
    }

    const previousMessages = yield* tryPromiseOrDie(() =>
      input.repository.listMessagesForThread(input.workspace.id, thread.id),
    )
    if (!previousMessages) {
      return yield* Effect.fail(threadNotFound)
    }
    const chatHistoryMessages = toChatHistoryMessages(previousMessages)

    const userMessage = yield* tryPromiseOrDie(() =>
      input.repository.appendMessageToThread(input.workspace.id, {
        threadId: thread.id,
        role: "user",
        content: input.question,
      }),
    )
    if (!userMessage) {
      return yield* Effect.fail(threadNotFound)
    }

    const answer = yield* answerQuestionWithRetrieval({
      question: input.question,
      workspaceId: input.retrievalNamespace ? undefined : input.workspace.id,
      namespace: input.retrievalNamespace ?? input.workspace.namespace,
      namespaces: input.retrievalNamespace ? [input.retrievalNamespace] : [sharedLibraryNamespace],
      sources: readySources,
      retrievalPreparationFailures: input.retrievalPreparationFailures,
      excludedWorkspaceDemoDocumentIds: [...new Set([
        ...(input.excludedWorkspaceDemoDocumentIds ?? []),
        ...input.sources.flatMap((source) => source.demoKey && source.namespace !== "__knowhere_demo__" && source.knowhereDocumentId ? [source.knowhereDocumentId] : []),
      ])],
      useAgentic: input.useAgentic ?? true,
      excludedSourceIds: input.excludedSourceIds,
      folderScopeSourceIds,
      retrieval: input.retrieval,
      knowledge: input.knowledge,
      generateAnswer: input.generateAnswer,
      hardenChatAssetUrl: input.hardenChatAssetUrl,
      hardenMediaAssetUrls: input.hardenMediaAssetUrls,
      ...(input.resolveConnectedAssets
        ? { resolveConnectedAssets: input.resolveConnectedAssets }
        : {}),
      messages: chatHistoryMessages,
    }).pipe(Effect.catchAllCause((cause) => Effect.die(Cause.squash(cause))))

    const assistantMessage = yield* tryPromiseOrDie(() =>
      input.repository.appendMessageToThread(input.workspace.id, {
        threadId: thread.id,
        role: "assistant",
        content: answer.answer,
        citations: answer.citations,
        artifacts: answer.artifacts,
        agentTrace: answer.agentTrace,
      }),
    )
    if (!assistantMessage) {
      return yield* Effect.fail(threadNotFound)
    }

    return {
      threadId: thread.id,
      messages: [
        toChatMessageView(userMessage),
        { ...toChatMessageView(assistantMessage, answer.citations, answer.artifacts),
          ...(answer.retrievalWarnings ? { retrievalWarnings: answer.retrievalWarnings } : {}) },
      ] as [ChatMessageView, ChatMessageView],
    }
  })

/**
 * Public API: returns Either for Next.js boundary callers that pattern-match
 * on the result. Internally uses Effect for structured error handling.
 */
export async function handleChatTurn(
  input: ChatTurnInput,
): Promise<Either.Either<ChatTurnValue, ChatTurnError>> {
  return Effect.runPromise(Effect.either(handleChatTurnEffect(input)))
}

const resolveFolderScopeSourceIdsEffect = (input: ChatTurnInput) =>
  Effect.gen(function* () {
    if (!input.folderId) return undefined
    if (!input.resolveFolderScopeSourceIds) return []
    return yield* tryPromiseOrDie(() =>
      input.resolveFolderScopeSourceIds!(input.workspace.id, input.folderId!),
    )
  })

function toChatHistoryMessages(
  messages: readonly ChatMessage[],
): ChatHistoryMessage[] {
  return messages.map((message): ChatHistoryMessage => {
    const view = toChatMessageView(message)
    return {
      role: view.role,
      content: view.content,
      citations: view.citations,
    }
  })
}
