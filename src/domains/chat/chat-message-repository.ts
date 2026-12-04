import "server-only"

import { eq, sql } from "drizzle-orm"
import { Effect } from "effect"

import { chatCitationPersistence } from "./chat-citation-persistence"
import { chatThreadRepository } from "./chat-thread-repository"
import { deriveChatThreadTitle } from "./title"
import { DbClient } from "@/infrastructure/db"
import { chatMessages, chatThreads, type ChatMessage } from "@/infrastructure/db/schema"
import type {
  ChatArtifactView,
  ChatCitationView,
  CitationView,
  RetrievalResultView,
} from "@/domains/chat/types"
import type { ChatAgentTrace } from "./agent-trace"

type AppendChatMessageInput = {
  readonly threadId: string
  readonly role: "user" | "assistant"
  readonly content: string
  readonly citations?:
    | readonly (ChatCitationView | CitationView | RetrievalResultView)[]
    | null
  readonly artifacts?: readonly ChatArtifactView[] | null
  readonly agentTrace?: ChatAgentTrace | null
}

type ChatMessageRepository = {
  readonly listMessagesForThreadEffect: (
    workspaceId: string,
    threadId: string,
    officialProjectKey?: string,
  ) => Effect.Effect<ChatMessage[] | null, never, DbClient>
  readonly appendMessageToThreadEffect: (
    workspaceId: string,
    input: AppendChatMessageInput,
    officialProjectKey?: string,
  ) => Effect.Effect<ChatMessage | null, never, DbClient>
  readonly updateMessageCitationsEffect: (
    messageId: string,
    citations: CitationView[] | null,
  ) => Effect.Effect<ChatMessage | null, never, DbClient>
}

const listMessagesForThreadEffect: ChatMessageRepository["listMessagesForThreadEffect"] =
  (workspaceId: string, threadId: string, officialProjectKey?: string) =>
    Effect.gen(function* () {
      const thread = yield* chatThreadRepository.findThreadInWorkspaceEffect(
        workspaceId,
        threadId,
        officialProjectKey,
      )
      if (!thread) return null

      const db = yield* DbClient
      return yield* Effect.promise(() =>
        db
          .select()
          .from(chatMessages)
          .where(eq(chatMessages.threadId, threadId))
          .orderBy(chatMessages.createdAt),
      )
    })

const appendMessageToThreadEffect: ChatMessageRepository["appendMessageToThreadEffect"] =
  (workspaceId: string, input: AppendChatMessageInput, officialProjectKey?: string) =>
    Effect.gen(function* () {
      if (officialProjectKey) return yield* appendOfficialProjectMessage(workspaceId, input, officialProjectKey)
      const thread = yield* chatThreadRepository.findThreadInWorkspaceEffect(
        workspaceId,
        input.threadId,
      )
      if (!thread) return null

      const db = yield* DbClient
      return yield* Effect.promise(() =>
        db.transaction(async (tx) => {
          const [inserted] = await tx
            .insert(chatMessages)
            .values({
              threadId: input.threadId,
              role: input.role,
              content: input.content,
              citations: chatCitationPersistence.normalizeCitations(
                input.citations,
              ),
              artifacts: chatCitationPersistence.normalizeArtifacts(
                input.artifacts,
              ),
              agentTrace: input.agentTrace ?? null,
            })
            .returning()

          await tx
            .update(chatThreads)
            .set({
              updatedAt: sql`now()`,
              ...(input.role === "user" && !thread.title
                ? { title: deriveChatThreadTitle(input.content) }
                : {}),
            })
            .where(eq(chatThreads.id, input.threadId))

          return inserted ?? null
        }),
      )
    })

function appendOfficialProjectMessage(
  workspaceId: string,
  input: AppendChatMessageInput,
  projectKey: string,
): Effect.Effect<ChatMessage | null, never, DbClient> {
  return Effect.gen(function* () {
    const db = yield* DbClient
    const messageId: string = crypto.randomUUID()
    const title: string | null = input.role === "user" ? deriveChatThreadTitle(input.content) : null
    const citations = chatCitationPersistence.normalizeCitations(input.citations)
    const artifacts = chatCitationPersistence.normalizeArtifacts(input.artifacts)
    yield* Effect.promise(() => db.execute(sql`
      with active_thread as (
        update ${chatThreads} set updated_at = now(), title = coalesce(nullif(title, ''), ${title})
        where id = ${input.threadId}::uuid and workspace_id = ${workspaceId}::uuid
          and official_project_key = ${projectKey} and deleted_at is null
        returning id
      )
      insert into ${chatMessages} (id, thread_id, role, content, citations, artifacts, agent_trace)
      select ${messageId}::uuid, id, ${input.role}, ${input.content},
        ${citations ? JSON.stringify(citations) : null}::jsonb,
        ${artifacts ? JSON.stringify(artifacts) : null}::jsonb,
        ${input.agentTrace ? JSON.stringify(input.agentTrace) : null}::jsonb
      from active_thread
    `))
    const [message] = yield* Effect.promise(() => db.select().from(chatMessages).where(eq(chatMessages.id, messageId)).limit(1))
    return message ?? null
  })
}

const updateMessageCitationsEffect: ChatMessageRepository["updateMessageCitationsEffect"] =
  (messageId: string, citations: CitationView[] | null) =>
    Effect.gen(function* () {
      const db = yield* DbClient
      const [updated] = yield* Effect.promise(() =>
        db
          .update(chatMessages)
          .set({ citations })
          .where(eq(chatMessages.id, messageId))
          .returning(),
      )
      return updated ?? null
    })

export const chatMessageRepository: ChatMessageRepository = {
  listMessagesForThreadEffect,
  appendMessageToThreadEffect,
  updateMessageCitationsEffect,
}
