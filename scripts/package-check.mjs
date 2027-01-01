// Guards the installed package boundary: every relative runtime import reachable
// from a shipped Host module must also be listed in package.json "files".
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const shipped = new Set((manifest.files ?? []).map(entry => entry.replaceAll('\\', '/').replace(/\/$/, '')));
if (shipped.size === 0) throw new Error('package.json files 不能为空');
for (const file of shipped) {
  if (file.includes('*') || file.includes('!')) throw new Error('package-check 只支持精确文件白名单：' + file);
  await access(path.join(root, file));
}

const sourceRoots = [...shipped].filter(file => file.endsWith('.js') && file !== 'client.js');
const pending = sourceRoots.map(file => ({ file, importedBy: 'package.json files' }));
const visited = new Set();
const relativeImport = /\b(?:from|import)\s*['"](\.{1,2}\/[^'"]+)['"]/g;
while (pending.length) {
  const { file, importedBy } = pending.shift();
  if (!shipped.has(file)) {
    throw new Error(`发布包缺少运行文件：${file}（由 ${importedBy} 导入）`);
  }
  if (visited.has(file)) continue;
  visited.add(file);
  const text = await readFile(path.join(root, file), 'utf8');
  for (const match of text.matchAll(relativeImport)) {
    const specifier = match[1].split('?')[0].split('#')[0];
    const dependency = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
    pending.push({ file: dependency, importedBy: file });
  }
}
// Keep `npm pack --json` stdout machine-readable when invoked by prepack.
if (process.env.npm_lifecycle_event !== 'prepack') {
  console.log(JSON.stringify({ ok: true, shipped: shipped.size, checkedImports: [...visited].sort() }, null, 2));
}
