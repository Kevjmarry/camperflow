// The code companies paste into their website to show the booking widget.
// Booking system PR 7: includes a small script that sizes the iframe to the widget's height
// (the widget posts { type: 'camperflow-widget-height', height }, see WidgetAutoHeight).
// The script only listens to messages from the CamperFlow origin and from its own iframe(s),
// so several widgets on one page work and other sites' messages are ignored.

export function widgetEmbedSnippet(origin: string, locale: string, companyId: string): string {
  return [
    '<iframe',
    `  src="${origin}/${locale}/widget/${companyId}"`,
    '  data-camperflow-widget',
    '  width="100%"',
    '  height="600"',
    '  frameborder="0"',
    '  style="border:none;border-radius:8px;"',
    '></iframe>',
    '<script>',
    'window.addEventListener("message", function (e) {',
    `  if (e.origin !== "${origin}" || !e.data || e.data.type !== "camperflow-widget-height") return;`,
    '  document.querySelectorAll("iframe[data-camperflow-widget]").forEach(function (f) {',
    '    if (f.contentWindow === e.source) f.style.height = e.data.height + "px";',
    '  });',
    '});',
    '</script>',
  ].join('\n')
}
