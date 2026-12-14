// Run with the installed Desktop Electron runtime (ELECTRON_RUN_AS_NODE=1).
// Uses the real DSH author-schema compiler, not an identity defineTool stub.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
(async () => {
  const install = process.env.DSH_INSTALL_DIR;
  if (!install) throw new Error('DSH_INSTALL_DIR is required');
  const toolsPath = require.resolve('@deepseek-ai/dsh-tools', { paths: [install] });
  const { parameterSchemaSpecToJsonSchema, validateJsonSchemaValue } = await import(pathToFileURL(toolsPath).href);
  const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const start = source.indexOf('function registerConfigTool(');
  const end = source.indexOf('function registerRunTool(', start);
  assert.ok(start >= 0 && end > start);
  const specs = [];
  const register = new Function('defineTool', source.slice(start, end) + '\nreturn registerConfigTool;')((value) => value);
  register({ tools: { register(value) { specs.push(value); } } }, undefined);
  const runStart = end;
  const runEnd = source.indexOf('\nexport function apply(', runStart);
  assert.ok(runEnd > runStart);
  const registerRun = new Function('defineTool', 'jsonSafe', source.slice(runStart, runEnd) + '\nreturn registerRunTool;')(
    (value) => value, (value) => JSON.parse(JSON.stringify(value))
  );
  registerRun({ tools: { register(value) { specs.push(value); } } }, {
    async init() {}, async killPort() { return { killed: false }; }
  }, undefined);
  assert.deepEqual(specs.map(({ name, host }) => ({ name, host })), [
    { name: 'dsh_runner_config', host: 'independent' },
    { name: 'dsh_runner_run', host: 'independent' },
  ]);
  const spec = specs[0];
  const schema = parameterSchemaSpecToJsonSchema(spec.parameters);
  assert.deepEqual(schema.properties.openAction.oneOf[1].required, ['type', 'urlTemplate']);
  assert.deepEqual(schema.properties.openAction.oneOf[2].required, ['type', 'titleContains']);
  for (const action of [null, { type: 'url', urlTemplate: 'http://localhost:{port}' }, { type: 'window', titleContains: 'App' }]) {
    validateJsonSchemaValue(schema, { action: 'update', id: 'test', openAction: action });
  }
  const runTool = specs[1];
  const idlePortResult = await runTool.execute({ action: 'killPort', projectPath: 'C:\\runner-smoke', port: 32123 }, {
    agent: { session: { header: { cwd: 'C:\\runner-smoke', id: 'smoke-session' } } },
  });
  // A free port omits pid/occupant in ProjectRunnerService; the public tool must still return lossless JSON.
  assert.deepEqual(idlePortResult, { killed: false });
  console.log(JSON.stringify({ ok: true, realDshSchemaCompiler: true, tools: specs.map((item) => item.name), freePortIsLosslessJson: true }));
})().catch((error) => { console.error(error); process.exitCode = 1; });
