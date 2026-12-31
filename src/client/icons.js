export function createIcons(h) {
  /**
   * 插件图标集：统一 24 网格 / 2px 描边 / round 端点，只用 SVG，不用文字符号或 emoji。
   * 播放、停止是实心（媒体控件惯例），其余为线性图标；颜色一律 currentColor。
   */
  var LIMOB_ICONS = {
    play: { solid: true, paths: ["M8 4.8v14.4L20 12z"] },
    stop: { solid: true, paths: ["M8.2 6h7.6A2.2 2.2 0 0 1 18 8.2v7.6a2.2 2.2 0 0 1-2.2 2.2H8.2A2.2 2.2 0 0 1 6 15.8V8.2A2.2 2.2 0 0 1 8.2 6z"] },
    restart: { paths: ["M1 4v6h6", "M3.5 15a9 9 0 1 0 2.1-9.4L1 10"] },
    refresh: { paths: ["M23 4v6h-6", "M1 20v-6h6", "M3.5 9a9 9 0 0 1 14.9-3.4L23 10", "M1 14l4.6 4.4A9 9 0 0 0 20.5 15"] },
    chevron: { paths: ["M6 9l6 6 6-6"] },
    plus: { paths: ["M12 5v14", "M5 12h14"] },
    close: { paths: ["M6 6l12 12", "M18 6L6 18"] },
    trash: { paths: ["M3.5 6.5h17", "M8.5 6.5V4.8A1.8 1.8 0 0 1 10.3 3h3.4a1.8 1.8 0 0 1 1.8 1.8v1.7", "M6.2 6.5l.9 12a2 2 0 0 0 2 1.9h5.8a2 2 0 0 0 2-1.9l.9-12", "M10 10.5v6.5", "M14 10.5v6.5"] },
    edit: { paths: ["M17.4 3.6a2.2 2.2 0 0 1 3 3L8 19l-4 1 1-4z"] },
    up: { paths: ["M12 19V5", "M5.5 11.5 12 5l6.5 6.5"] },
    down: { paths: ["M12 5v14", "M18.5 12.5 12 19l-6.5-6.5"] },
    sliders: { paths: ["M4 8h3.5", "M11.5 8H20", "M4 16h8", "M16 16h4"], dots: [[9.5, 8], [14, 16]] },
    copy: { paths: ["M20 9h-8.5A2.5 2.5 0 0 0 9 11.5V20a2.5 2.5 0 0 0 2.5 2.5H20A2.5 2.5 0 0 0 22.5 20v-8.5A2.5 2.5 0 0 0 20 9z", "M5 15H4.5A2.5 2.5 0 0 1 2 12.5v-8A2.5 2.5 0 0 1 4.5 2h8A2.5 2.5 0 0 1 15 4.5V5"] },
    external: { paths: ["M14 3h7v7", "M21 3 11 13", "M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5"] },
    window: { paths: ["M4 4h16v16H4z", "M4 9h16", "M7 6.5h.01"] },
    terminal: { paths: ["M4 17l6-6-6-6", "M12 19h8"] },
    alert: { paths: ["M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z", "M12 9v4", "M12 17h.01"] },
    check: { paths: ["M20 6 9 17l-5-5"] }
  };

  /** 取一个图标：limobIcon("play", 13)。未知名字返回 null（不渲染）。 */
  function limobIcon(name, size) {
    var spec = LIMOB_ICONS[name];
    if (spec === undefined) return null;
    var pixels = typeof size === "number" && size > 0 ? size : 15;
    var solid = spec.solid === true;
    var children = [];
    for (var i = 0; i < spec.paths.length; i += 1) {
      children.push(h("path", { key: "p" + String(i), d: spec.paths[i] }));
    }
    if (Array.isArray(spec.dots)) {
      for (var j = 0; j < spec.dots.length; j += 1) {
        children.push(h("circle", {
          key: "c" + String(j),
          cx: spec.dots[j][0],
          cy: spec.dots[j][1],
          r: 2.2,
          fill: "currentColor",
          stroke: "none"
        }));
      }
    }
    return h("svg", {
      width: pixels,
      height: pixels,
      viewBox: "0 0 24 24",
      "aria-hidden": "true",
      focusable: "false",
      fill: solid ? "currentColor" : "none",
      stroke: solid ? "currentColor" : "currentColor",
      "stroke-width": solid ? "1.2" : "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round"
    }, children);
  }

  /** 左侧导航「运行」面板图标：描边播放三角（props.size），与宿主图标同为线性风格。 */
  function RunnerPanelIcon(props) {
    var size = props !== undefined && props !== null && typeof props.size === "number" ? props.size : 16;
    return h("svg", {
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      "aria-hidden": "true",
      focusable: "false",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.8",
      "stroke-linecap": "round",
      "stroke-linejoin": "round"
    }, h("path", { d: "M8.5 4.8v14.4L20 12z" }));
  }
  return { limobIcon, RunnerPanelIcon };
}
