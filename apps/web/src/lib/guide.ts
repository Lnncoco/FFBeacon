/**
 * Guide slices ship inside the binary (`embed/guide/*.md`, generated from
 * docs/ffmpeg.md). The static asset server exposes them next to the web build,
 * so the UI reads them with plain fetches; `index.json` doubles as the
 * "was the guide built?" probe that hides the entry otherwise
 * (docs/design.md §7).
 */
export interface GuideSection {
  name: string;
  title: string;
}

let indexPromise: Promise<GuideSection[] | null> | null = null;

export function fetchGuideIndex(): Promise<GuideSection[] | null> {
  indexPromise ??= fetch('/guide/index.json', { cache: 'no-cache' })
    .then(async (response) => {
      if (!response.ok) {
        return null;
      }
      const body: unknown = await response.json();
      const sections =
        typeof body === 'object' && body !== null && 'sections' in body
          ? (body as { sections: unknown }).sections
          : null;
      if (!Array.isArray(sections)) {
        return null;
      }
      const parsed = sections.flatMap((item): GuideSection[] => {
        if (typeof item !== 'object' || item === null) {
          return [];
        }
        const { name, title } = item as Record<string, unknown>;
        return typeof name === 'string' && typeof title === 'string' ? [{ name, title }] : [];
      });
      return parsed.length > 0 ? parsed : null;
    })
    .catch(() => null);
  return indexPromise;
}

export async function fetchGuideSection(name: string): Promise<string | null> {
  try {
    const response = await fetch(`/guide/${encodeURIComponent(name)}.md`, { cache: 'no-cache' });
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}
