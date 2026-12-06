/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      colors: {
        obsidian: {
          950: '#09090B',
          900: '#111113',
          850: '#16161A',
          800: '#18181B',
        },
      },
      keyframes: {
        scanline: {
          '0%, 100%': { transform: 'translateY(8px)', opacity: '0.25' },
          '50%': { transform: 'translateY(196px)', opacity: '0.9' },
        },
        modalIn: {
          '0%': { opacity: '0', transform: 'translateY(8px) scale(0.98)' },
          '100%': { opacity: '1', transform: 'translateY(0) scale(1)' },
        },
        marquee: {
          '0%': { transform: 'translateX(0%)' },
          '100%': { transform: 'translateX(-50%)' },
        },
        dashFlow: {
          '0%': { strokeDashoffset: '48' },
          '100%': { strokeDashoffset: '0' },
        },
      },
      animation: {
        scanline: 'scanline 3.4s cubic-bezier(0.4, 0, 0.2, 1) infinite',
        'modal-in': 'modalIn 180ms cubic-bezier(0.16, 1, 0.3, 1) forwards',
        marquee: 'marquee 32s linear infinite',
        'dash-flow': 'dashFlow 1.8s linear infinite',
      },
    },
  },
  plugins: [],
};
