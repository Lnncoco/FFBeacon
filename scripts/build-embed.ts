import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cp, mkdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';

/**
 * Prepares `apps/core/embed/` before running or compiling `@ffbeacon/core`:
 * 1. Copies built web assets from `apps/web/dist/` (unless `--guide-only`).
 * 2. Slices `docs/ffmpeg.md` into `embed/guide/*.md` (software parameter mapping guide).
 * 3. Slices `docs/ffmpeg-knowledge.md` into `embed/knowledge/*.md` (domain knowledge base for AI/MCP).
 */

const root = resolve(import.meta.dir, '..');
const webDistDir = join(root, 'apps', 'web', 'dist');
const embedDir = join(root, 'apps', 'core', 'embed');
const guideSource = join(root, 'docs', 'ffmpeg.md');
const guideOutDir = join(embedDir, 'guide');
const knowledgeSource = join(root, 'docs', 'ffmpeg-knowledge.md');
const knowledgeOutDir = join(embedDir, 'knowledge');

const GUIDE_MARKER =
  '<!-- Generated from docs/ffmpeg.md by scripts/build-embed.ts. Do not edit. -->';
const KNOWLEDGE_MARKER =
  '<!-- Generated from docs/ffmpeg-knowledge.md by scripts/build-embed.ts. Do not edit. -->';

interface Block {
  level: 2 | 3;
  lines: string[];
}

/** `## 5. 编码器矩阵` -> "5"; `### 5.1 软件编码器` -> "5.1". */
function headingKey(line: string): { key: string; level: 2 | 3 } | null {
  const match = /^#{2,3}\s+(\d+(?:\.\d+)?)\.?\s/.exec(line);
  if (!match) {
    return null;
  }
  return { key: match[1] as string, level: line.startsWith('###') ? 3 : 2 };
}

function parseBlocks(markdown: string): Map<string, Block> {
  const blocks = new Map<string, Block>();
  let current: { key: string; block: Block } | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const heading = headingKey(line);
    if (heading) {
      current = { key: heading.key, block: { level: heading.level, lines: [line] } };
      blocks.set(current.key, current.block);
      continue;
    }
    if (current) {
      current.block.lines.push(line);
    }
  }
  return blocks;
}

/**
 * Table rows stay only when they mention a keyword; the header row and the
 * `| --- |` separator survive so the filtered table stays valid markdown.
 */
function filterSection(block: Block, keywords: string): string {
  const needles = keywords.split('|');
  const isSeparator = (line: string): boolean => /^\|[\s:|-]+\|$/.test(line);
  const kept: string[] = [];
  let tableAlive = false;
  for (const line of block.lines) {
    if (!line.startsWith('|')) {
      tableAlive = false;
      kept.push(line);
      continue;
    }
    if (isSeparator(line)) {
      if (tableAlive) {
        kept.push(line);
      }
      continue;
    }
    if (line.includes('源特征') || needles.some((needle) => line.includes(needle))) {
      tableAlive = true;
      kept.push(line);
    }
  }
  return kept.join('\n').trimEnd();
}

/**
 * Relative links such as `[spec.md](spec.md)` point at repo docs that are not
 * shipped in `embed/`; keep the label, drop the dead href.
 */
function stripRelativeLinks(markdown: string): string {
  return markdown.replace(/\[([^\]]+)\]\((?!https?:\/\/)([^)\s]+)\)/g, '$1');
}

interface SectionSpec {
  name: string;
  title: string;
  parts: string[];
}

const guideSections: SectionSpec[] = [
  { name: 'codecs', title: '编码器选择', parts: ['1', '5', '5.1', '5.2', '5.3', '5.5'] },
  { name: 'quality', title: '画质与 CRF', parts: ['5.1', '6.3', '9'] },
  { name: 'speed', title: '编码速度', parts: ['5.3', '7'] },
  { name: 'containers', title: '封装与兼容', parts: ['5.4'] },
  { name: 'hdr', title: 'HDR 与色调映射', parts: ['4', '4.1', '4.2', '4.3', '4.4'] },
  { name: 'audio', title: '音频', parts: ['2:音轨|音频', '5.4'] },
  { name: 'subtitles', title: '字幕', parts: ['2:字幕', '5.4'] },
  { name: 'troubleshooting', title: '故障排查', parts: ['8'] },
];

