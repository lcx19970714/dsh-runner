import { createConfigStore } from './config-store.js';
import { createRunnerStore } from './runner-store.js';
import { createPreferences } from './preferences.js';
import { createLogStreams } from './log-streams.js';
import { createNavigation } from './navigation.js';
import { createIcons } from './icons.js';
import { createResultAction } from './result-action.js';
import { createConfigEditor } from './command-editor.js';
import { createRunnerPage } from './runner-page.js';
import { createRunnerHeaderStatus } from './runner-header.js';
import { createLimobComposerButton } from './composer.js';
import { createLimobUpdateBadge } from './update-view.js';
import { createUpdateChecker } from './versions.js';
import { PANEL_ID } from './constants.js';
import { createOverlayStore } from './overlay-store.js';

// 每次 apply 独立组装。组件只拿到所需接口，不保存 DSH 全局上下文。
export function createApplication({ react, portal, rpc, contextMenus, selectPanel, report, copyTextToClipboard,
  visibility, clock, version }) {
  const config = createConfigStore(rpc);
  const preferences = createPreferences(rpc);
  const navigation = createNavigation(selectPanel);
  const logs = createLogStreams(rpc, visibility, clock);
  const overlay = createOverlayStore(rpc, clock, target => {
    try { navigation.request(target); }
    catch (error) { report(error); }
  });
  const runnerStore = createRunnerStore(rpc, visibility, clock, revision => {
    if (revision !== config.revision) config.load().catch(report);
  });
  const { limobIcon, RunnerPanelIcon } = createIcons(react.createElement);
  const ui = { react, h: react.createElement, limobIcon };
  const useConfig = () => react.useSyncExternalStore(config.subscribe, config.snapshot);
  const useOverlay = () => react.useSyncExternalStore(overlay.subscribe, overlay.snapshot);
  const ResultAction = createResultAction({ ...ui, rpc });
  const editor = { ...ui, useConfig, loadConfig: config.load, mutate: config.mutate };
  const { ConfigEditor, LimobSettingsSection } = createConfigEditor({ ...editor, PLUGIN_VERSION: version });
  const Page = createRunnerPage({ ...editor, navigation, contextMenus, preferences, logs, rpc, runnerStore,
    copyTextToClipboard, ResultAction, ConfigEditor });
  const Header = createRunnerHeaderStatus({ ...ui, useConfig, logs, runnerStore, report, navigation,
    loadConfig: config.load, openPanel: () => selectPanel(PANEL_ID), ResultAction, preferences, portal, useOverlay, overlay });
  const Composer = createLimobComposerButton({ ...ui, portal, useConfig, loadConfig: config.load, ResultAction, runnerStore });
  const updates = createLimobUpdateBadge({ ...ui, checkForUpdateShared: createUpdateChecker(version),
    PLUGIN_VERSION: version, copyTextToClipboard });
  return { Page, Header, Composer, RunnerPanelIcon, LimobSettingsSection, ...updates,
    navigation, preferences, config, logs, overlay };
}
