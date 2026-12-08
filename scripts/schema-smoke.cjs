// Run with the installed Desktop Electron runtime (ELECTRON_RUN_AS_NODE=1).
// Uses the real DSH author-schema compiler, not an identity defineTool stub.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
(async () => {
  const install = process.env.DSH_INSTALL_DIR;
  if (!install) throw new Error('DSH_INSTALL_DIR is required');
  const toolsPath = path.join(install, '..', 'dsh-tools', 'lib', 'index.js');
  const { parameterSchemaSpecToJsonSchema, validateJsonSchemaValue } = await import(pathToFileURL(toolsPath).href);
  const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const start = source.indexOf('function registerConfigTool(');
  const end = source.indexOf('function registerRunTool(', start);
  assert.ok(start >= 0 && end > start);
  let spec;
  const register = new Function('defineTool', source.slice(start, end) + '\nreturn registerConfigTool;')((value) => value);
  register({ tools: { register(value) { spec = value; } } }, undefined);
  const schema = parameterSchemaSpecToJsonSchema(spec.parameters);
  assert.deepEqual(schema.properties.openAction.oneOf[1].required, ['type', 'urlTemplate']);
  assert.deepEqual(schema.properties.openAction.oneOf[2].required, ['type', 'titleContains']);
  for (const action of [null, { type: 'url', urlTemplate: 'http://localhost:{port}' }, { type: 'window', titleContains: 'App' }]) {
    validateJsonSchemaValue(schema, { action: 'update', id: 'test', openAction: action });
  }
  console.log(JSON.stringify({ ok: true, realDshSchemaCompiler: true, tool: spec.name }));
})().catch((error) => { console.error(error); process.exitCode = 1; });
