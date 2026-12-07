/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Geist"', '-apple-system', 'BlinkMacSystemFont', 'sans-serif'],
        display: ['"Geist"', '-apple-system', 'BlinkMacSystemFont', 'sans-serif'],
        mono: ['"Geist Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      colors: {
        ground: {
          main: '#0B0B0D',
          alt: '#131316',
          panel: '#1B1C20',
          dark: '#08080A',
        },
        ink: {
          DEFAULT: '#F4F4F6',
          body: '#D8D8DE',
          muted: '#9494A0',
        },
      },
      spacing: {
        18: '4.5rem',
        30: '7.5rem',
      },
    },
  },
  plugins: [],
};
