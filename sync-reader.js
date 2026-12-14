(() => {
  const sources = {
    raw: "https://raw.githubusercontent.com/Komh-liu/todo-os-web/device-sync/tasks.bin",
    api: "https://api.github.com/repos/Komh-liu/todo-os-web/contents/tasks.bin?ref=device-sync",
    pages: "./sync.bin",
  };
  const storage = "todo-os-web.device.v1";
  const settings = "todo-os-web.edit.v2";
  const validKey = text => /^[A-Za-z0-9_-]{43}$/.test(text || "");
  const validHost = text => /^[a-z0-9-]{1,63}$/.test(text || "");
  const pairing = location.hash.startsWith("#sync=");
  const params = new URLSearchParams(location.hash.slice(1));
  if (pairing) history.replaceState(null, "", location.pathname + location.search);
  function stored(name) {
    try { return localStorage.getItem(name); }
    catch { return null; }
  }
  let remembered;
  try { remembered = JSON.parse(stored(settings)); } catch { /* allow a fresh pairing */ }
  const secret = pairing ? params.get("sync") : stored(storage);
  const active = pairing || Boolean(secret);
  const editor = params.get("edit") || (stored(storage) === secret ? remembered?.edit : null);
  const writable = validKey(editor);
  let via = pairing ? params.get("via") : remembered?.via;
  let latest;
  let online = false;
  let failure = "";
  let saved = !pairing;
  let nextCheck = 0;
  let nextApi = 0;
  let serial = Promise.resolve();
  let unconfirmed;
  const encoder = new TextEncoder();
  const keys = new Map();

  function remember() {
    try {
      const options = JSON.stringify({ edit: writable ? editor : null, via });
      if (stored(settings) !== options) localStorage.setItem(settings, options);
      if (stored(storage) !== secret) localStorage.setItem(storage, secret);
      saved = true;
    } catch { saved = false; }
  }

  function aes(value) {
    if (!keys.has(value)) {
      const key = Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/") + "="), c => c.charCodeAt(0));
      keys.set(value, crypto.subtle.importKey("raw", key, "AES-GCM", false, ["decrypt", "encrypt"]));
    }
    return keys.get(value);
  }

  async function decrypt(bytes, key, context) {
    const clear = await crypto.subtle.decrypt({
      name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: encoder.encode(context),
    }, await aes(key), bytes.subarray(12));
    const snapshot = JSON.parse(new TextDecoder().decode(clear));
    if (!Number.isSafeInteger(snapshot.revision) || !Array.isArray(snapshot.tasks)
        || !Number.isFinite(Date.parse(snapshot.updatedAt))) throw new Error("invalid");
    return snapshot;
  }

  async function download(address, options, timeout) {
    const controller = new AbortController();
    const handle = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(address, {
        cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
        redirect: "error", signal: controller.signal, ...options,
      });
      if (!response.ok) throw new Error("unreachable");
      return new Uint8Array(await response.arrayBuffer());
    } finally { clearTimeout(handle); }
  }

  // The relay never receives the keys. Authenticate the reply against this request's random ID.
  async function live(host, message) {
    if (!validHost(host)) throw new Error("missing");
    const mode = writable ? "edit" : "view";
    const key = writable ? editor : secret;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const body = await crypto.subtle.encrypt({
      name: "AES-GCM", iv, additionalData: encoder.encode("todo/req/v2/" + mode),
    }, await aes(key), encoder.encode(JSON.stringify(message)));
    const packet = new Uint8Array(iv.length + body.byteLength);
    packet.set(iv);
    packet.set(new Uint8Array(body), iv.length);
    const data = await download("https://" + host + ".trycloudflare.com/v2/" + mode,
      { method: "POST", headers: { "Content-Type": "text/plain" }, body: packet }, message.method === "GET" ? 6500 : 12000);
    return decrypt(data, key, "todo/res/v2/" + message.id);
  }

  async function backup(source) {
    const url = sources[source] + (source === "api" ? "&" : "?") + "v=" + Date.now();
    const options = source === "api" ? { headers: { Accept: "application/vnd.github.raw+json" } } : {};
    const bytes = await download(url, options, 4500);
    try { return await decrypt(bytes, secret, "todo-os-web/snapshot/v1"); }
    catch { throw new Error("invalid"); }
  }

  async function discover() {
    const attempts = [backup("pages"), backup("raw")];
    if (Date.now() > nextApi) {
      nextApi = Date.now() + 120000;
      attempts.push(backup("api"));
    }
    const results = await Promise.allSettled(attempts);
    const valid = results.filter(r => r.status === "fulfilled").map(r => r.value)
      .sort((a, b) => b.revision - a.revision || b.updatedAt.localeCompare(a.updatedAt));
    if (!valid.length && results.some(r => r.reason?.message === "invalid")) throw new Error("invalid");
    return valid;
  }

  function accept(snapshot, liveConnection) {
    if (latest && snapshot.revision < latest.revision) return;
    if (validHost(snapshot.via)) via = snapshot.via;
    latest = snapshot;
    online = liveConnection;
    remember();
  }

  async function load() {
    online = false;
    if (!validKey(secret) || (pairing && params.has("edit") && !writable)) {
      failure = "专属链接不完整，请用系统相机重新扫描 Mac 上的二维码。";
      return;
    }
    if (!window.crypto?.subtle || !crypto.randomUUID) {
      failure = "当前浏览器不支持加密同步。请在新版 Safari、Chrome 或 Edge 中打开专属链接。";
      return;
    }
    const message = { id: crypto.randomUUID(), method: "GET", path: "/api/tasks" };
    const tried = new Set();
    async function connect(host) {
      if (!validHost(host) || tried.has(host)) return false;
      tried.add(host);
      try {
        const snapshot = await live(host, message);
        accept(snapshot, true);
        failure = "";
        return online;
      } catch { return false; }
    }
    if (await connect(via)) return;
    try {
      const backups = await discover();
      for (const snapshot of backups) {
        if (await connect(snapshot.via)) return;
      }
      if (backups[0]) accept(backups[0], false);
    } catch (error) {
      if (error.message === "invalid" && !latest) {
        failure = "无法解密，请从 Mac「设备同步」重新扫码或复制完整链接。";
        return;
      }
    }
    failure = latest ? "正在显示上次同步的清单。尚未连到 Mac，请检查 Mac 是否开机联网，网页会自动重连。"
      : "未连到 Mac 或备用清单。请检查网络，或用 Mac「设备同步」中最新的二维码重试。";
  }

  async function request(path, method, input, revision) {
    if (method === "GET") {
      if (Date.now() >= nextCheck) {
        await load();
        nextCheck = Date.now() + (online ? 4000 : 12000);
      }
      if (!latest) throw new Error(failure);
      return latest;
    }
    if (!writable) throw new Error("这是旧版只读链接，请重新扫描 Mac 上的设备同步码。");
    if (!latest) throw new Error("尚未读取到同步清单。");
    if (!online) await load();
    if (!online) throw new Error("Mac 尚未连接，修改未保存。请保留当前页面，待恢复连接后重试。");
    const signature = JSON.stringify([path, method, input]);
    const message = unconfirmed?.signature === signature ? unconfirmed.message :
      { id: crypto.randomUUID(), method, path, input, revision };
    let updated;
    try { updated = await live(via, message); }
    catch {
      unconfirmed = { signature, message };
      nextCheck = 0;
      online = false;
      failure = "未收到 Mac 确认，正在重新连接。";
      throw new Error("未收到 Mac 的保存确认，请核对清单后重试。");
    }
    unconfirmed = null;
    const { error, ...state } = updated;
    accept(state, true);
    failure = "";
    nextCheck = 0;
    if (error) throw new Error(error);
    return state;
  }

  function disconnect() {
    try {
      localStorage.removeItem(settings);
      localStorage.removeItem(storage);
    } catch { throw new Error("浏览器无法清除配对信息。"); }
    location.replace("./");
  }

  window.addEventListener("storage", event => {
    if (event.key === settings) {
      try {
        const current = JSON.parse(event.newValue);
        if ((current?.edit || null) !== (editor || null)) location.reload();
      } catch { location.reload(); }
    }
    if (event.key === storage || event.key === null) location.reload();
  });
  window.addEventListener("hashchange", () => {
    if (location.hash.startsWith("#sync=")) location.reload();
  });
  window.todoReader = Object.freeze({
    active, writable, disconnect, invalidate: () => { nextCheck = 0; },
    request(path, method, input) {
      const revision = latest?.revision;
      const result = serial.then(() => request(path, method, input, revision));
      serial = result.catch(() => {});
      return result;
    },
    get online() { return online; },
    get warning() { return failure || (latest && !saved ? "此浏览器无法保存配对，下次请再次使用专属链接。" : ""); },
    get updatedAt() { return latest?.updatedAt; },
  });
})();
