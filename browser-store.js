(() => {
  const key = "todo-os-web.tasks.v1";

  function fileLink(value) {
    let url;
    try { url = new URL(value.trim()); } catch {
      throw new Error("请粘贴完整的 GitHub 文件链接。");
    }
    const parts = url.pathname.split("/").filter(Boolean);
    const filePage = url.hostname === "github.com" && parts.length >= 5 &&
      (["blob", "raw"].includes(parts[2]) || (parts[2] === "releases" && parts[3] === "download"));
    const rawFile = url.hostname === "raw.githubusercontent.com" && parts.length >= 4;
    if (url.protocol !== "https:" || url.username || url.password || url.port || (!filePage && !rawFile)) {
      throw new Error("请使用 GitHub 的文件页面、Raw 链接或 Release 附件链接。");
    }
    const segment = parts.at(-1);
    let name = segment;
    try { name = decodeURIComponent(segment); } catch { /* Keep a literal filename if decoding fails. */ }
    return { id: crypto.randomUUID(), url: url.href, name: name.slice(0, 240), uploadedAt: new Date().toISOString() };
  }

  function readState() {
    const saved = localStorage.getItem(key);
    if (!saved) return { revision: 0, tasks: [] };
    const state = JSON.parse(saved);
    if (!Number.isSafeInteger(state.revision) || !Array.isArray(state.tasks)) {
      throw new Error("浏览器中的待办数据无法读取。");
    }
    return state;
  }

  function saveState(previous, tasks, extra = {}) {
    let revision = previous.revision;
    if (tasks.some((task, index) => task !== previous.tasks[index]) || tasks.length !== previous.tasks.length) {
      revision++;
      try {
        localStorage.setItem(key, JSON.stringify({ revision, tasks }));
      } catch {
        throw new Error("未能保存。请检查浏览器是否允许网站储存，或清理空间后再试。");
      }
    }
    return { revision, tasks, desktopReminders: false, nativeOpenExtensions: [], ...extra };
  }

  function updateTask(task, input, now) {
    const { fileLinks = [], ...fields } = input;
    const updated = { ...task, ...fields };
    const changedReminder = updated.scheduledAt !== task.scheduledAt || updated.remind !== task.remind;
    const links = [...(task.attachments ?? [])];
    const existing = new Set(links.map((item) => item.url));
    for (const link of fileLinks) {
      if (existing.has(link.url)) continue;
      existing.add(link.url);
      links.push(link);
    }
    return {
      ...updated, attachments: links,
      completedAt: updated.completed ? task.completedAt ?? now : null,
      remindedAt: changedReminder ? null : task.remindedAt,
      reminderRead: changedReminder ? false : task.reminderRead,
    };
  }

  function applyRequest(path, method, input) {
    const state = readState();
    const now = new Date().toISOString();
    const url = new URL(path, "https://todo-os.invalid");
    if (path === "/api/tasks" && method === "GET") {
      const tasks = state.tasks.map((task) =>
        task.remind && !task.completed && !task.remindedAt && task.scheduledAt && task.scheduledAt <= now
          ? { ...task, remindedAt: now, reminderRead: false } : task);
      return saveState(state, tasks);
    }
    if (path === "/api/tasks" && method === "POST") {
      const id = crypto.randomUUID();
      const task = updateTask({
        id, title: "", category: "personal", quadrant: "later", notes: "", attachments: [],
        scheduledAt: null, remind: false, completed: false, completedAt: null,
        remindedAt: null, reminderRead: false, createdAt: now,
      }, input, now);
      return saveState(state, [task, ...state.tasks], { taskId: id });
    }
    if (path === "/api/reminders/read" && method === "POST") {
      return saveState(state, state.tasks.map((task) =>
        task.remind && !task.completed && task.remindedAt && !task.reminderRead && task.remindedAt <= input.through
          ? { ...task, reminderRead: true } : task));
    }
    const route = /^\/api\/tasks\/([a-f0-9-]+)(?:\/attachments\/([a-f0-9-]+))?$/.exec(url.pathname);
    if (!route) throw new Error("找不到这个操作。");
    const [, taskId, attachmentId] = route;
    const task = state.tasks.find((item) => item.id === taskId);
    if (!task) throw new Error("找不到这条待办。");
    if (attachmentId && method === "DELETE") {
      const attachments = task.attachments.filter((link) => link.id !== attachmentId);
      return saveState(state, state.tasks.map((item) => item === task ? { ...item, attachments } : item));
    }
    if (!attachmentId && method === "DELETE") {
      return saveState(state, state.tasks.filter((item) => item !== task));
    }
    if (!attachmentId && method === "PATCH") {
      return saveState(state, state.tasks.map((item) => item === task ? updateTask(item, input, now) : item));
    }
    throw new Error("找不到这个操作。");
  }

  function request(path, method, input) {
    const reader = window.todoReader;
    if (!reader) throw new Error("同步模块加载失败，请刷新网页。");
    if (reader.active) {
      if (method === "GET" && path === "/api/tasks") return reader.read();
      throw new Error("当前是 Mac 同步清单，请在 Mac 上修改。");
    }
    const run = () => applyRequest(path, method, input);
    return navigator.locks ? navigator.locks.request(key, run) : run();
  }

  window.todoPages = Object.freeze({ fileLink, request, reader: window.todoReader });
})();
