import { useActiveSession } from './workspaces.js';
import { headerActionsFor } from './commands.js';
import { HEADER_LOG_POLL_MS, HEADER_LOG_MAX_CHARS } from './constants.js';
import { stripAnsi, runnerStatusText, formatBytes } from './format.js';
import { messageOf } from './messages.js';
import { headerModel, overlayProjectAvailable } from './header-model.js';
import { headerMenuPlacement } from './menu-placement.js';
import { projectColorOf } from './project-style.js';

const DIRECTORY = 'all-projects';

// 顶栏只占可用宽度。超出的项目进入常驻目录，不依赖横向滚动。
function useTitlePosition(react) {
  const [position, setPosition] = react.useState(null);
  react.useEffect(() => {
    const overlay = navigator.windowControlsOverlay;
    const observer = new ResizeObserver(measure);
    let header;
    function measure() {
      const nextHeader = document.querySelector('header[data-window-drag]');
      if (header !== nextHeader) {
        observer.disconnect();
        header = nextHeader;
        if (header) observer.observe(header);
      }
      const rect = overlay?.visible ? overlay.getTitlebarAreaRect() : header?.getBoundingClientRect();
      if (!rect?.width) return setPosition(null);
      const top = rect.top + (overlay?.visible ? rect.height / 2 : Math.min(25, Math.max(12, rect.height / 2)));
      const left = overlay?.visible ? window.innerWidth / 2 : rect.left + rect.width / 2;
      const maxWidth = Math.min(760, window.innerWidth - 24, Math.max(116, rect.width - 260));
      setPosition(previous => previous?.top === top && previous.left === left && previous.maxWidth === maxWidth
        ? previous : { top, left, maxWidth });
    }
    measure();
    window.addEventListener('resize', measure);
    overlay?.addEventListener('geometrychange', measure);
    // 会话切换时宿主可能替换标题栏节点，旧节点的 ResizeObserver 无法跟踪新节点。
    const timer = setInterval(measure, 1500);
    return () => {
      clearInterval(timer);
      observer.disconnect();
      window.removeEventListener('resize', measure);
      overlay?.removeEventListener('geometrychange', measure);
    };
  }, []);
  return position;
}

function matchingGroups(groups, query) {
  const needle = query.trim().toLowerCase();
  if (!needle) return groups;
  return groups.flatMap(group => {
    if (`${group.title} ${group.projectPath}`.toLowerCase().includes(needle)) return [group];
    const items = group.items.filter(item => `${item.title} ${item.ports.map(port => ':' + port).join(' ')}`.toLowerCase().includes(needle));
    return items.length ? [{ ...group, items }] : [];
  });
}

