/** What `write-design.mjs` of the harness saves for the example of its skill `define-design`. */
export const KIT_CSS = `/* The design of this app. A color has its value for light first, and then the one for dark. */
:root {
  color-scheme: light dark;
  --color-background: light-dark(#ffffff, #141414);
  --color-surface: light-dark(#f4f3f0, #1e1e1e);
  --color-text: light-dark(#1b1b1a, #ececea);
  --color-quiet: light-dark(#5c5b57, #a9a8a3);
  --color-line: light-dark(#dcdad4, #34332f);
  --color-main: light-dark(#1f5a45, #8fd3b6);
  --color-on-main: light-dark(#ffffff, #10261d);
  --color-good: light-dark(#1a6b32, #86d69b);
  --color-warning: light-dark(#8a5300, #f0c069);
  --color-bad: light-dark(#a8201a, #f0948d);
  --font-text: Inter, system-ui, sans-serif;
  --font-title: Inter, system-ui, sans-serif;
  --font-code: ui-monospace, monospace;
  --text-small: 0.8125rem;
  --text-body: 1rem;
  --text-section: 1.25rem;
  --text-title: 1.875rem;
  --spacing: 0.25rem;
  --radius-control: 4px;
  --radius-card: 8px;
}
`;
