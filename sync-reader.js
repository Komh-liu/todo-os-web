(() => {
  const address = "https://raw.githubusercontent.com/Komh-liu/todo-os-web/device-sync/tasks.bin";
  const storageKey = "todo-os-web.device.v1";
  const match = /^#sync=([A-Za-z0-9_-]{43})$/.exec(location.hash);
  const pairing = location.hash.startsWith("#sync=");
  if (pairing) history.replaceState(null, "", location.pathname + location.search);

  function storedKey() {
    try { return localStorage.getItem(storageKey); }
    catch { return null; }
  }
  const previous = storedKey();
  const secret = pairing ? match?.[1] : previous;
  const active = pairing || Boolean(secret);
  let last = null;
  let cryptoKey;
  let nextPoll = 0;
  let failure = "";
  let saved = Boolean(previous && secret === previous);
  let pending;

  async function decrypt(data) {
    if (!cryptoKey) {
      const raw = Uint8Array.from(atob(secret.replace(/-/g, "+").replace(/_/g, "/") + "="), c => c.charCodeAt(0));
      cryptoKey = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
    }
    const clear = await crypto.subtle.decrypt({
      name: "AES-GCM", iv: data.subarray(0, 12),
      additionalData: new TextEncoder().encode("todo-os-web/snapshot/v1"),
    }, cryptoKey, data.subarray(12));
    const snapshot = JSON.parse(new TextDecoder().decode(clear));
    if (!Number.isSafeInteger(snapshot.revision) || !Array.isArray(snapshot.tasks)
        || !Number.isFinite(Date.parse(snapshot.updatedAt))) throw new Error();
    return snapshot;
  }

  async function load() {
    if (!secret) throw new Error("专属链接不完整，请重新扫描 Mac 上的二维码。");
    let data;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(address + "?v=" + Date.now(), {
        cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal: controller.signal,
      });
      if (!response.ok) throw new Error();
      data = new Uint8Array(await response.arrayBuffer());
    } catch {
      throw new Error("暂时无法获取同步清单。请检查网络及 Mac 的同步状态，网页会自动重试。");
    } finally {
      clearTimeout(timeout);
    }

    let current;
    try { current = await decrypt(data); }
    catch { throw new Error("无法解密这份清单，请重新扫描 Mac 上的二维码。"); }
    if (last && current.revision < last.revision) throw new Error("同步源尚未更新，正在保留更新的清单。");
    if (saved && storedKey() !== secret) throw new Error("此浏览器已切换清单，请刷新页面。");
    if (!saved) {
      try {
        localStorage.setItem(storageKey, secret);
        saved = true;
      } catch { /* The current view can still be used without persistent storage. */ }
    }
    last = current;
    failure = "";
  }

  async function read() {
    if (Date.now() >= nextPoll && !pending) {
      nextPoll = Date.now() + 15000;
      pending = load().catch(error => { failure = error.message; }).finally(() => { pending = null; });
    }
    await pending;
    if (!last) throw new Error(failure || "正在连接同步清单…");
    return { ...last, desktopReminders: false, nativeOpenExtensions: [] };
  }

  function disconnect() {
    if (saved) {
      try { localStorage.removeItem(storageKey); }
      catch { throw new Error("浏览器无法清除配对信息。"); }
    }
    location.replace("./");
  }

  window.addEventListener("storage", event => {
    if (event.key === storageKey || event.key === null) location.reload();
  });
  window.addEventListener("hashchange", () => {
    if (location.hash.startsWith("#sync=")) location.reload();
  });
  window.todoReader = Object.freeze({
    active, read, disconnect, invalidate: () => { nextPoll = 0; },
    get warning() { return failure || (last && !saved ? "此浏览器无法保存配对，下次请再次使用专属链接。" : ""); },
    get updatedAt() { return last?.updatedAt; },
  });
})();
