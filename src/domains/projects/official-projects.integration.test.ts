import { describe, expect, it, vi } from "vitest"
import { drizzle } from "drizzle-orm/postgres-js"
import { eq } from "drizzle-orm"
import postgres from "postgres"
import { officialProjectDirectory } from "./directory"
import { officialProjectPublishRepository } from "./publish-repository"
import { officialProjectRepository } from "./repository"
import { chatThreadService } from "@/domains/chat/thread-service"
import { workspaceService } from "@/domains/workspace/service"
import { sourceParseResults, sources } from "@/infrastructure/db/schema"

const databaseUrl: string | undefined = process.env.TEST_OFFICIAL_PROJECT_DATABASE_URL

describe.skipIf(!databaseUrl)("official projects in Postgres", () => {
  it("stages one row per original, publishes complete libraries and isolates chats", async () => {
    if (!databaseUrl) throw new Error("A disposable migrated database is required.")
    vi.stubEnv("DATABASE_URL", databaseUrl)
    vi.stubEnv("DATABASE_DRIVER", "pg")
    const postgresClient = postgres(databaseUrl)
    const db = drizzle(postgresClient)
    try {
      expect(await officialProjectPublishRepository.publishProjects()).toBe(false)
      for (const key of officialProjectDirectory.keys) {
        for (let i = 0; i < officialProjectDirectory.projects[key].sourceCount; i += 1) {
          const input = {
            key, hipoSourceId: `hipo-${key}-${i}`, sha256: "a".repeat(64),
            upload: { fileName: `Report ${i}.pdf`, mimeType: "application/pdf", sizeBytes: 1, url: "https://example.test/original.pdf", pathname: "source-uploads/example/document.pdf" },
          }
          const [first, second] = await Promise.all([
            officialProjectPublishRepository.prepareImport(input),
            officialProjectPublishRepository.prepareImport(input),
          ])
          if (first.kind === "conflict" || second.kind === "conflict") throw new Error("Import failed.")
          expect([first.kind, second.kind].sort()).toEqual(["existing", "owned"])
          expect(first.source.id).toBe(second.source.id)
          await db.update(sources).set({ status: "ready", knowhereDocumentId: `doc-${key}-${i}` }).where(eq(sources.id, first.source.id))
          await db.insert(sourceParseResults).values({ sourceId: first.source.id, revisionKey: "revision", syncStatus: "completed", assetUrls: {} })
        }
      }
      expect(await officialProjectRepository.findPublishedProject("research")).toBeNull()
      expect(await officialProjectPublishRepository.publishProjects()).toBe(true)
      expect(await officialProjectPublishRepository.publishProjects()).toBe(true)
      const research = await officialProjectRepository.findPublishedProject("research")
      const financial = await officialProjectRepository.findPublishedProject("financial")
      expect(research?.sources).toHaveLength(5)
      expect(financial?.sources).toHaveLength(15)
      expect(research?.workspace.userId).toBeNull()
      expect(research?.workspace.namespace).not.toBe(financial?.workspace.namespace)

      const personal = await workspaceService.ensureWorkspace("official-project-tests-user")
      const other = await workspaceService.ensureWorkspace("official-project-tests-other")
      const thread = await chatThreadService.create(personal.id, "research")
      const message = { threadId: thread.id, role: "user" as const, content: "A research question" }
      expect(await chatThreadService.appendMessage(other.id, message, "research")).toBeNull()
      expect(await chatThreadService.appendMessage(personal.id, message, "financial")).toBeNull()
      expect(await chatThreadService.appendMessage(personal.id, message, "research")).toMatchObject({ content: message.content })
      expect(await chatThreadService.listForWorkspace(personal.id)).toEqual([])
      expect(await chatThreadService.listMessages(personal.id, thread.id, "research")).toHaveLength(1)
      expect(await chatThreadService.listMessages(personal.id, thread.id, "financial")).toBeNull()
    } finally {
      await postgresClient.end()
      vi.unstubAllEnvs()
    }
  }, 25_000)
})
