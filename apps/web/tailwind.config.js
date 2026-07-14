/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          400: '#a78bfa',
          500: '#8b5cf6',
          600: '#7c3aed',
        },
        surface: {
          DEFAULT: '#0f0f13',
          card:    '#16161e',
          hover:   '#1e1e2a',
          border:  '#2a2a3a',
        },
      },
    },
  },
  plugins: [],
}