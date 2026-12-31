import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { rollup } from '@rollup/wasm-node';

const root = new URL('../', import.meta.url);
const { version } = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
const output = new URL('client.js', root);
const bundle = await rollup({
  input: fileURLToPath(new URL('src/client/entry.js', root)),
  onwarn(warning) { throw new Error(warning.message); },
  plugins: [{
    name: 'runner-resources',
    resolveId(id) { if (id === 'runner:manifest') return '\0manifest'; },
    async load(id) {
      if (id === '\0manifest') return `export const version = ${JSON.stringify(version)};`;
      if (id.endsWith('.css')) return `export default ${JSON.stringify((await readFile(id, 'utf8')).replaceAll('\r\n', '\n'))};`;
    }
  }]
});
try {
  const { output: chunks } = await bundle.generate({ format: 'iife',
    banner: `// dsh-runner ${version} | Generated from src/client by npm run build:client. Do not edit.` });
  if (chunks.length !== 1 || chunks[0].type !== 'chunk' || chunks[0].imports.length) throw new Error('客户端必须为单一自包含入口');
  const code = chunks[0].code.replaceAll('\r\n', '\n');
  if (process.argv.includes('--check')) {
    if ((await readFile(output, 'utf8')).replaceAll('\r\n', '\n') !== code) throw new Error('客户端产物未同步，请执行 npm run build:client');
  } else {
    const temp = new URL(`client.${process.pid}.tmp`, root);
    try {
      await writeFile(temp, code, {flag: 'wx'});
      await rename(temp, output);
    } finally { await rm(temp, {force: true}); }
  }
} finally { await bundle.close(); }
