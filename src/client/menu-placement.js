export function headerMenuPlacement(rect, viewportWidth, viewportHeight) {
  var margin = 12, gap = 8;
  var width = Math.max(0, Math.min(420, viewportWidth - margin * 2));
  var below = Math.max(0, viewportHeight - rect.bottom - gap - margin);
  var above = Math.max(0, rect.top - gap - margin);
  var useBelow = below >= Math.min(220, viewportHeight * 0.5) || below >= above;
  var maxHeight = Math.min(560, useBelow ? below : above);
  return {
    width: width,
    left: Math.max(margin, Math.min(rect.left + rect.width / 2 - width / 2, viewportWidth - width - margin)),
    top: useBelow ? rect.bottom + gap : Math.max(margin, rect.top - gap - maxHeight),
    maxHeight: maxHeight
  };
}
