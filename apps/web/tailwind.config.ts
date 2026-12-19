import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: "#0a0b0e",
        surface: "#101216",
        "surface-raised": "#161920",
        "surface-hover": "#1b1f28",
        line: "#22262f",
        "line-strong": "#2e333f",
        ink: "#e8eaee",
        "ink-muted": "#949cab",
        "ink-subtle": "#6b7280",
        accent: {
          DEFAULT: "#5b7cfa",
          hover: "#6d8bff",
          soft: "rgba(91,124,250,0.12)",
          border: "rgba(91,124,250,0.32)",
        },
        success: {
          DEFAULT: "#2fbf7d",
          soft: "rgba(47,191,125,0.12)",
          border: "rgba(47,191,125,0.28)",
        },
        warning: {
          DEFAULT: "#d9a441",
          soft: "rgba(217,164,65,0.12)",
          border: "rgba(217,164,65,0.28)",
        },
        danger: {
          DEFAULT: "#e5544f",
          soft: "rgba(229,84,79,0.12)",
          border: "rgba(229,84,79,0.28)",
        },
        info: {
          DEFAULT: "#4a9de0",
          soft: "rgba(74,157,224,0.12)",
          border: "rgba(74,157,224,0.28)",
        },
      },
      borderRadius: {
        sm: "4px",
        DEFAULT: "6px",
        md: "8px",
        lg: "10px",
        xl: "14px",
      },
      fontSize: {
        "2xs": ["10px", { lineHeight: "14px", letterSpacing: "0.04em" }],
        xs: ["11px", { lineHeight: "16px" }],
        sm: ["12px", { lineHeight: "18px" }],
        base: ["13px", { lineHeight: "20px" }],
        md: ["14px", { lineHeight: "21px" }],
        lg: ["16px", { lineHeight: "24px" }],
        xl: ["19px", { lineHeight: "26px" }],
        "2xl": ["24px", { lineHeight: "32px" }],
        "3xl": ["30px", { lineHeight: "38px" }],
      },
      boxShadow: {
        card: "0 1px 2px rgba(0,0,0,0.28)",
        raised: "0 4px 16px -4px rgba(0,0,0,0.5)",
        overlay: "0 16px 48px -12px rgba(0,0,0,0.7)",
      },
      keyframes: {
        "fade-in": {
          from: { opacity: "0" },
          to: { opacity: "1" },
        },
        "slide-in-right": {
          from: { transform: "translateX(100%)" },
          to: { transform: "translateX(0)" },
        },
        "slide-in-left": {
          from: { transform: "translateX(-100%)" },
          to: { transform: "translateX(0)" },
        },
        "scale-in": {
          from: { opacity: "0", transform: "translateY(4px) scale(0.98)" },
          to: { opacity: "1", transform: "translateY(0) scale(1)" },
        },
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        shimmer: {
          "100%": { transform: "translateX(100%)" },
        },
        "pulse-dot": {
          "0%, 100%": { opacity: "1" },
          "50%": { opacity: "0.35" },
        },
      },
      animation: {
        "fade-in": "fade-in 140ms ease-out",
        "slide-in-right": "slide-in-right 220ms cubic-bezier(0.32, 0.72, 0, 1)",
        "slide-in-left": "slide-in-left 220ms cubic-bezier(0.32, 0.72, 0, 1)",
        "scale-in": "scale-in 140ms cubic-bezier(0.32, 0.72, 0, 1)",
        shimmer: "shimmer 1.6s infinite",
        "pulse-dot": "pulse-dot 1.8s ease-in-out infinite",
      },
    },
  },
  plugins: [],
};

export default config;