export function createRunnerHeaderStatus({ useConfig, useOverlay, overlay, loadConfig, openPanel, react, logs, runnerStore, report, h, limobIcon, navigation, ResultAction, preferences, portal }) {
  return function RunnerHeaderStatus(props) {
    const config = useConfig();
    const desktop = useOverlay();
    const { projectPath } = useActiveSession(props);
    const [runners, setRunners] = react.useState([]);
    const [diagnoses, setDiagnoses] = react.useState([]);
    const pos = useTitlePosition(react);
    const [openKey, setOpenKey] = react.useState(null);
    const [rect, setRect] = react.useState(null);
    const [query, setQuery] = react.useState('');
    const [expanded, setExpanded] = react.useState(null);
    const [previewKey, setPreviewKey] = react.useState(null);
    const [log, setLog] = react.useState(null);
    const [error, setError] = react.useState(null);
    const [configError, setConfigError] = react.useState('');
    const [pending, setPending] = react.useState(new Set());
    const triggers = react.useRef(new Map());
    const menuRef = react.useRef(null);
    const follow = react.useRef(true);
    const logRef = react.useRef(null);
    const previousProject = react.useRef(projectPath);
    const desktopProject = react.useRef(projectPath);
    const { headerGroups, configById, allGroups } = headerModel(config, projectPath, runners, diagnoses);
    const capacity = pos ? Math.max(0, Math.floor((pos.maxWidth - 246) / 184)) : 0;
    const directory = openKey === DIRECTORY;
    const quick = headerGroups.slice(0, capacity);
    // 最后一条服务停止后仍保留已打开的项目，直到用户关闭菜单。
    const pinned = allGroups.find(group => group.key === openKey);
    if (capacity && pinned && !quick.some(group => group.key === openKey)) {
      quick.splice(capacity - 1, 1, pinned);
    }
    const active = quick.find(group => group.key === openKey);
    const groups = directory ? matchingGroups(allGroups, query) : !active ? [] : [active,
      ...allGroups.filter(group => group.key !== active.key && active.relatedKeys.includes(group.key))];
    const preview = previewKey && groups.flatMap(group => group.items).find(item => item.key === previewKey);

    function close() {
      setOpenKey(null);
      setPreviewKey(null);
      setQuery('');
      setExpanded(null);
      setError(null);
    }
    function measureMenu(key) {
      const trigger = triggers.current.get(key);
      if (trigger) setRect(headerMenuPlacement(trigger.getBoundingClientRect(), window.innerWidth, window.innerHeight));
    }
    async function refresh() {
      try { await loadConfig(); setConfigError(''); }
      catch (cause) { setConfigError('读取命令失败：' + messageOf(cause)); }
    }
    function toggle(key) {
      close();
      if (key === openKey) return;
      measureMenu(key);
      setOpenKey(key);
      refresh();
    }
    react.useEffect(() => runnerStore.subscribe(setRunners, setDiagnoses, report), []);
    react.useEffect(() => {
      const changed = desktopProject.current !== projectPath;
      desktopProject.current = projectPath;
      if (!changed || !projectPath || !(desktop.enabled && desktop.active)) return;
      // Switching DSH to a project without any overlay command must not erase
      // the last usable overlay project with a fallback to the first group.
      if (!overlayProjectAvailable(allGroups, projectPath)) return;
      overlay.selectProject(projectPath).catch(report);
    }, [projectPath, desktop.enabled, desktop.active]);
    react.useEffect(() => {
      if (previousProject.current !== projectPath || !pos || (openKey && !directory && !active)) close();
      previousProject.current = projectPath;
    }, [projectPath, pos, openKey, directory, active?.key]);
    react.useEffect(() => {
      if (!openKey) return;
      const outside = event => {
        if (!menuRef.current?.contains(event.target) && !triggers.current.get(openKey)?.contains(event.target)) close();
      };
      const reposition = () => measureMenu(openKey);
      const escape = event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        close();
        triggers.current.get(openKey)?.focus();
      };
      reposition();
      menuRef.current?.querySelector('input, .dshRunnerHeaderRowMain, button')?.focus();
      document.addEventListener('pointerdown', outside);
      document.addEventListener('focusin', outside);
      document.addEventListener('keydown', escape);
      window.addEventListener('resize', reposition);
      return () => {
        document.removeEventListener('pointerdown', outside);
        document.removeEventListener('focusin', outside);
        document.removeEventListener('keydown', escape);
        window.removeEventListener('resize', reposition);
      };
    }, [openKey]);
    react.useEffect(() => {
      setLog(null);
      follow.current = true;
      if (!preview) return;
      return logs.stream(preview).subscribe(HEADER_LOG_POLL_MS, value => {
        const text = stripAnsi(value.text);
        setLog({ key: preview.key, bytes: value.bytes, text: text.length > HEADER_LOG_MAX_CHARS
          ? '…（仅显示末尾）\n' + text.slice(-HEADER_LOG_MAX_CHARS) : text });
      }, cause => setLog({ key: preview.key, error: messageOf(cause) }));
    }, [preview?.key]);
    react.useEffect(() => {
      if (follow.current && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
    }, [log]);

    async function perform(item, action) {
      if (pending.has(item.key)) return;
      setPending(keys => new Set(keys).add(item.key));
      setError(null);
      try { await runnerStore.perform(action, { projectPath: item.projectPath, commandId: item.commandId }); }
      catch (cause) { setError({ key: item.key, message: `${item.title}：${messageOf(cause)}` }); }
      finally { setPending(keys => { const next = new Set(keys); next.delete(item.key); return next; }); }
    }
    function locate(item) {
      try { navigation.request(item); close(); }
      catch (cause) { setError({ key: item.key, message: messageOf(cause) }); }
    }
    async function toggleDesktop() {
      close();
      try { await overlay.setEnabled(!(desktop.enabled && desktop.active), projectPath); }
      catch { /* overlay store owns the user-facing error */ }
    }
    function actionButton(item, action, icon, label) {
      return h('button', { type: 'button', className: 'dshRunnerHeaderBtn', 'data-action': action,
        title: label, 'aria-label': label + '：' + item.title, disabled: pending.has(item.key),
        onClick: () => action === 'locate' ? locate(item) : perform(item, action) }, limobIcon(icon, 12));
    }
    function renderItem(item) {
      const status = runnerStatusText(item.status);
      const enabled = item.enabled && !item.runnerOnly;
      const actions = headerActionsFor(item.status, item.hasRunner, item.external, enabled);
      const selected = item.key === previewKey;
      return h('div', { key: item.key, className: 'dshRunnerHeaderRow', 'data-status': item.status,
        'data-selected': selected, 'data-command-id': item.commandId,
        onDoubleClick(event) {
          if (event.target.closest('.dshRunnerHeaderRowActions')) return;
          event.preventDefault(); event.stopPropagation(); locate(item);
        } },
        h('button', { type: 'button', className: 'dshRunnerHeaderRowMain', 'aria-expanded': selected,
          title: `${item.projectPath} · ${item.title} · 单击查看日志，双击定位`,
          'aria-label': `查看 ${item.title} 日志；${status}；按 Enter 定位`,
          onKeyDown(event) {
            if (event.key !== 'Enter' || event.repeat || event.isComposing) return;
            event.preventDefault(); event.stopPropagation(); locate(item);
          },
          onClick: () => setPreviewKey(selected ? null : item.key) },
          h('span', { className: 'dshRunnerHeaderRowName' }, item.title,
            item.ports.length ? h('small', null, item.ports.map(port => ':' + port).join(' ')) : null),
          h('span', { className: 'dshRunnerHeaderRowState', 'data-status': item.status },
            error?.key === item.key ? '失败' : pending.has(item.key) ? '提交中' : status)),
        h('span', { className: 'dshRunnerHeaderRowActions' },
          actionButton(item, 'locate', 'terminal', '定位到运行面板'),
          enabled && h(ResultAction, { command: configById[item.commandId], projectPath: item.projectPath, status: item.status }),
          actions.start && actionButton(item, 'start', 'play', '启动'),
          actions.stop && actionButton(item, 'stop', 'stop', '停止'),
          actions.restart && actionButton(item, 'restart', 'restart', '重启')));
    }
    function renderPreview() {
      const current = log?.key === preview.key ? log : null;
      return h('div', { className: 'dshRunnerLogBubble', 'data-dsh-runner-log-bubble': '1' },
        h('div', { className: 'dshRunnerLogBubbleHead' },
          h('span', { className: 'dshRunnerLogBubbleTitle', title: preview.projectPath }, preview.title),
          current && !current.error && h('span', { className: 'dshRunnerLogBubbleMeta' }, formatBytes(current.bytes)),
          h('button', { type: 'button', className: 'dshRunnerHeaderBtn', 'aria-label': '关闭日志', onClick: () => setPreviewKey(null) }, limobIcon('close', 12))),
        current?.error ? h('div', { className: 'dshRunnerLogBubbleError', role: 'alert' }, current.error)
          : h('pre', { ref: logRef, className: 'dshRunnerLogBubbleBody', tabIndex: 0, 'aria-label': preview.title + ' 日志',
            onScroll({currentTarget: el}) { follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 28; }
          }, !current ? '正在读取日志…' : current.text || '暂无日志输出'));
    }
    function renderGroup(group) {
      const collapsible = directory && !query.trim();
      const show = !collapsible || expanded === group.key;
      const heading = h(collapsible ? 'button' : 'div', { className: 'dshRunnerHeaderGroupHead',
        ...(collapsible && { type: 'button', 'data-action': 'toggle-project', 'aria-expanded': show,
          onClick: () => { setPreviewKey(null); setExpanded(show ? null : group.key); } }) },
        h('span', { className: 'dshRunnerHeaderGroupName' }, group.title,
          h('small', null, group.projectPath)),
        group.current && h('span', { className: 'dshLimobTag' }, '当前'),
        h('span', { className: 'dshRunnerHeaderGroupCount' }, query.trim() ? `${group.items.length} 项` : `${group.active}/${group.items.length} 运行`),
        !query.trim() && group.transitioning > 0 && h('span', { className: 'dshRunnerHeaderGroupIssue' }, `${group.transitioning} 处理中`),
        !query.trim() && group.external > 0 && h('span', { className: 'dshRunnerHeaderGroupIssue' }, `${group.external} 外部`),
        !query.trim() && group.failed > 0 && h('span', { className: 'dshRunnerHeaderGroupIssue', 'data-tone': 'error' }, `${group.failed} 异常`),
        collapsible && limobIcon('chevron', 12));
      return h('section', { key: group.key, className: 'dshRunnerHeaderGroup', 'data-project-path': group.projectPath,
        style: { '--drr-group': projectColorOf(group.projectPath, preferences.current?.projectColors).accent } },
        heading, show && group.items.map(renderItem));
    }
    function renderTrigger(group) {
      const key = group ? group.key : DIRECTORY;
      const title = group ? group.title : '全部项目';
      const isOpen = openKey === key;
      return h('div', { key, className: 'dshRunnerHeaderGroupWrap', 'data-header-project': key },
        h('button', { type: 'button', className: 'dshRunnerHeaderSummary', 'data-project-group': key,
          'data-action': group ? 'project' : DIRECTORY, 'aria-expanded': isOpen,
          style: { '--drr-chip': group ? projectColorOf(group.projectPath, preferences.current?.projectColors).accent : 'var(--drr-brand)' },
          ref: el => { if (el) triggers.current.set(key, el); else triggers.current.delete(key); },
          title: group ? `${group.title} · ${group.projectPath}` : `全部项目（${allGroups.length}）`,
          onClick: () => toggle(key),
          onKeyDown(event) {
            if (event.key !== 'ArrowDown') return;
            event.preventDefault();
            if (!isOpen) toggle(key);
            else menuRef.current?.querySelector('input, button')?.focus();
          } },
          h('span', { className: 'dshRunnerHeaderSummaryProject' }, title),
          group && h('span', { className: 'dshRunnerHeaderSummaryCount' }, `${group.active}/${group.items.length} 运行`),
          !group && headerGroups.length > quick.length && h('span', { className: 'dshRunnerHeaderSummaryCount' }, `+${headerGroups.length - quick.length}`),
          group?.failed > 0 && h('span', { className: 'dshRunnerHeaderSummaryIssue' }, `${group.failed} 异常`),
          h('span', { className: 'dshRunnerHeaderSummaryCaret' }, limobIcon('chevron', 12))));
    }
    if (!pos) return null;
    const menu = openKey && h('div', { className: 'dshRunnerHeaderMenu', ref: menuRef, 'data-dsh-runner-header-menu': '1',
      'data-open-group': openKey, role: 'region', 'aria-label': directory ? '全部项目' : '项目命令',
      style: rect && { top: rect.top, left: rect.left, width: rect.width, maxHeight: rect.maxHeight } },
      directory && h('input', { type: 'search', className: 'dshRunnerHeaderSearch', value: query,
        'aria-label': '搜索项目、命令或端口', placeholder: '搜索项目、命令或端口',
        onChange: event => { setQuery(event.target.value); setPreviewKey(null); } }),
      configError && h('div', { className: 'dshRunnerHeaderMenuError', role: 'alert' }, configError,
        h('button', { type: 'button', onClick: refresh }, '重试')),
      h('div', { className: 'dshRunnerHeaderProjects' }, groups.length ? groups.map(renderGroup)
        : h('div', { className: 'dshRunnerHeaderEmpty' }, query.trim() ? '没有匹配的项目或命令' : '暂无可运行命令')),
      error && h('div', { className: 'dshRunnerHeaderMenuError', role: 'alert' }, error.message),
      preview && renderPreview(),
      h('button', { type: 'button', className: 'dshRunnerHeaderOpen', 'data-action': 'open-panel',
        onClick: () => { openPanel(); close(); } }, '打开运行面板'));
    const desktopOn = desktop.enabled && desktop.active;
    const desktopToggle = h('button', { type: 'button', role: 'switch', className: 'dshRunnerDesktopToggle',
      'data-action': 'desktop-overlay', 'aria-checked': desktopOn ? 'true' : 'false', 'aria-label': '桌面悬浮菜单',
      'data-active': desktopOn ? 'true' : 'false', disabled: desktop.loading,
      title: desktop.error || (desktopOn ? '关闭桌面悬浮菜单' : '开启桌面悬浮菜单，切换到其他窗口或最小化 DSH 后仍可使用'),
      onClick: toggleDesktop },
      h('span', { className: 'dshRunnerDesktopLabel' }, desktop.loading ? '连接中' : '桌面悬浮'),
      h('span', { className: 'dshRunnerDesktopTrack', 'aria-hidden': 'true' }, h('span', { className: 'dshRunnerDesktopKnob' })));
    const desktopError = desktop.error && h('div', { className: 'dshRunnerDesktopError', role: 'alert',
      style: { top: pos.top + 24 + 'px', left: pos.left + 'px' } }, desktop.error);
    return h('div', { className: 'dshRunnerHeaderFloat', 'data-dsh-runner-header': '1',
      style: { top: pos.top, left: pos.left, maxWidth: pos.maxWidth } }, quick.map(renderTrigger), renderTrigger(null),
      desktopToggle, portal(menu), portal(desktopError));
  };
}
