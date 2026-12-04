import { describe, expect, it, vi } from "vitest"
import { createOfficialProjectRetrieval } from "./retrieval"

describe("official project retrieval", () => {
  it("intersects requested IDs with the project and keeps only matching revisions", async () => {
    const query = vi.fn(async () => ({
      namespace: "notebook-official-research", query: "question", routerUsed: "search",
      answerText: "Unscoped summary", referencedChunks: [],
      results: [
        { documentId: "research", namespace: "notebook-official-research", jobResultId: "rev-1" },
        { documentId: "research", namespace: "notebook-official-research", jobResultId: "other-revision" },
        { documentId: "financial", namespace: "notebook-official-financial", jobResultId: "rev-1" },
        { documentId: "research", namespace: "private", jobResultId: "rev-1" },
      ].map((source) => ({ source, content: "evidence", chunkType: "text", score: 1 })),
    }))
    const retrieval = createOfficialProjectRetrieval({
      retrieval: { query }, namespace: "notebook-official-research", revisions: new Map([["research", "rev-1"]]),
    })

    const result = await retrieval.query({ query: "question", namespace: "private", includeDocumentIds: ["research", "financial"] })

    expect(query).toHaveBeenCalledWith(expect.objectContaining({ namespace: "notebook-official-research", includeDocumentIds: ["research"] }))
    expect(result.answerText).toBeNull()
    expect(result.results).toHaveLength(1)
    expect(result.results[0]?.source).toMatchObject({ documentId: "research", jobResultId: "rev-1" })
  })

  it("skips the service when the intersection is empty", async () => {
    const query = vi.fn()
    const retrieval = createOfficialProjectRetrieval({ retrieval: { query }, namespace: "research", revisions: new Map([["allowed", "rev"]]) })

    await expect(retrieval.query({ query: "question", includeDocumentIds: ["other"] })).resolves.toMatchObject({ results: [] })
    expect(query).not.toHaveBeenCalled()
  })
})
