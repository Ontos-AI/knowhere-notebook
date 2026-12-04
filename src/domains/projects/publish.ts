import "server-only"

import { createHash, timingSafeEqual } from "node:crypto"
import { get } from "@vercel/blob"
import { startBackgroundReconciliation } from "@/domains/sources/background-reconcile"
import { enqueueParsedDocumentSync } from "@/domains/sources/parsed-document-sync-scheduler"
import { parseSourceBlobUploadBody, validateSourceBlobUploadInput, type SourceBlobUploadInput } from "@/domains/sources/blob-upload"
import { uploadSourceBlobToKnowhere } from "@/domains/sources/upload"
import { sourceWorkflowRuntime } from "@/domains/sources/workflow-runtime"
import { makeKnowhereClient } from "@/integrations/knowhere"
import { logger } from "@/lib/logger"
import { routeResult, type RouteResult } from "@/lib/route-result"
import { officialProjectDirectory } from "./directory"
import { officialProjectPublishRepository } from "./publish-repository"

function isPublisher(request: Request): boolean {
  const token: string | undefined = process.env.NOTEBOOK_OFFICIAL_PROJECTS_PUBLISH_TOKEN
  if (!token) return false
  const actual: Buffer = Buffer.from(request.headers.get("authorization") ?? "")
  const expected: Buffer = Buffer.from(`Bearer ${token}`)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

async function matchesOriginal(upload: SourceBlobUploadInput, sha256: string): Promise<boolean> {
  const blob = await get(upload.url, { access: "public" })
  if (blob?.statusCode !== 200 || blob.blob.size !== upload.sizeBytes) return false
  const hash = createHash("sha256")
  const reader = blob.stream.getReader()
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) return hash.digest("hex") === sha256
      hash.update(part.value)
    }
  } finally {
    reader.releaseLock()
  }
}

async function importOriginal(key: string, body: unknown): Promise<RouteResult> {
  if (!officialProjectDirectory.isProjectKey(key)) return routeResult.error(404, "Project not found.")
  if (typeof body !== "object" || body === null || !("hipoSourceId" in body) || !("sha256" in body)) {
    return routeResult.badRequest("A Hipo source identifier and SHA-256 checksum are required.")
  }
  const { hipoSourceId, sha256 } = body
  if (typeof hipoSourceId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(hipoSourceId) ||
      typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) {
    return routeResult.badRequest("The Hipo source identifier or SHA-256 checksum is invalid.")
  }
  const upload = parseSourceBlobUploadBody(body)
  if (!upload) return routeResult.badRequest("An uploaded original is required.")
  const validation = validateSourceBlobUploadInput(upload)
  if (!validation.ok) return routeResult.badRequest(validation.message)

  const apiKey: string | undefined = process.env.NOTEBOOK_OFFICIAL_PROJECTS_API_KEY
  if (!apiKey || !process.env.QSTASH_TOKEN) return routeResult.error(503, "Official project processing is not configured.")
  if (!await matchesOriginal(upload, sha256)) return routeResult.badRequest("The uploaded original does not match the checksum.")

  const prepared = await officialProjectPublishRepository.prepareImport({ key, hipoSourceId, sha256, upload })
  if (prepared.kind === "conflict") return routeResult.error(409, prepared.message)
  const { workspace } = prepared
  const original: SourceBlobUploadInput = {
    pathname: prepared.source.originalBlobPathname ?? upload.pathname,
    url: prepared.source.originalBlobUrl ?? upload.url,
    fileName: prepared.source.title,
    mimeType: prepared.source.mimeType,
    sizeBytes: prepared.source.sizeBytes,
  }
  const source = prepared.kind === "existing" ? prepared.source : await uploadSourceBlobToKnowhere(workspace, original, {
    knowhere: makeKnowhereClient(apiKey),
    namespace: workspace.namespace,
    repository: {
      ...sourceWorkflowRuntime.createUploadRepository(),
      createUploadingSource: async () => prepared.source,
    },
  })
  if (source.status === "parsing") await startBackgroundReconciliation(workspace.id, source.id, apiKey)
  if (source.status === "failed") return routeResult.error(502, "The original could not be submitted for parsing.")
  if (source.status === "ready" && source.knowhereDocumentId) {
    const result = await officialProjectPublishRepository.getParseResult(source.id)
    if (result?.syncStatus !== "completed") {
      await enqueueParsedDocumentSync({
        workspaceId: workspace.id, sourceId: source.id, documentId: source.knowhereDocumentId,
        apiKey, revisionKey: result?.revisionKey ?? source.knowhereJobId ?? undefined,
      })
    }
  }
  logger.info("official project: original registered", { projectKey: key, hipoSourceId, sourceId: source.id, status: source.status })
  return routeResult.ok({ sourceId: source.id, status: source.status }, source.status === "ready" ? 200 : 202)
}

async function handlePublishRequest(request: Request): Promise<RouteResult> {
  if (!isPublisher(request)) return routeResult.error(404, "Not found.")
  const body = await routeResult.readJsonOrNull(request)
  if (typeof body !== "object" || body === null || !("action" in body)) return routeResult.badRequest("An action is required.")
  try {
    if (body.action === "import" && "projectKey" in body && typeof body.projectKey === "string") {
      return await importOriginal(body.projectKey, body)
    }
    if (body.action === "publish") {
      if (!await officialProjectPublishRepository.publishProjects()) {
        return routeResult.error(409, "Research and Financial must both have their complete sets of ready originals and snapshots.")
      }
      logger.info("official projects: published", { projects: officialProjectDirectory.keys })
      return routeResult.ok({ published: true })
    }
    return routeResult.badRequest("Unsupported publication action.")
  } catch {
    logger.error("official projects: publication request failed")
    return routeResult.error(503, "The official project request could not be completed.")
  }
}

export const officialProjectPublisher = { handlePublishRequest } as const
