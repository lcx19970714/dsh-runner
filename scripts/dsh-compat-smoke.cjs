// DSH compatibility smoke test for the running Desktop Electron package.
// Run with: ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/dsh-compat-smoke.cjs
// Uses real installed modules and a real Cordis Context. All dsh-runner state is
// redirected to an isolated temporary user profile; no user config is accessed.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createRequire, registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');

async function main() {
  const installDir = process.env.DSH_INSTALL_DIR;
  assert.ok(installDir, 'DSH_INSTALL_DIR must identify the running installation');
  assert.ok(process.versions.electron, 'run this test with DSH_NODE_EXECUTABLE and ELECTRON_RUN_AS_NODE=1');

  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-runner-compat-'));
  const priorHome = Object.fromEntries(['USERPROFILE', 'HOME', 'HOMEDRIVE', 'HOMEPATH'].map((key) => [key, process.env[key]]));
  let root;
  const extraContexts = [];
  try {
    // os.homedir() on Windows reads USERPROFILE; also set the POSIX variables
    // so the same test remains isolated if the DSH runtime moves platforms.
    process.env.USERPROFILE = tempHome;
    process.env.HOME = tempHome;
    process.env.HOMEDRIVE = path.parse(tempHome).root.replace(/[\\/]$/, '');
    process.env.HOMEPATH = tempHome.slice(process.env.HOMEDRIVE.length);
    assert.equal(path.resolve(os.homedir()), path.resolve(tempHome), 'os.homedir() must be isolated before loading the Host plugin');

    // The plugin lives outside app.asar while its DSH imports live inside it.
    // Resolve package imports using the installed CLI anchor and Electron's
    // ASAR-aware resolver, just as the running Desktop package does.
    const fromInstall = createRequire(path.join(installDir, 'package.json'));
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier.startsWith('@deepseek-ai/')) {
          try {
            return nextResolve(specifier, {
              ...context,
              parentURL: pathToFileURL(path.join(installDir, '__dsh-compat-anchor__.mjs')).href
            });
          } catch (error) {
            if (error && error.code !== 'MODULE_NOT_FOUND' && error.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error;
          }
        }
        return nextResolve(specifier, context);
      }
    });

    const importInstalled = async (name) => import(pathToFileURL(fromInstall.resolve(name)).href);
    const { Context, Service } = await importInstalled('@deepseek-ai/cordis');
    const { SystemPrompt } = await importInstalled('@deepseek-ai/dsh-system-prompt');
    const { ToolsService } = await importInstalled('@deepseek-ai/dsh-tools');
    const connectionModule = await importInstalled('@deepseek-ai/dsh-client-connection');
    const nativeRegistryModule = await importInstalled('@deepseek-ai/dsh-tool-registry-native');

    const routes = [];
    const rootContext = new Context();
    root = rootContext;

    // SystemPrompt's required projection service is represented by the minimal
    // contract it consumes. Tool registry, Connection and plugin are real.
    class SessionProjections extends Service {
      constructor(ctx) { super(ctx, 'sessionProjections'); }
      register() { return async () => {}; }
    }
    class WebServer extends Service {
      constructor(ctx) {
        super(ctx, 'webServer');
        this.host = '127.0.0.1';
        this.protocol = 'http:';
      }
      register(route) {
        routes.push(route);
        return () => {
          const index = routes.indexOf(route);
          if (index >= 0) routes.splice(index, 1);
        };
      }
    }

    await root.plugin(SessionProjections);
    await root.plugin(WebServer);
    await root.plugin(SystemPrompt);
    await root.plugin(ToolsService);
    Object.defineProperty(nativeRegistryModule.apply, 'inject', { value: nativeRegistryModule.inject });
    await root.plugin(nativeRegistryModule.apply);
    Object.defineProperty(connectionModule.apply, 'inject', { value: connectionModule.inject });
    await root.plugin(connectionModule.apply);

    // Dynamic import only after Electron package resolution hooks are installed.
    const host = await import(pathToFileURL(path.join(__dirname, '..', 'index.js')).href);
    assert.equal(host.name, 'dsh-runner');
    const hostPlugin = (ctx) => host.apply(ctx);
    Object.defineProperties(hostPlugin, {
      name: { value: host.name },
      inject: { value: host.inject }
    });
    await root.plugin(hostPlugin);

    const tools = rootContext.tools.getAll();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), ['dsh_runner_config', 'dsh_runner_run']);
    for (const tool of tools) {
      assert.ok(tool.parameters && tool.parameters.type === 'object', `${tool.name} parameters must compile to JSON Schema`);
      assert.ok(tool.output && tool.output.schema && typeof tool.output.schema === 'object', `${tool.name} JSON output schema must compile`);
      assert.equal(typeof tool.execute, 'function');
    }

    let callNumber = 0;
    async function callTool(name, args) {
      const batch = await rootContext.tools.execute({
        calls: [{
          type: 'tool-call',
          id: `dsh-runner-compat-${++callNumber}`,
          name,
          arguments: JSON.stringify(args)
        }],
        signal: new AbortController().signal
      });
      assert.equal(batch.results.length, 1);
      const result = batch.results[0];
      assert.equal(result.result.isError, false, `${name} call failed: ${JSON.stringify(result)}`);
      return result.result.value;
    }

    const listedEmpty = await callTool('dsh_runner_config', { action: 'list' });
    assert.equal(listedEmpty.exists, false, 'isolated profile starts without commands.json');
    assert.deepEqual(listedEmpty.commands, []);

    const created = await callTool('dsh_runner_config', {
      action: 'create', scope: 'global', title: 'compat smoke', command: 'echo compat-smoke'
    });
    assert.equal(created.command.title, 'compat smoke');
    const commandId = created.command.id;

    const listedCreated = await callTool('dsh_runner_config', { action: 'list' });
    assert.equal(listedCreated.commands.length, 1);
    assert.equal(listedCreated.commands[0].id, commandId);

    const updated = await callTool('dsh_runner_config', {
      action: 'update', id: commandId, title: 'compat smoke updated'
    });
    assert.equal(updated.command.title, 'compat smoke updated');

    const runStatus = await callTool('dsh_runner_run', {
      action: 'status', projectPath: tempHome
    });
    assert.deepEqual(runStatus.runners, []);

    const deleted = await callTool('dsh_runner_config', { action: 'delete', id: commandId });
    assert.equal(deleted.commands.length, 0);
    assert.deepEqual((await callTool('dsh_runner_config', { action: 'list' })).commands, []);

    const connection = rootContext.connection;
    assert.ok(connection, 'the real Host Connection plugin must provide ctx.connection');
    assert.ok(typeof connection.fetch.register === 'function', 'Connection Fetch registry must be available');
    assert.equal(routes.length, 1, 'the real Connection provider must mount its shared /api route');
    assert.equal(routes[0].path, '/api');
    assert.equal(routes[0].auth, 'required');
    const allowedPath = '/api/dsh-runner/config/get';
    const body = JSON.stringify({
      type: 'client-request', rpcId: 'compat-rpc-1', method: 'dsh-runner/config/get', payload: null
    });
    const response = await connection.createSharedFetchHandler('/api').fetch(new Request(`http://127.0.0.1${allowedPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body
    }), connection.browserPeer);
    assert.equal(response.status, 200);
    const envelope = await response.json();
    assert.equal(envelope.type, 'server-response');
    assert.equal(envelope.rpcId, 'compat-rpc-1');
    assert.equal(envelope.result.ok, true);
    assert.deepEqual(envelope.result.value.config.commands, []);

    // DSH 0.4 workspace model: a Workspace has no `path`; its directory is the main
    // directory of its default environment, read through
    // workspaceRegistry.environments.mainDirectory(defaultEnvironmentId).
    const ownerRoot = path.join(tempHome, 'workspaces', 'owner-root');
    const cwdRoot = path.join(tempHome, 'workspaces', 'cwd-root');
    const workspaceContext = new Context();
    extraContexts.push(workspaceContext);
    class WorkspaceRegistryStub extends Service {
      constructor(ctx) {
        super(ctx, 'workspaceRegistry');
        this.environments = {
          mainDirectory(id) {
            if (id === 'env-owner') return ownerRoot;
            if (id === 'env-cwd') return cwdRoot;
            throw new Error(`unknown environment: ${String(id)}`);
          }
        };
      }
      list() {
        return [
          { id: 'ws-owner', title: 'owner', defaultEnvironmentId: 'env-owner', sessionIds: ['compat-session-owner'], createdAt: '', updatedAt: '' },
          { id: 'ws-cwd', title: 'cwd', defaultEnvironmentId: 'env-cwd', sessionIds: ['compat-session-other'], createdAt: '', updatedAt: '' }
        ];
      }
    }
    await workspaceContext.plugin(WorkspaceRegistryStub);
    assert.equal(workspaceContext.workspaceRegistry.list()[0].path, undefined, 'the 0.4 workspace frame must not carry a path');
    assert.equal(host.workspaceMainDirectory(workspaceContext.workspaceRegistry, workspaceContext.workspaceRegistry.list()[0]), ownerRoot);
    const ownerCwd = path.join(ownerRoot, 'subdir');
    assert.equal(
      host.sessionWorkspacePath({ agent: { session: { header: { id: 'compat-session-owner', cwd: ownerCwd } }, ctx: workspaceContext } }, workspaceContext),
      ownerRoot,
      'a session owned by a workspace resolves to the workspace default environment main directory, not its cwd'
    );
    assert.equal(
      host.sessionWorkspacePath({ agent: { session: { header: { id: 'compat-session-unindexed', cwd: cwdRoot + path.sep } }, ctx: workspaceContext } }, workspaceContext),
      cwdRoot,
      'an unindexed session matches a workspace by normalized main directory'
    );
    assert.equal(
      host.sessionWorkspacePath({ agent: { session: { header: { id: 'compat-session-unindexed', cwd: ownerCwd } }, ctx: workspaceContext } }, workspaceContext),
      ownerCwd,
      'without a workspace match the session cwd remains the fallback'
    );

    // Legacy registry stand-ins (or pre-0.4 data) still expose workspace.path.
    assert.equal(host.workspaceMainDirectory({}, { path: 'C:\\legacy-workspace' }), 'C:\\legacy-workspace');
    assert.equal(
      host.workspaceMainDirectory(
        { environments: { mainDirectory() { throw new Error('environment unavailable'); } } },
        { defaultEnvironmentId: 'env-broken', path: 'C:\\legacy-workspace' }
      ),
      'C:\\legacy-workspace',
      'a broken environment store falls back to the legacy workspace path'
    );
    assert.equal(host.workspaceMainDirectory(null, { defaultEnvironmentId: 'env-missing' }), undefined);

    const brokenContext = new Context();
    extraContexts.push(brokenContext);
    class BrokenWorkspaceRegistryStub extends Service {
      constructor(ctx) {
        super(ctx, 'workspaceRegistry');
        this.environments = { mainDirectory() { throw new Error('environment unavailable'); } };
      }
      list() {
        return [{ id: 'ws-broken', defaultEnvironmentId: 'env-gone', sessionIds: ['compat-session-broken'] }];
      }
    }
    await brokenContext.plugin(BrokenWorkspaceRegistryStub);
    const brokenCwd = path.join(ownerRoot, 'broken-subdir');
    assert.equal(
      host.sessionWorkspacePath({ agent: { session: { header: { id: 'compat-session-broken', cwd: brokenCwd } }, ctx: brokenContext } }, brokenContext),
      brokenCwd,
      'an unreadable environment store falls back to the session cwd'
    );

    const createdFiles = await fs.readdir(tempHome);
    assert.ok(createdFiles.includes('.dsh'), 'all plugin data must remain under the isolated temporary home');
    console.log(JSON.stringify({
      ok: true,
      electron: process.versions.electron,
      dshVersion: JSON.parse(await fs.readFile(path.join(installDir, 'package.json'), 'utf8')).version,
      tools: tools.map((tool) => tool.name).sort(),
      rpcRoutes: rootContext.get('connection').fetch ? 'registered through real Connection provider' : 'missing',
      exercised: [
        'tool schema compilation',
        'config list/create/update/delete',
        'runner status',
        'connection.fetch RPC',
        'workspace main directory resolution (DSH 0.4 environment model)'
      ]
    }, null, 2));
  } finally {
    for (const extra of extraContexts) {
      if (extra && extra.fiber) await extra.fiber.dispose();
    }
    if (root && root.fiber) await root.fiber.dispose();
    // dsh-runner's unload handler starts an async state flush without returning
    // its Promise; let that isolated flush settle before deleting the temp home.
    await new Promise((resolve) => setTimeout(resolve, 100));
    for (const key of Object.keys(priorHome)) {
      if (priorHome[key] === undefined) delete process.env[key];
      else process.env[key] = priorHome[key];
    }
    await fs.rm(tempHome, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
