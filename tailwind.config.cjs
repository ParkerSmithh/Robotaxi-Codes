// Tailwind, compiled at build time (scripts/build.mjs) instead of Cybercab Hunter's
// in-browser CDN runtime. Colors are the design tokens in public/css/site.css.
const v = name => `rgb(var(${name}) / <alpha-value>)`;
module.exports = {
  content: ['./site/**/*.html', './public/js/**/*.js'],
  theme: {
    extend: {
      colors: {
        void: v('--bg'), panel: v('--surface'), raised: v('--surface-2'), ink: v('--ink'),
        mist: v('--n-300'), fog: v('--n-400'), dim: v('--n-500'), line: v('--line'),
        gold: v('--gold'), danger: v('--danger'), ok: v('--ok-ink')
      },
      fontFamily: { sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'], mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'] },
      maxWidth: { site: '1200px' },
      borderRadius: { lg: '8px', xl: '10px', '2xl': '14px', '3xl': '16px' }
    }
  },
  corePlugins: { preflight: true }
};
