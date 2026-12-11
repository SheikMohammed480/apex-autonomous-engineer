/** @type {import('tailwindcss').Config} */
const v = (name) => `rgb(var(--${name}) / <alpha-value>)`;
const accent = Object.fromEntries(['50','100','200','300','400','500','600','700','800','900','950'].map((k) => [k, v(`ac-${k}`)]));

export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: { 0: v('ink-0'), 1: v('ink-1'), 2: v('ink-2'), 3: v('ink-3'), 4: v('ink-4') },
        line: { DEFAULT: v('line'), 2: v('line2') },
        fg0: v('fg0'), fg1: v('fg1'), fg2: v('fg2'), fg3: v('fg3'), fg4: v('fg4'),
        // The accent colour is user-selectable: violet/purple/indigo all follow it.
        violet: accent, purple: accent, indigo: accent,
      }
    },
  },
  plugins: [],
}
