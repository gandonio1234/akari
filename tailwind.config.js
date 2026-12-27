/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: "rgb(var(--c-canvas) / <alpha-value>)",
        surface: "rgb(var(--c-surface) / <alpha-value>)",
        elevated: "rgb(var(--c-elevated) / <alpha-value>)",
        line: "rgb(var(--c-line) / <alpha-value>)",
        ink: "rgb(var(--c-ink) / <alpha-value>)",
        muted: "rgb(var(--c-muted) / <alpha-value>)",
        accent: "rgb(var(--c-accent) / <alpha-value>)",
        "accent-strong": "rgb(var(--c-accent-strong) / <alpha-value>)",
        "accent-ink": "rgb(var(--c-accent-ink) / <alpha-value>)",
        rosewarn: "rgb(var(--c-danger) / <alpha-value>)",
        // Backwards-compatible aliases
        gold: "rgb(var(--c-accent) / <alpha-value>)",
        "gold-dim": "rgb(var(--c-accent-strong) / <alpha-value>)",
      },
      fontFamily: {
        sans: [
          "Onest",
          "Noto Sans",
          "Noto Sans JP",
          "system-ui",
          "-apple-system",
          "sans-serif",
        ],
        serifjp: ["Noto Serif JP", "Georgia", "serif"],
      },
    },
  },
  plugins: [],
};
