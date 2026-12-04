import "server-only"

export function isOfficialProjectRolloutEnabled(): boolean {
  return process.env.NOTEBOOK_OFFICIAL_PROJECTS_ENABLED === "true"
}
