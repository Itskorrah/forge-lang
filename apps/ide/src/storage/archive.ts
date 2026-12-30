// Import / export utilities for single .fg files, .json project manifests, and .zip archives.

import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

export interface ProjectArchiveManifest {
  format: 'forge-project-v1';
  entry: string;
  files: Record<string, string>;
  stdin?: string;
}

export function normalizeFilePath(raw: string): string {
  const cleaned = raw
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .join('/');
  if (!cleaned) return 'untitled.fg';
  return cleaned.endsWith('.fg') ? cleaned : `${cleaned}.fg`;
}

export function buildProjectJson(files: Record<string, string>, entry: string, stdin?: string): string {
  const manifest: ProjectArchiveManifest = {
    format: 'forge-project-v1',
    entry,
    files,
    ...(stdin ? { stdin } : {}),
  };
  return JSON.stringify(manifest, null, 2);
}

export function buildProjectZip(files: Record<string, string>, entry: string, stdin?: string): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const [path, content] of Object.entries(files)) {
    entries[path] = strToU8(content);
  }
  entries['forge.project.json'] = strToU8(
    JSON.stringify({ format: 'forge-project-v1', entry, stdin: stdin ?? '' }, null, 2),
  );
  return zipSync(entries, { level: 6 });
}

export function parseProjectJson(text: string): { files: Record<string, string>; entry?: string; stdin?: string } {
  const parsed = JSON.parse(text) as Partial<ProjectArchiveManifest>;
  if (!parsed || typeof parsed !== 'object' || !parsed.files || typeof parsed.files !== 'object') {
    throw new Error('Invalid FORGE project JSON: expected { files: Record<string, string> }.');
  }
  const files: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed.files)) {
    if (typeof v === 'string') {
      files[normalizeFilePath(k)] = v;
    }
  }
  if (Object.keys(files).length === 0) {
    throw new Error('Project JSON contains no .fg files.');
  }
  const entry = parsed.entry ? normalizeFilePath(parsed.entry) : undefined;
  return {
    files,
    entry: entry && files[entry] !== undefined ? entry : undefined,
    stdin: typeof parsed.stdin === 'string' ? parsed.stdin : undefined,
  };
}

export function parseProjectZip(data: Uint8Array): { files: Record<string, string>; entry?: string; stdin?: string } {
  const unzipped = unzipSync(data);
  const files: Record<string, string> = {};
  let metaEntry: string | undefined;
  let metaStdin: string | undefined;

  // Detect optional single top-level directory wrapper
  const allKeys = Object.keys(unzipped).filter((k) => !k.endsWith('/') && !k.startsWith('__MACOSX/'));
  const firstSegs = new Set(allKeys.map((k) => (k.includes('/') ? k.split('/')[0] : '')));
  const stripPrefix = firstSegs.size === 1 && ![...firstSegs][0]!.endsWith('.fg') && [...firstSegs][0] !== ''
    ? `${[...firstSegs][0]}/`
    : '';

  for (const rawKey of allKeys) {
    const rel = stripPrefix && rawKey.startsWith(stripPrefix) ? rawKey.slice(stripPrefix.length) : rawKey;
    const bytes = unzipped[rawKey]!;
    if (rel === 'forge.project.json') {
      try {
        const meta = JSON.parse(strFromU8(bytes)) as { entry?: string; stdin?: string };
        if (typeof meta.entry === 'string') metaEntry = normalizeFilePath(meta.entry);
        if (typeof meta.stdin === 'string') metaStdin = meta.stdin;
      } catch {
        // ignore invalid metadata file
      }
      continue;
    }
    if (rel.endsWith('.fg')) {
      files[normalizeFilePath(rel)] = strFromU8(bytes);
    }
  }

  if (Object.keys(files).length === 0) {
    throw new Error('ZIP archive contains no .fg files.');
  }

  return {
    files,
    entry: metaEntry && files[metaEntry] !== undefined ? metaEntry : undefined,
    stdin: metaStdin,
  };
}

export function triggerDownload(filename: string, data: string | Uint8Array, mime: string): void {
  const blobPart: BlobPart = typeof data === 'string' ? data : new Uint8Array(data);
  const blob = new Blob([blobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
