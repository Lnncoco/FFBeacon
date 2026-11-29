import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Slices docs/ffmpeg.md into the guide sections the `ffbeacon guide` command
 * reads (plan.md M3 #4: guide and ffmpeg.md share one source). Runs as part of
 * `build:web`, after copy-web.ts has wiped and repopulated embed/.
 */

const root = resolve(import.meta.dir, '..');
const source = join(root, 'docs', 'ffmpeg.md');
const outDir = join(root, 'apps', 'core', 'embed', 'guide');

const MARKER = '<!-- Generated from docs/ffmpeg.md by scripts/generate-guide.ts. Do not edit. -->';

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

const sections: Array<{ name: string; title: string; parts: string[] }> = [
  { name: 'codecs', title: '编码器选择', parts: ['1', '5', '5.1', '5.2', '5.3', '5.5'] },
  { name: 'quality', title: '画质与 CRF', parts: ['5.1', '6.3', '9'] },
  { name: 'speed', title: '编码速度', parts: ['5.3', '7'] },
  { name: 'containers', title: '封装与兼容', parts: ['5.4'] },
  { name: 'hdr', title: 'HDR 与色调映射', parts: ['4', '4.1', '4.2', '4.3', '4.4'] },
  { name: 'audio', title: '音频', parts: ['2:音轨|音频', '5.4'] },
  { name: 'subtitles', title: '字幕', parts: ['2:字幕', '5.4'] },
  { name: 'troubleshooting', title: '故障排查', parts: ['8'] },
];

const markdown = readFileSync(source, 'utf8');
const blocks = parseBlocks(markdown);

mkdirSync(outDir, { recursive: true });
const written: string[] = [];
for (const section of sections) {
  const body: string[] = [];
  for (const part of section.parts) {
    const [key, keyword] = part.split(':');
    const block = blocks.get(key as string);
    if (!block) {
      throw new Error(`docs/ffmpeg.md has no section ${key} (needed by guide/${section.name})`);
    }
    body.push(
      keyword === undefined
        ? stripRelativeLinks(block.lines.join('\n').trimEnd())
        : stripRelativeLinks(filterSection(block, keyword)),
    );
  }
  const file = [MARKER, `# ffmpeg guide: ${section.name}`, '', body.join('\n\n'), ''].join('\n');
  writeFileSync(join(outDir, `${section.name}.md`), file);
  written.push(`${section.name}.md`);
}

// The web entry list: its presence is what tells the UI the guide was built.
writeFileSync(
  join(outDir, 'index.json'),
  `${JSON.stringify(
    {
      sections: sections.map((section) => ({ name: section.name, title: section.title })),
    },
    null,
    2,
  )}\n`,
);

console.log(`generated guide sections: ${written.join(', ')} -> ${outDir}`);
