// One set of supported link formats for the Mac server and both browser views.
(() => {
  const errorMessage = "请粘贴科大云盘分享链接或 GitHub 文件链接。";

  function parse(value, title = "") {
    if (typeof value !== "string" || typeof title !== "string") throw new Error(errorMessage);
    const text = value.trim();
    const markdown = /^\[([^\]]*)\]\((https:\/\/[^\s]+)\)$/i.exec(text);
    const address = markdown?.[2] ?? text;
    if (!/^https:\/\/[^\s\\]+$/i.test(address)) throw new Error(errorMessage);
    let url;
    try { url = new URL(address); } catch { throw new Error(errorMessage); }
    if (url.username || url.password || url.port || url.href.length > 4096) throw new Error(errorMessage);

    const parts = url.pathname.split("/").filter(Boolean);
    let name = parts.at(-1);
    if (url.hostname === "pan.ustc.edu.cn") {
      if (!/^\/share\/index\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) {
        throw new Error("请使用科大云盘的分享地址，格式为 https://pan.ustc.edu.cn/share/index/…");
      }
      name = "科大云盘分享 · " + name.slice(-6);
    } else {
      const filePage = url.hostname === "github.com" && parts.length >= 5 &&
        (["blob", "raw"].includes(parts[2]) || (parts[2] === "releases" && parts[3] === "download"));
      const rawFile = url.hostname === "raw.githubusercontent.com" && parts.length >= 4;
      if (!filePage && !rawFile) throw new Error(errorMessage);
      try { name = decodeURIComponent(name); } catch { /* Keep the literal filename. */ }
    }
    const label = markdown?.[1].trim();
    const displayName = title.trim() || (label && label !== address ? label : name);
    return { url: url.href, name: displayName.slice(0, 240) };
  }

  function provider(address) {
    return address.startsWith("https://pan.ustc.edu.cn/") ? "科大云盘" : "GitHub";
  }

  function create(value, title) {
    return { ...parse(value, title), id: crypto.randomUUID(), uploadedAt: new Date().toISOString() };
  }

  const fileLinks = Object.freeze({ parse, provider, create });
  if (typeof module === "object" && module.exports) module.exports = fileLinks;
  else window.todoFileLinks = fileLinks;
})();
