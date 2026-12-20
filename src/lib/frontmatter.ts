import matter from 'gray-matter';
import { readFileSync, writeFileSync } from 'node:fs';

export interface FrontmatterResult<T = Record<string, unknown>> {
  data: T;
  content: string;
}

/**
 * Read a markdown file and parse its YAML frontmatter.
 */
export function readFrontmatter<T = Record<string, unknown>>(
  filePath: string,
): FrontmatterResult<T> {
  const raw = readFileSync(filePath, 'utf-8');
  const parsed = matter(raw);
  return {
    data: parsed.data as T,
    content: parsed.content,
  };
}

/**
 * A frontmatter list field (memory v5 `paths`): a YAML list, or one comma-separated string.
 * Undefined when the field is absent or holds no string; non-string entries are dropped.
 */
export function frontmatterList(data: Record<string, unknown>, key: string): string[] | undefined {
  const v = data[key];
  let out: string[] = [];
  if (Array.isArray(v)) out = v.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean);
  else if (typeof v === 'string') out = v.split(',').map((x) => x.trim()).filter(Boolean);
  else return undefined;
  return out.length > 0 ? out : undefined;
}

/**
 * Write a markdown file with YAML frontmatter.
 */
export function writeFrontmatter(
  filePath: string,
  data: Record<string, unknown>,
  content: string,
): void {
  const output = matter.stringify(content, data);
  writeFileSync(filePath, output, 'utf-8');
}

/**
 * Update specific frontmatter fields without touching the body content.
 */
export function updateFrontmatterFields(
  filePath: string,
  updates: Record<string, unknown>,
): void {
  const { data, content } = readFrontmatter(filePath);
  const merged = { ...data, ...updates };
  writeFrontmatter(filePath, merged, content);
}
