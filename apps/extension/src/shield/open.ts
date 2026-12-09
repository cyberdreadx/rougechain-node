/**
 * Opens the shield screen in a browser tab, or focuses the one that is already open (a second
 * tab would only say that the shielded wallet is open elsewhere).
 */
export async function openShieldTab(): Promise<void> {
    const url = chrome.runtime.getURL("shield.html");
    try {
        // Lists this extension's own open pages; needs no permission (Chrome 116+).
        const open = await chrome.runtime.getContexts({ contextTypes: ["TAB" as chrome.runtime.ContextType], documentUrls: [url] });
        const tab = open.find((c) => c.tabId >= 0);
        if (tab) {
            await chrome.tabs.update(tab.tabId, { active: true });
            if (tab.windowId >= 0) await chrome.windows.update(tab.windowId, { focused: true });
            return;
        }
    } catch {
        /* older browser: open a new tab */
    }
    await chrome.tabs.create({ url });
}
