import { BookOpen, RefreshCw } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ProjectDto } from '@server-manager/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useProjectReadme } from '@/hooks/use-queries';
import { cn } from '@/lib/utils';

export function ProjectReadmeTab({ project }: { project: ProjectDto }) {
  const readme = useProjectReadme(project.id);

  if (readme.isPending) {
    return (
      <Card className="space-y-3 p-5">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-11/12" />
        <Skeleton className="h-3 w-10/12" />
        <Skeleton className="h-40 w-full rounded-md" />
      </Card>
    );
  }

  if (readme.isError) {
    return (
      <div className="rounded-lg border border-line bg-panel/50">
        <EmptyState
          icon={BookOpen}
          title="Could not load README"
          description="The project directory may be unavailable or unreadable."
          action={
            <Button variant="secondary" size="sm" onClick={() => void readme.refetch()}>
              <RefreshCw className="h-3.5 w-3.5" />
              Try again
            </Button>
          }
        />
      </div>
    );
  }

  const data = readme.data;
  if (!data?.exists || data.content === null) {
    return (
      <div className="rounded-lg border border-line bg-panel/50">
        <EmptyState
          icon={BookOpen}
          title="No README found"
          description="Add a README.md, README.markdown, or README.txt to the project root and refresh."
          action={
            <Button variant="secondary" size="sm" onClick={() => void readme.refetch()}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex-row items-center justify-between space-y-0 border-b border-line/70 pb-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-line bg-elevated">
            <BookOpen className="h-3.5 w-3.5 text-subtle" />
          </div>
          <div className="min-w-0">
            <CardTitle className="truncate">{data.fileName}</CardTitle>
            <p className="mt-0.5 truncate font-mono text-[9px] text-subtle">
              {project.installDirectory}
            </p>
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => void readme.refetch()}
          aria-label="Refresh README"
          disabled={readme.isFetching}
        >
          <RefreshCw className={cn('h-3.5 w-3.5', readme.isFetching && 'animate-spin')} />
        </Button>
      </CardHeader>

      {data.truncated ? (
        <div className="border-b border-warning/20 bg-warning/[0.05] px-4 py-2 text-[10.5px] text-warning/90">
          Showing the first 512 KB of this README.
        </div>
      ) : null}

      <CardContent className="p-0">
        <article className="markdown-body px-5 py-5 sm:px-6">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              a: ({ href, children }) => (
                <a
                  href={href}
                  target={href?.startsWith('#') ? undefined : '_blank'}
                  rel={href?.startsWith('#') ? undefined : 'noreferrer noopener'}
                >
                  {children}
                </a>
              ),
            }}
          >
            {data.content}
          </ReactMarkdown>
        </article>
      </CardContent>
    </Card>
  );
}
