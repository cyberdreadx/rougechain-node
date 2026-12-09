import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** `--name: value;` pairs of the first `:root { … }` block of a stylesheet. */
function rootTokens(css: string): Record<string, string> {
    const start = css.indexOf(":root");
    const open = css.indexOf("{", start);
    let depth = 0;
    let end = open;
    for (let i = open; i < css.length; i++) {
        if (css[i] === "{") depth++;
        if (css[i] === "}" && --depth === 0) {
            end = i;
            break;
        }
    }
    const out: Record<string, string> = {};
    for (const m of css.slice(open + 1, end).matchAll(/(--[a-z-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
    return out;
}

describe("the popup uses the site's brand tokens", () => {
    const brand = rootTokens(readFileSync(new URL("../../../packages/brand/tokens.css", import.meta.url), "utf8"));
    const popup = rootTokens(readFileSync(new URL("../src/index.css", import.meta.url), "utf8"));

    it("every colour of the brand has the same value in the popup", () => {
        const colours = ["--bg", "--surface", "--raised", "--border", "--ink", "--muted", "--red", "--magenta", "--violet", "--live", "--warning", "--error", "--gradient", "--radius", "--motion"];
        for (const name of colours) {
            expect(brand[name], `${name} is missing from packages/brand/tokens.css`).toBeTruthy();
            expect(popup[name], name).toBe(brand[name]);
        }
    });

    it("the popup uses the brand's typefaces first", () => {
        expect(popup["--font"].startsWith('"Space Grotesk"')).toBe(true);
        expect(popup["--mono"].startsWith('"IBM Plex Mono"')).toBe(true);
        expect(brand["--font"].startsWith('"Space Grotesk"')).toBe(true);
        expect(brand["--mono"].startsWith('"IBM Plex Mono"')).toBe(true);
    });

    it("the older tabs' colour names resolve to the same palette", async () => {
        const config = (await import("../tailwind.config.js")).default as { theme: { extend: { colors: Record<string, string> } } };
        const c = config.theme.extend.colors;
        expect([c.background, c.card, c.secondary, c.border, c.foreground, c["muted-foreground"], c.accent, c.success, c.warning, c.destructive]).toEqual([
            brand["--bg"], brand["--surface"], brand["--raised"], brand["--border"], brand["--ink"], brand["--muted"], brand["--violet"], brand["--live"], brand["--warning"], brand["--error"],
        ]);
    });
});
