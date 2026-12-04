import { Effect } from "effect"

import { CHAT_MODEL } from "@/lib/ai"
import { logger } from "@/lib/logger"
import type { ChatCitationView } from "@/domains/chat/types"
import {
  runAgentHarness,
  type AgentTurn,
  type AgentTurnInput,
  type HarnessRunResult,
  type KnowhereToolRuntime,
  type MemoryToolRuntime,
  type ResolveConnectedAssets,
} from "@/agent-harness"
import type {
  ChatSource,
  ChatHistoryMessage,
  SearchSources,
} from "./contracts"
import {
  emptyFolderSearchMessage,
  isEmptyFolderScope,
} from "./retrieval"
import {
  getWorkspaceProfile,
  searchRelevantAgentFeedback,
} from "@/integrations/memento/client"
import { mementoMemoryTools } from "@/integrations/memento/memory-tools"
import { notebookKnowhereTools } from "./knowhere-tools"

const RECENT_CONTEXT_MESSAGE_LIMIT = 8
const CONTEXT_CONTENT_CHAR_LIMIT = 900
const emptyMemoryTools: MemoryToolRuntime = {
  search: async ({ query }) => ({ query, items: [] }),
}

type GenerateAgenticOutputManifestInput = {
  workspaceId: string
  skipWorkspaceMemory?: boolean
  question: string
  messages: readonly ChatHistoryMessage[]
  sources: readonly ChatSource[]
  excludedSourceIds: readonly string[]
  searchSources: SearchSources
  knowhereTools?: KnowhereToolRuntime
  resolveConnectedAssets?: ResolveConnectedAssets
  folderScopeSourceIds?: readonly string[]
}

export const generateAgenticOutputManifestEffect = (
  input: GenerateAgenticOutputManifestInput,
): Effect.Effect<HarnessRunResult, unknown> =>
  Effect.gen(function* () {
    if (!process.env.AI_GATEWAY_API_KEY) {
      return yield* Effect.die(
        new Error(
          "AI_GATEWAY_API_KEY environment variable is required. " +
            "Set it in your .env.local file.",
        ),
      )
    }

    const turn = buildNotebookHarnessTurn(input)
    logger.info("chat-agent: harness request", {
      operation: "generateAgenticOutputManifest.initial",
      model: CHAT_MODEL,
      surface: turn.surface,
      recentTurnCount: turn.recentTurns.length,
      messageCharLength: turn.userText.length,
    })

    const [profile, agentFeedbackLessons] = input.skipWorkspaceMemory ? [undefined, undefined] as const : yield* Effect.tryPromise(() =>
      Promise.all([
        getWorkspaceProfile(input.workspaceId),
        searchRelevantAgentFeedback({
          workspaceId: input.workspaceId,
          query: input.question,
        }),
      ]),
    )

    const result = yield* Effect.tryPromise(() =>
      runAgentHarness({
        model: CHAT_MODEL,
        turn,
        knowhereTools:
          input.knowhereTools ??
          notebookKnowhereTools.createRuntime({
            searchSources: input.searchSources,
            sources: input.sources,
          }),
        memoryTools: input.skipWorkspaceMemory ? emptyMemoryTools : mementoMemoryTools.createRuntime({ workspaceId: input.workspaceId }),
        profile,
        agentFeedbackLessons,
        ...(input.resolveConnectedAssets
          ? { resolveConnectedAssets: input.resolveConnectedAssets }
          : {}),
      }),
    )

    logger.info("chat-agent: harness response", {
      operation: "generateAgenticOutputManifest.final",
      model: CHAT_MODEL,
      answerLength: result.manifest.text.length,
      citationCount: result.manifest.citations.length,
      artifactCount: result.manifest.artifacts.length,
      unresolvedCount: result.manifest.unresolved.length,
      finalized: result.trace.finalized,
      intentTask: result.trace.intent?.task ?? null,
      carryHistory: result.trace.contextPolicy?.carryHistory ?? null,
    })
    return result
  })

export async function generateAgenticOutputManifest(
  input: GenerateAgenticOutputManifestInput,
): Promise<HarnessRunResult> {
  return Effect.runPromise(generateAgenticOutputManifestEffect(input))
}

function buildNotebookHarnessTurn(
  input: GenerateAgenticOutputManifestInput,
): AgentTurnInput {
  return {
    surface: "notebook_chat",
    userText: input.question,
    recentTurns: buildNotebookHarnessRecentTurns(input.messages),
    ...(isEmptyFolderScope(input.folderScopeSourceIds, input.sources)
      ? { localContext: emptyFolderSearchMessage }
      : {}),
    outputCapabilities: {
      text: true,
      image: true,
      table: true,
    },
  }
}

function buildNotebookHarnessRecentTurns(
  messages: readonly ChatHistoryMessage[],
): AgentTurn[] {
  return messages.slice(-RECENT_CONTEXT_MESSAGE_LIMIT).map((message, index) => ({
    id: `history_${Math.max(messages.length - RECENT_CONTEXT_MESSAGE_LIMIT, 0) + index + 1}`,
    role: message.role,
    contentPreview: truncateContextText(message.content),
    content: message.content,
    citationLabels: getCitationLabels(message.citations ?? []),
  }))
}

function getCitationLabels(
  citations: readonly ChatCitationView[],
): readonly string[] {
  return formatCitationContext(citations)
    .split(";")
    .map((label) => label.trim())
    .filter((label) => label.length > 0)
}

function formatCitationContext(
  citations: readonly ChatCitationView[],
): string {
  const labels = citations
    .map((citation): string | null => {
      const sourceName = citation.source.sourceFileName
      const sectionPath = citation.source.sectionPath
      if (!sourceName && !sectionPath) return null
      return [sourceName, sectionPath].filter(Boolean).join(" / ")
    })
    .filter((label): label is string => label !== null)

  return Array.from(new Set(labels)).slice(0, 4).join("; ")
}

function truncateContextText(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim()
  if (normalized.length <= CONTEXT_CONTENT_CHAR_LIMIT) return normalized
  return `${normalized.slice(0, CONTEXT_CONTENT_CHAR_LIMIT)}...`
}
