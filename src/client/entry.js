import { PLUGIN_NAME, PANEL_ID, PANEL_LABEL } from './constants.js';
import { createRpc } from './transport.js';
import { createApplication } from './application.js';
import css from './runner.css';
import { version } from 'runner:manifest';

window.__ModuleLoader__.load({
  id: PLUGIN_NAME,
  factory(require) {
    const react = require('react');
    const { createPortal } = require('react-dom');
    function apply(ctx) {
      const report = error => ctx.logger.error('dsh-runner', error);
      const app = createApplication({ react, rpc: createRpc(ctx.get('connection')), version, report,
        selectPanel: id => ctx.layout.selectPanel(id), contextMenus: ctx.contextMenus,
        visibility: document, clock: {setTimeout, clearTimeout},
        portal: node => node == null ? null : createPortal(node, document.body),
        copyTextToClipboard: text => navigator.clipboard.writeText(text)
      });
      ctx.effect(() => {
        const style = document.createElement('style');
        style.id = 'dsh-limob-runner-css';
        style.textContent = css;
        document.head.appendChild(style);
        return () => style.parentNode.removeChild(style);
      }, 'dsh-runner stylesheet');
      app.preferences.refresh().catch(report);
      app.config.load().catch(report);
      void app.overlay.load();
      function register(name, options, component) {
        ctx.slots.inject(name, () => ctx.slots.register({name, ...options}, component));
      }
      register('sidebar.panellist', { id: PANEL_ID, order: 20, label: PANEL_LABEL }, app.RunnerPanelIcon);
      register('main', { key: PANEL_ID }, app.Page);
      register('shell.overlay', { id: 'dsh-runner-status', order: 40 }, app.Header);
      register('conversation.composer.dock', { id: 'dsh-runner-run', order: 40 }, app.Composer);
      register('settings.section', { id: PANEL_ID, order: 60, label: PLUGIN_NAME }, app.LimobSettingsSection);
      register('plugins.detail.badge', { id: 'dsh-runner-update', order: 100 }, app.LimobUpdateBadge);
      register('plugins.detail.section', { id: 'dsh-runner-update', order: 100 }, app.LimobUpdateSection);
    }
    return { name: PLUGIN_NAME, inject: ['slots', 'connection', 'contextMenus', 'layout'], apply };
  }
});
