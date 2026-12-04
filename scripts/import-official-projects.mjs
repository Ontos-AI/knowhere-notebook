import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { basename, dirname, extname, resolve } from "node:path"
import { BlobNotFoundError, head, put } from "@vercel/blob"

const REQUIRED_COUNTS = { research: 5, financial: 15 }
const MULTIPART_UPLOAD_THRESHOLD_BYTES = 100_000_000
const [action, manifestPath] = process.argv.slice(2)
const { NOTEBOOK_PUBLIC_URL, NOTEBOOK_OFFICIAL_PROJECTS_PUBLISH_TOKEN } = process.env

if (!NOTEBOOK_PUBLIC_URL || !NOTEBOOK_OFFICIAL_PROJECTS_PUBLISH_TOKEN ||
    !["stage", "publish"].includes(action) || (action === "stage" && !manifestPath)) {
  throw new Error("Set the Notebook URL and publish token, then run this script with stage <manifest.json> or publish.")
}

const endpoint = new URL("/api/projects/publish", NOTEBOOK_PUBLIC_URL)

async function submit(payload) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { authorization: `Bearer ${NOTEBOOK_OFFICIAL_PROJECTS_PUBLISH_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(payload),
  })
  const body = await response.json()
  if (!response.ok) throw new Error(`${response.status} ${body.message ?? "Publication request failed."}`)
  return body
}

async function stage(manifestFile) {
  const entries = JSON.parse(await readFile(manifestFile, "utf8"))
  if (!Array.isArray(entries) || entries.some((entry) => !entry || !Object.hasOwn(REQUIRED_COUNTS, entry.projectKey) ||
    typeof entry.file !== "string" || typeof entry.mimeType !== "string" ||
    typeof entry.hipoSourceId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(entry.hipoSourceId) ||
    typeof entry.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(entry.sha256))) {
    throw new Error("The manifest entries must contain projectKey, hipoSourceId, file, mimeType, and sha256.")
  }
  for (const [projectKey, expectedCount] of Object.entries(REQUIRED_COUNTS)) {
    const collection = entries.filter((entry) => entry.projectKey === projectKey)
    if (collection.length !== expectedCount || new Set(collection.map((entry) => entry.hipoSourceId)).size !== expectedCount) {
      throw new Error(`Expected ${expectedCount} distinct Hipo source identifiers for ${projectKey}.`)
    }
  }

  for (const entry of entries) {
    const contents = await readFile(resolve(dirname(manifestFile), entry.file))
    if (createHash("sha256").update(contents).digest("hex") !== entry.sha256) {
      throw new Error(`Original checksum mismatch for ${entry.projectKey}/${entry.hipoSourceId}.`)
    }
    const fileName = basename(entry.file)
    const pathname = `source-uploads/official-${entry.projectKey}-${entry.sha256}/document${extname(fileName).toLowerCase()}`
    const blob = await head(pathname).catch((error) => {
      if (!(error instanceof BlobNotFoundError)) throw error
      return put(pathname, contents, {
        access: "public",
        contentType: entry.mimeType,
        addRandomSuffix: false,
        multipart: contents.length > MULTIPART_UPLOAD_THRESHOLD_BYTES,
      })
    })
    const result = await submit({
      action: "import", projectKey: entry.projectKey, hipoSourceId: entry.hipoSourceId, sha256: entry.sha256,
      upload: { type: "blob", pathname: blob.pathname, url: blob.url, fileName, mimeType: entry.mimeType, sizeBytes: contents.length },
    })
    console.log(`${entry.projectKey}/${entry.hipoSourceId} ${result.status}`)
  }
}

if (action === "stage") await stage(manifestPath)
else console.log(await submit({ action: "publish" }))
