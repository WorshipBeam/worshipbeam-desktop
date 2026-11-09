// The one place that asks which OS the window runs on. navigator.platform is deprecated but is all WebKit offers
// (it has no userAgentData), so if that changes only this file needs to.
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
