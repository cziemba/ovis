// Marks are from Simple Icons (CC0-1.0).
(() => {
  /**
   * An iPad asking for the desktop site says "Macintosh", so a Mac with touch is iOS.
   * @param {{ userAgentData?: { platform?: string }, userAgent?: string, maxTouchPoints?: number }} nav
   * @returns {"mac" | "ios" | "windows" | "linux" | "android" | "unknown"}
   */
  function downloadPlatform(nav) {
    const hint = (nav.userAgentData?.platform ?? "").trim().toLowerCase();
    if (hint === "android") return "android";
    if (hint === "ios" || hint === "ipados") return "ios";
    if (hint === "macos") return (nav.maxTouchPoints ?? 0) > 1 ? "ios" : "mac";
    if (hint === "windows") return "windows";
    if (hint === "linux") return "linux";
    const ua = nav.userAgent ?? "";
    if (/Android/i.test(ua)) return "android";
    if (/iPhone|iPad|iPod/i.test(ua)) return "ios";
    if (/Macintosh|Mac OS X/i.test(ua)) return (nav.maxTouchPoints ?? 0) > 1 ? "ios" : "mac";
    if (/Windows/i.test(ua)) return "windows";
    if (/CrOS/i.test(ua)) return "unknown";
    if (/Linux|X11/i.test(ua)) return "linux";
    return "unknown";
  }

  const SHELL = { command: "curl -fsSL https://ovis.sh/install.sh | sh", run: "Run it in Terminal, and Ovis opens in your browser." };
  const POWERSHELL = { command: "irm https://ovis.sh/install.ps1 | iex", run: "Run it in PowerShell, and Ovis opens in your browser." };

  /**
   * What the download button copies on a computer, and the line that says where to run it. A phone has neither: its
   * button opens the store.
   * @param {ReturnType<typeof downloadPlatform>} platform
   * @returns {{ command: string, run: string } | undefined}
   */
  function installCommand(platform) {
    if (platform === "ios" || platform === "android") return undefined;
    return platform === "windows" ? POWERSHELL : SHELL;
  }

  /**
   * The line under the download rows, from GitHub's latest release: the newest vX.Y.Z, which the commands install.
   * @param {{ tag_name?: unknown, published_at?: unknown } | null} release the answer of GET /repos/ovis-sh/ovis/releases/latest
   * @returns {{ text: string, href: string } | undefined}
   */
  function releaseLine(release) {
    const tag = release?.tag_name, published = release?.published_at;
    if (typeof tag !== "string" || !/^v\d+\.\d+\.\d+$/.test(tag)) return undefined;
    if (typeof published !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(published)) return undefined;
    const day = new Date(published);
    if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== published.slice(0, 10)) return undefined;
    return { text: `${tag} · ${published.slice(0, 10)}`, href: `https://github.com/ovis-sh/ovis/releases/tag/${tag}` };
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { downloadPlatform, installCommand, releaseLine };
    return;
  }

  const platform = downloadPlatform(navigator);
  const APPLE = "M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 6.33c.64-.78 1.08-1.86.96-2.94-.93.04-2.06.62-2.72 1.4-.58.68-1.1 1.79-.96 2.84 1.04.08 2.08-.52 2.72-1.3z";
  const BUTTONS = {
    android: { mark: "M18.4395 5.5586c-.675 1.1664-1.352 2.3318-2.0274 3.498-.0366-.0155-.0742-.0286-.1113-.043-1.8249-.6957-3.484-.8-4.42-.787-1.8551.0185-3.3544.4643-4.2597.8203-.084-.1494-1.7526-3.021-2.0215-3.4864a1.1451 1.1451 0 0 0-.1406-.1914c-.3312-.364-.9054-.4859-1.379-.203-.475.282-.7136.9361-.3886 1.5019 1.9466 3.3696-.0966-.2158 1.9473 3.3593.0172.031-.4946.2642-1.3926 1.0177C2.8987 12.176.452 14.772 0 18.9902h24c-.119-1.1108-.3686-2.099-.7461-3.0683-.7438-1.9118-1.8435-3.2928-2.7402-4.1836a12.1048 12.1048 0 0 0-2.1309-1.6875c.6594-1.122 1.312-2.2559 1.9649-3.3848.2077-.3615.1886-.7956-.0079-1.1191a1.1001 1.1001 0 0 0-.8515-.5332c-.5225-.0536-.9392.3128-1.0488.5449zm-.0391 8.461c.3944.5926.324 1.3306-.1563 1.6503-.4799.3197-1.188.0985-1.582-.4941-.3944-.5927-.324-1.3307.1563-1.6504.4727-.315 1.1812-.1086 1.582.4941zM7.207 13.5273c.4803.3197.5506 1.0577.1563 1.6504-.394.5926-1.1038.8138-1.584.4941-.48-.3197-.5503-1.0577-.1563-1.6504.4008-.6021 1.1087-.8106 1.584-.4941z", label: "Get it on Android", href: "https://play.google.com/store/apps/details?id=sh.ovis.app", tip: "Google Play", aria: "Get Ovis for Android on Google Play" },
    ios: { mark: APPLE, label: "Get it on iPhone", href: "https://apps.apple.com/app/id6824664162", tip: "App Store", aria: "Get Ovis for iPhone on the App Store" },
  };
  // a phone's button opens the store, whose app is versioned on its own: no line there
  if (platform !== "ios" && platform !== "android") {
    fetch("https://api.github.com/repos/ovis-sh/ovis/releases/latest").then((r) => (r.ok ? r.json() : null)).then((release) => {
      const line = releaseLine(release);
      if (!line) return;
      const show = () => {
        for (const note of document.querySelectorAll(".dl-version")) {
          const notes = document.createElement("a");
          notes.href = line.href;
          notes.textContent = window.ovisT ? window.ovisT("What's new") : "What's new";
          note.replaceChildren(`${line.text} · `, notes);
          note.hidden = false;
        }
      };
      show();
      // the language picker sets <html lang>: the link's text follows it
      new MutationObserver(show).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
    }).catch((error) => console.warn("ovis.sh: could not read the latest release", error));
  }

  const install = installCommand(platform);
  if (install) {
    for (const button of document.querySelectorAll("button.dl-primary")) button.dataset.copy = install.command;
    for (const code of document.querySelectorAll(".dl-cmd code")) code.textContent = install.command;
    for (const run of document.querySelectorAll(".dl-run")) run.textContent = install.run;
    return;
  }
  const store = BUTTONS[platform];
  for (const line of document.querySelectorAll(".dl-cmd, .dl-run")) line.hidden = true;
  for (const button of document.querySelectorAll("button.dl-primary")) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("fill", "currentColor");
    path.setAttribute("d", store.mark);
    svg.append(path);
    const label = document.createElement("span");
    label.textContent = store.label;
    const link = document.createElement("a");
    link.className = "dl-primary";
    link.href = store.href;
    link.dataset.tip = store.tip;
    link.setAttribute("aria-label", store.aria);
    link.append(svg, label);
    button.replaceWith(link);
  }
})();
