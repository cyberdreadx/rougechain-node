/**
 * The older tabs are written with these semantic colour names. They now resolve to the site's
 * brand palette (packages/brand/tokens.css), so every screen changes with the theme; the
 * redesigned screens use the classes in src/index.css instead.
 *
 * @type {import('tailwindcss').Config}
 */
export default {
    content: ["./src/**/*.{js,ts,jsx,tsx}", "./popup.html", "./approval.html"],
    theme: {
        extend: {
            colors: {
                background: "#07060c",
                foreground: "#f5f1fa",
                card: "#100d18",
                "card-foreground": "#f5f1fa",
                // The site's primary control is ink on the dark ground, not a colour.
                primary: "#f5f1fa",
                "primary-foreground": "#07060c",
                secondary: "#181420",
                "secondary-foreground": "#f5f1fa",
                muted: "#181420",
                "muted-foreground": "#a69eaf",
                accent: "#a481f8",
                "accent-foreground": "#f5f1fa",
                destructive: "#ff8394",
                success: "#69d9bf",
                warning: "#e5bb78",
                border: "#2c2636",
                input: "#07060c",
                ring: "#a481f8",
            },
            fontFamily: {
                sans: ["Space Grotesk", "system-ui", "sans-serif"],
                mono: ["IBM Plex Mono", "ui-monospace", "monospace"],
            },
        },
    },
    plugins: [],
};
