import { marked } from 'marked';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { navigate } from '../hooks/useRoute';
import { fetchGuideIndex, fetchGuideSection, type GuideSection } from '../lib/guide';

/**
 * In-app guide reader (docs/plan.md M7 #5): slices of docs/ffmpeg.md rendered
 * where the confusion happens. The entry only exists when the build shipped the
 * guide, so a dev/source build never shows a dead link.
 */
export function GuidePage({ section, onBack }: { section: string | null; onBack: () => void }) {
  const [index, setIndex] = useState<GuideSection[] | null | undefined>(undefined);
  const [markdown, setMarkdown] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    void fetchGuideIndex().then((sections) => {
      if (live) {
        setIndex(sections);
      }
    });
    return () => {
      live = false;
    };
  }, []);

  const active = section ?? index?.[0]?.name ?? null;

  useEffect(() => {
    if (active === null) {
      return;
    }
    let live = true;
    setMarkdown(null);
    setFailed(false);
    void fetchGuideSection(active).then((text) => {
      if (!live) {
        return;
      }
      if (text === null) {
        setFailed(true);
      } else {
        setMarkdown(text);
      }
    });
    return () => {
      live = false;
    };
  }, [active]);

  const html = useMemo(
    () => (markdown === null ? null : (marked.parse(markdown, { async: false }) as string)),
    [markdown],
  );

  return (
    <div className="page-in space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <button
            type="button"
            className="mb-2 inline-flex items-center gap-1.5 text-meta text-muted-foreground transition-colors hover:text-foreground"
            onClick={onBack}
          >
            ← 返回
          </button>
          <h1 className="text-page font-semibold tracking-tight">FFmpeg 指南</h1>
          <p className="mt-1 text-body-sm text-muted-foreground">
            摘自随应用分发的 ffmpeg.md；与命令行及 AI 看到的规则同源。
          </p>
        </div>
      </div>

      {index === undefined ? (
        <p className="text-meta text-muted-foreground">正在读取指南…</p>
      ) : index === null ? (
        <section className="rounded-xl border bg-card px-5 py-6">
          <p className="text-body-sm font-medium">此构建未包含指南</p>
          <p className="mt-1 text-meta leading-relaxed text-muted-foreground">
            运行 `bun run build:web` 生成后再试；源码模式下界面不显示指南入口。
          </p>
        </section>
      ) : (
        <>
          <nav className="flex flex-wrap gap-1.5" aria-label="指南目录">
            {index.map((item) => (
              <Button
                key={item.name}
                variant={item.name === active ? 'default' : 'outline'}
                size="xs"
                aria-current={item.name === active ? 'page' : undefined}
                onClick={() => navigate(`/guide/${item.name}`)}
              >
                {item.title}
              </Button>
            ))}
          </nav>

          {failed ? (
            <p className="text-body-sm text-destructive">这个分节读取失败，请换一节或重新构建。</p>
          ) : html === null ? (
            <p className="text-meta text-muted-foreground">正在读取分节…</p>
          ) : (
            <article
              className="max-w-[860px] rounded-xl border bg-card px-6 py-5 text-body-sm leading-relaxed [&_a]:text-brand [&_a]:underline [&_h1]:hidden [&_h2]:mt-6 [&_h2]:mb-2 [&_h2]:text-body [&_h2]:font-semibold [&_h3]:mt-4 [&_h3]:mb-1.5 [&_h3]:font-medium [&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-3 [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-meta [&_table]:my-3 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:px-2 [&_td]:py-1 [&_td]:align-top [&_th]:border [&_th]:bg-muted/50 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_ul]:list-disc [&_ul]:pl-5"
              // biome-ignore lint/security/noDangerouslySetInnerHtml: rendered HTML comes from the app's own embedded docs/ffmpeg.md slices, never user or network input.
              dangerouslySetInnerHTML={{ __html: html }}
            />
          )}
        </>
      )}
    </div>
  );
}
