import { toSourceView } from "@/domains/sources/view"
import type { SourceView } from "@/domains/sources/types"
import type { Source } from "@/infrastructure/db/schema"
import { officialProjectDirectory } from "./directory"

export function toOfficialSourceView(input: {
  readonly projectKey: (typeof officialProjectDirectory.keys)[number]
  readonly source: Source
  readonly namespace: string
  readonly revisionKey: string
}): SourceView {
  return {
    ...toSourceView(input.source),
    id: officialProjectDirectory.getOfficialSourceId(input.projectKey, input.source.id),
    namespace: input.namespace,
    jobResultId: input.revisionKey,
  }
}