const knowledgeSections: SectionSpec[] = [
  {
    name: 'compression-basics',
    title: '视频压缩基础与 bpp 评估',
    parts: ['1', '1.1', '1.2', '1.3'],
  },
  { name: 'codecs-software', title: '软件编码器与 x264/x265 调优', parts: ['2', '2.1', '2.2'] },
  { name: 'codecs-hardware', title: '硬件编码器机制', parts: ['3'] },
  { name: 'containers-metadata', title: '容器、元数据与兼容性', parts: ['4', '4.1', '4.2'] },
  { name: 'hdr-geometry', title: '色彩空间、位深与 HDR 映射', parts: ['5'] },
  { name: 'audio-loudness', title: '音频编码、声道与响度控制', parts: ['6'] },
  { name: 'sampling-metrics', title: '画质评估、多点切片与对照规则', parts: ['7'] },
  {
    name: 'scene-baselines',
    title: '场景选档基线与调试排错',
    parts: ['8', '8.1', '8.2'],
  },
];

async function copyWebDist(): Promise<void> {
  if (!existsSync(join(webDistDir, 'index.html'))) {
    throw new Error(
      `Vite output missing: ${webDistDir}. Run \`bun --cwd apps/web run build\` first.`,
    );
  }

  await rm(embedDir, { recursive: true, force: true });
  await mkdir(embedDir, { recursive: true });
  await cp(webDistDir, embedDir, { recursive: true });
  console.log(`copied web assets: ${webDistDir} -> ${embedDir}`);
}

function generateSlices(opts: {
  sourcePath: string;
  outDir: string;
  marker: string;
  headingPrefix: string;
  sections: SectionSpec[];
  label: string;
}): void {
  const markdown = readFileSync(opts.sourcePath, 'utf8');
  const blocks = parseBlocks(markdown);

  mkdirSync(opts.outDir, { recursive: true });
  const written: string[] = [];
  for (const section of opts.sections) {
    const body: string[] = [];
    for (const part of section.parts) {
      const [key, keyword] = part.split(':');
      const block = blocks.get(key as string);
      if (!block) {
        throw new Error(
          `${opts.sourcePath} has no section ${key} (needed by ${opts.label}/${section.name})`,
        );
      }
      body.push(
        keyword === undefined
          ? stripRelativeLinks(block.lines.join('\n').trimEnd())
          : stripRelativeLinks(filterSection(block, keyword)),
      );
    }
    const file = [
      opts.marker,
      `# ${opts.headingPrefix}: ${section.name}`,
      '',
      body.join('\n\n'),
      '',
    ].join('\n');
    writeFileSync(join(opts.outDir, `${section.name}.md`), file);
    written.push(`${section.name}.md`);
  }

  writeFileSync(
    join(opts.outDir, 'index.json'),
    `${JSON.stringify(
      {
        sections: opts.sections.map((section) => ({ name: section.name, title: section.title })),
      },
      null,
      2,
    )}\n`,
  );

  console.log(`generated ${opts.label} sections: ${written.join(', ')} -> ${opts.outDir}`);
}

const guideOnly = process.argv.includes('--guide-only');
if (!guideOnly) {
  await copyWebDist();
}

generateSlices({
  sourcePath: guideSource,
  outDir: guideOutDir,
  marker: GUIDE_MARKER,
  headingPrefix: 'ffmpeg guide',
  sections: guideSections,
  label: 'guide',
});

generateSlices({
  sourcePath: knowledgeSource,
  outDir: knowledgeOutDir,
  marker: KNOWLEDGE_MARKER,
  headingPrefix: 'ffmpeg knowledge',
  sections: knowledgeSections,
  label: 'knowledge',
});
