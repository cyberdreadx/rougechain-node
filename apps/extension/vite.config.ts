import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig({
    plugins: [react()],
    resolve: {
        alias: {
            "@": path.resolve(__dirname, "./src"),
            // Shielded pool V2: the wallet logic is the site's own reviewed module, used as it is.
            "@shield-locale": path.resolve(__dirname, "../site-next/src/i18n/locales"),
            "@shield": path.resolve(__dirname, "../site-next/src/shield"),
        },
    },
    // The shielded wallet's prover is a module worker that imports the wasm-bindgen package.
    worker: { format: "es" },
    build: {
        outDir: "dist",
        sourcemap: false,
        minify: "esbuild",
        emptyOutDir: true,
        rollupOptions: {
            input: {
                popup: path.resolve(__dirname, "popup.html"),
                approval: path.resolve(__dirname, "approval.html"),
                shield: path.resolve(__dirname, "shield.html"),
                "service-worker": path.resolve(__dirname, "src/background/service-worker.ts"),
                content: path.resolve(__dirname, "src/content/inject.ts"),
                provider: path.resolve(__dirname, "src/content/provider.ts"),
                "evm-provider": path.resolve(__dirname, "src/content/evm-provider.ts"),
            },
            output: {
                entryFileNames: (chunkInfo) => {
                    if (chunkInfo.name === "service-worker") return "service-worker.js";
                    if (chunkInfo.name === "content") return "content.js";
                    if (chunkInfo.name === "provider") return "provider.js";
                    if (chunkInfo.name === "evm-provider") return "evm-provider.js";
                    return "assets/[name]-[hash].js";
                },
            },
        },
    },
});
