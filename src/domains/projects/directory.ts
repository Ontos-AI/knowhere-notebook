const projects = {
  research: { label: "Research", sourceCount: 5 },
  financial: { label: "Financial", sourceCount: 15 },
} as const

type ProjectKey = keyof typeof projects

function isProjectKey(key: string): key is ProjectKey {
  return Object.hasOwn(projects, key)
}

function getProjectPath(key: ProjectKey): string {
  return `/projects/${key}`
}

function getOfficialSourceId(key: ProjectKey, sourceId: string): string {
  return `official-${key}-${sourceId}`
}

function parseOfficialSourceId(value: string): { projectKey: ProjectKey; sourceId: string } | null {
  const match: RegExpMatchArray | null = value.match(/^official-([a-z]+)-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/)
  const projectKey: string | undefined = match?.[1]
  const sourceId: string | undefined = match?.[2]
  if (!projectKey || !isProjectKey(projectKey) || !sourceId) return null
  return { projectKey, sourceId }
}

export const officialProjectDirectory = {
  projects,
  keys: ["research", "financial"] as const,
  isProjectKey,
  getProjectPath,
  getOfficialSourceId,
  parseOfficialSourceId,
} as const
