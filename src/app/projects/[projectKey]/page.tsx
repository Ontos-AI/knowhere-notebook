import { notFound } from "next/navigation"
import { connection } from "next/server"
import { Suspense, type ReactElement } from "react"
import { WorkspaceShell } from "@/components/workspace-shell"
import { toChatMessageView, toChatThreadView } from "@/domains/chat/view"
import { chatThreadService } from "@/domains/chat/thread-service"
import { officialProjectDirectory } from "@/domains/projects/directory"
import { isOfficialProjectRolloutEnabled } from "@/domains/projects/is-official-project-rollout-enabled"
import { officialProjectRepository } from "@/domains/projects/repository"
import { toOfficialSourceView } from "@/domains/projects/source-view"
import { notebookRequestContext } from "@/domains/workspace/request-context"
import { logger } from "@/lib/logger"

type ProjectPageProps = { readonly params: Promise<{ readonly projectKey: string }> }

export default function ProjectPage(props: ProjectPageProps): ReactElement {
  return <Suspense><ProjectContent {...props} /></Suspense>
}

async function ProjectContent({ params }: ProjectPageProps): Promise<ReactElement> {
  await connection()
  const { projectKey } = await params
  if (!isOfficialProjectRolloutEnabled() || !officialProjectDirectory.isProjectKey(projectKey)) notFound()

  const [project, account, guest] = await Promise.all([
    officialProjectRepository.findPublishedProject(projectKey).catch(() => {
      logger.error("official project: directory read failed", { projectKey })
      return null
    }),
    notebookRequestContext.getOptionalAuthenticated(),
    notebookRequestContext.getGuest(officialProjectDirectory.getProjectPath(projectKey)),
  ])
  const sources = project?.sources.map(({ source, revisionKey }) => toOfficialSourceView({
    projectKey, source, revisionKey, namespace: project.workspace.namespace,
  })) ?? []
  const threads = project && account ? await chatThreadService.listForWorkspace(account.workspace.id, projectKey) : []
  const activeThreadId: string | null = threads[0]?.id ?? null
  const messages = account && activeThreadId ? await chatThreadService.listMessages(account.workspace.id, activeThreadId, projectKey) : []

  return (
    <WorkspaceShell
      key={projectKey}
      projectKey={projectKey}
      showOfficialProjects
      statusMessage={sources.length === 0 ? "This project is temporarily unavailable." : undefined}
      sources={sources}
      chunkViewDocumentId={sources[0]?.documentId ?? null}
      chatThreads={threads.map(toChatThreadView)}
      activeChatThreadId={activeThreadId}
      chatMessages={messages?.map((message) => toChatMessageView(message))}
      citationSources={sources}
      user={account ? { id: account.user.id, name: account.user.name ?? null, email: account.user.email ?? null } : undefined}
      workspace={account?.workspace}
      isGuest={!account}
      loginUrl={guest.loginUrl}
    />
  )
}
