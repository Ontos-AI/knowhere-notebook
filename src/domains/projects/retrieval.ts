import type { RetrievalQueryParams, RetrievalQueryResponse } from "@ontos-ai/knowhere-sdk"
import type { RetrievalClient } from "@/domains/chat/contracts"
import { decodeNotebookRetrievalResponse } from "@/domains/chat/retrieval-response"

export function createOfficialProjectRetrieval(input: {
  readonly retrieval: RetrievalClient
  readonly namespace: string
  readonly revisions: ReadonlyMap<string, string>
}): RetrievalClient {
  return {
    async query(params: RetrievalQueryParams): Promise<RetrievalQueryResponse> {
      const requested: ReadonlySet<string> | undefined = params.includeDocumentIds === undefined
        ? undefined : new Set(params.includeDocumentIds)
      const excluded: ReadonlySet<string> = new Set(params.excludeDocumentIds)
      const includeDocumentIds: string[] = [...input.revisions.keys()].filter((id) =>
        !excluded.has(id) && (!requested || requested.has(id)),
      )
      if (includeDocumentIds.length === 0) {
        return { query: params.query, namespace: input.namespace, routerUsed: "scoped", answerText: null, results: [], referencedChunks: [] }
      }

      const response = decodeNotebookRetrievalResponse(await input.retrieval.query({
        ...params,
        namespace: input.namespace,
        includeDocumentIds,
      }))
      const allowed: ReadonlySet<string> = new Set(includeDocumentIds)
      return {
        query: response.query,
        namespace: input.namespace,
        routerUsed: response.routerUsed,
        answerText: null,
        results: response.results.filter(({ source, metadata }) => typeof source.documentId === "string" &&
          allowed.has(source.documentId) && metadata?.namespace === input.namespace &&
          metadata?.jobResultId === input.revisions.get(source.documentId)),
        referencedChunks: [],
      }
    },
  }
}
