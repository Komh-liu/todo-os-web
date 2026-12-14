const element = (id) => document.getElementById(id);
const browserStore = window.todoPages;
const reader = browserStore?.reader;
const paired = Boolean(reader?.active);
const viewingSnapshot = paired && !reader.writable;
document.body.toggleAttribute("data-snapshot", viewingSnapshot);
const remote = document.body.hasAttribute("data-remote");
const categoryNames = { work: "工作", personal: "个人", life: "生活" };
const quadrants = {
  important: { title: "重要不紧急", icon: "calendar" },
  "urgent-important": { title: "重要且紧急", icon: "bolt" },
  later: { title: "不重要不紧急", icon: "inbox" },
  urgent: { title: "紧急不重要", icon: "clock" },
};
const views = {
  matrix: { title: "四象限", path: "/" },
  timeline: { title: "时间排序", path: "/timeline" },
  files: { title: "文件", path: "/files" },
  reminders: { title: "提醒", path: "/reminders" },
  completed: { title: "已完成", path: "/completed" },
};
const shortDate = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" });
const fullDate = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric" });
const weekday = new Intl.DateTimeFormat("zh-CN", { weekday: "long" });
const clockTime = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const fileSizeFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const markdown = window.markdownit?.({ html: false, breaks: true }).disable("image");
if (markdown) {
  markdown.renderer.rules.link_open = (tokens, index, options, _environment, renderer) => {
    tokens[index].attrSet("target", "_blank");
    tokens[index].attrSet("rel", "noopener noreferrer");
    return renderer.renderToken(tokens, index, options);
  };
  for (const rule of ["th_open", "td_open"]) {
    markdown.renderer.rules[rule] = (tokens, index, options, _environment, renderer) => {
      const token = tokens[index];
      const alignment = token.attrGet("style")?.split(":")[1];
      token.attrs = token.attrs?.filter(([attribute]) => attribute !== "style") ?? null;
      if (["left", "center", "right"].includes(alignment)) token.attrJoin("class", "align-" + alignment);
      return renderer.renderToken(tokens, index, options);
    };
  }
}
const announced = new Map();
const toggling = new Set();
const moving = new Set();
const matrixPanels = new Map();
const matrixGrid = element("matrix-grid");

let tasks = [];
let revision = -1;
let view = viewFromLocation();
let scope = defaultScope(view);
let connected = false;
let desktopReminders = false;
let displayedDate;
let displayedMinute;
let activeRefresh;
let editorTask = null;
let editorTab = "details";
let pendingFiles = [];
let maxAttachmentBytes = 250 * 1024 ** 2;
let nativeOpenExtensions = new Set();
let confirmAction = null;
let matrixDrag = null;
let suppressPointerClick = false;
let syncStatus;

function node(tag, className, label) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (label !== undefined) result.textContent = label;
  return result;
}

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", (browserStore ? "./icons.svg?v=links1#" : "/icons.svg#") + name);
  svg.append(use);
  return svg;
}

function viewFromLocation() {
  if (browserStore) {
    const selected = new URLSearchParams(location.search).get("view");
    return Object.hasOwn(views, selected) ? selected : "matrix";
  }
  return Object.keys(views).find((key) => views[key].path === location.pathname) ?? "matrix";
}

function defaultScope(key) {
  return key === "matrix" || key === "timeline" ? "open" : "all";
}

function dateKey(date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return [date.getFullYear(), month, day].join("-");
}

function timeInputValue(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  return dateKey(date) + "T" + String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
}

function relativeTime(iso) {
  const date = new Date(iso);
  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);

  const key = dateKey(date);
  let label = date.getFullYear() === now.getFullYear() ? shortDate.format(date) : fullDate.format(date);
  if (key === dateKey(now)) label = "今天";
  else if (key === dateKey(tomorrow)) label = "明天";
  else if (key === dateKey(yesterday)) label = "昨天";

  return label + " " + clockTime.format(date);
}

function isActiveReminder(task) {
  return !task.completed && task.remind && task.scheduledAt;
}

function isUnread(task) {
  return isActiveReminder(task) && task.remindedAt && !task.reminderRead;
}

function orderTasks(first, second) {
  if (first.completed !== second.completed) return Number(first.completed) - Number(second.completed);
  if (first.completed) return second.completedAt.localeCompare(first.completedAt);

  const firstTime = first.scheduledAt ?? "\uffff";
  const secondTime = second.scheduledAt ?? "\uffff";
  return firstTime.localeCompare(secondTime) || second.createdAt.localeCompare(first.createdAt);
}

function orderReminders(first, second) {
  return Number(Boolean(second.remindedAt)) - Number(Boolean(first.remindedAt))
    || first.scheduledAt.localeCompare(second.scheduledAt);
}

function taskButton(className, action, task) {
  const button = node("button", className);
  button.type = "button";
  button.dataset.action = action;
  button.dataset.taskId = task.id;
  return button;
}

function taskRow(task, compact = false) {
  const row = node("li", "task-row");
  if (task.completed) row.classList.add("is-complete");

  if (compact) {
    row.dataset.taskId = task.id;
    const handle = taskButton("icon-button drag-handle", "move", task);
    handle.setAttribute("aria-label", "调整象限：" + task.title);
    handle.title = "拖动待办，或点击选择象限";
    handle.append(icon("grip"));
    row.append(handle);
  }

  const toggle = taskButton("task-toggle", "toggle", task);
  toggle.setAttribute("role", "checkbox");
  toggle.setAttribute("aria-checked", String(task.completed));
  toggle.setAttribute("aria-label", (task.completed ? "恢复为待完成：" : "标记完成：") + task.title);
  toggle.title = task.completed ? "恢复为待完成" : "标记完成";
  if (viewingSnapshot) {
    toggle.disabled = true;
    toggle.title = task.completed ? "已完成" : "待完成";
    toggle.setAttribute("aria-label", toggle.title + "：" + task.title);
  }
  toggle.append(icon("check"));

  const details = node("div", "task-details");
  const name = taskButton("task-name", "edit", task);
  name.textContent = task.title;
  name.setAttribute("aria-label", "编辑待办：" + task.title);
  name.title = task.title + " · 编辑";
  if (viewingSnapshot) {
    name.setAttribute("aria-label", "查看待办：" + task.title);
    name.title = task.title + " · 查看";
  }
  const tags = node("div", "task-meta");
  if (compact) {
    const nameLine = node("div", "task-name-line");
    const marker = node("span", "category-marker category-" + task.category);
    marker.title = categoryNames[task.category];
    marker.append(node("span", "visually-hidden", categoryNames[task.category]));
    nameLine.append(marker, name);
    details.append(nameLine);
  } else {
    details.append(name);
    tags.append(node("span", "category category-" + task.category, categoryNames[task.category]));
    const quadrant = task.quadrant ?? "later";
    const tag = node("span", "quadrant-tag", quadrants[quadrant].title);
    tag.dataset.quadrant = quadrant;
    tags.append(tag);
  }
  if (isActiveReminder(task)) {
    const reminderStatus = task.remindedAt
      ? node("span", "row-note reminder-fired", "已到时")
      : node("span", "row-note", "已设提醒");
    tags.append(reminderStatus);
  }
  const time = node("span", "task-time");
  if (task.scheduledAt) {
    const label = node("time", "", relativeTime(task.scheduledAt));
    label.dateTime = task.scheduledAt;
    time.append(icon(isActiveReminder(task) ? "bell" : "clock"), label);
    if (compact) tags.append(time);
  }
  if (task.notes?.trim()) {
    const notes = taskButton("task-extra", "edit-notes", task);
    notes.setAttribute("aria-label", "查看备注：" + task.title);
    notes.title = "查看备注";
    notes.append(icon("list"));
    tags.append(notes);
  }
  if (task.attachments?.length) {
    const files = taskButton("task-extra", "edit-files", task);
    const label = browserStore ? "文件链接" : "附件";
    files.setAttribute("aria-label", "查看 " + task.attachments.length + " 个" + label + "：" + task.title);
    files.title = "查看" + label;
    files.append(icon("paperclip"), node("span", "", String(task.attachments.length)));
    tags.append(files);
  }
  if (tags.childElementCount) details.append(tags);

  const remove = taskButton("icon-button task-delete", "delete", task);
  remove.title = "删除待办";
  remove.setAttribute("aria-label", "删除待办：" + task.title);
  remove.append(icon("trash"));

  row.append(toggle, details);
  if (!compact) row.append(time);
  row.append(remove);
  return row;
}

function buildMatrix() {
  for (const [key, quadrant] of Object.entries(quadrants)) {
    const card = node("section", "quadrant-panel");
    card.dataset.quadrant = key;
    const heading = node("div", "quadrant-heading");
    const badge = node("span", "quadrant-icon");
    badge.append(icon(quadrant.icon));
    const headingCopy = node("div", "quadrant-heading-copy");
    const title = node("h2", "", quadrant.title);
    title.id = "quadrant-" + key;
    card.setAttribute("aria-labelledby", title.id);
    const count = node("span", "quadrant-count");
    headingCopy.append(title, count);

    const add = node("button", "icon-button quadrant-add");
    add.type = "button";
    add.disabled = true;
    add.dataset.create = "";
    add.dataset.quadrant = key;
    add.setAttribute("aria-label", "向「" + quadrant.title + "」添加待办");
    add.title = "添加待办";
    add.append(icon("plus"));
    heading.append(badge, headingCopy, add);

    const list = node("ul", "task-list");
    const empty = node("p", "quadrant-empty", "正在加载…");
    card.append(heading, list, empty);
    matrixGrid.append(card);
    matrixPanels.set(key, { list, empty, count });
  }
}

function focusedTaskAction(container) {
  const active = document.activeElement;
  return container.contains(active) && active.dataset?.taskId ? active.dataset : null;
}

function restoreTaskFocus(container, focused) {
  if (!focused) return;
  const replacement = Array.from(container.querySelectorAll("[data-task-id]")).find((button) =>
    button.dataset.action === focused.action && button.dataset.taskId === focused.taskId
      && button.dataset.attachmentId === focused.attachmentId
  );
  (replacement ?? document.querySelector(".navigation [aria-current='page']"))?.focus({ preventScroll: true });
}

function renderMatrix(visible) {
  if (matrixDrag) {
    matrixDrag.renderPending = true;
    return;
  }

  const focused = focusedTaskAction(matrixGrid);
  const grouped = new Map(Array.from(matrixPanels.keys(), (key) => [key, []]));
  for (const task of visible.sort(orderTasks)) {
    (grouped.get(task.quadrant) ?? grouped.get("later")).push(task);
  }

  for (const [key, { list, empty, count }] of matrixPanels) {
    const items = grouped.get(key);
    list.replaceChildren(...items.map((task) => taskRow(task, true)));
    list.hidden = items.length === 0;
    empty.hidden = items.length > 0;
    empty.textContent = revision < 0 ? "正在加载…" : "暂无待办";
    count.textContent = revision < 0 ? "" : items.length + " 项";
  }
  matrixGrid.setAttribute("aria-busy", String(revision < 0));
  restoreTaskFocus(matrixGrid, focused);
}

function startMatrixDrag(event) {
  if (viewingSnapshot || !connected || matrixDrag || !event.isPrimary || event.button !== 0) return;
  const row = event.target.closest(".task-row[data-task-id]");
  const action = event.target.closest("button")?.dataset.action;
  if (!row || moving.has(row.dataset.taskId)) return;
  if (action === "toggle" || action === "delete") return;
  if (event.pointerType === "touch" && action !== "move") return;

  matrixDrag = {
    pointerId: event.pointerId,
    row,
    taskId: row.dataset.taskId,
    source: row.closest(".quadrant-panel"),
    startX: event.clientX,
    startY: event.clientY,
    frame: 0,
  };
}

function dropPanelAt(drag, x, y) {
  const panel = document.elementFromPoint(x, y)?.closest(".quadrant-panel");
  return panel && panel !== drag.source && matrixGrid.contains(panel) ? panel : null;
}

function paintDrag() {
  const drag = matrixDrag;
  if (!drag?.preview) return;
  drag.frame = 0;

  const edge = 64;
  const top = edge - drag.y;
  const bottom = drag.y - (window.innerHeight - edge);
  const step = top > 0 ? -Math.min(18, Math.ceil(top / 4))
    : bottom > 0 ? Math.min(18, Math.ceil(bottom / 4)) : 0;
  const previousScroll = window.scrollY;
  if (step) window.scrollBy(0, step);

  const offset = 14;
  const x = drag.x + drag.width + offset < window.innerWidth
    ? drag.x + offset : Math.max(6, drag.x - drag.width - offset);
  const y = Math.max(6, Math.min(drag.y + offset, window.innerHeight - drag.preview.offsetHeight - 6));
  drag.preview.style.transform = "translate3d(" + x + "px, " + y + "px, 0)";

  const target = dropPanelAt(drag, drag.x, drag.y);
  if (target !== drag.target) {
    drag.target?.classList.remove("is-drop-target");
    target?.classList.add("is-drop-target");
    drag.target = target;
  }
  if (window.scrollY !== previousScroll) scheduleDragFrame();
}

function scheduleDragFrame() {
  if (matrixDrag?.preview && !matrixDrag.frame) {
    matrixDrag.frame = requestAnimationFrame(paintDrag);
  }
}

function moveMatrixDrag(event) {
  const drag = matrixDrag;
  if (!drag || drag.pointerId !== event.pointerId) return;
  if (!drag.preview) {
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 6) return;

    drag.width = Math.min(drag.row.getBoundingClientRect().width, 336);
    drag.preview = node("div", "drag-preview");
    drag.preview.setAttribute("aria-hidden", "true");
    drag.preview.style.width = drag.width + "px";
    drag.preview.append(icon("grip"), node("span", "", drag.row.querySelector(".task-name").textContent));
    drag.row.classList.add("is-drag-source");
    matrixGrid.classList.add("is-dragging");
    matrixGrid.setPointerCapture(event.pointerId);
    document.body.append(drag.preview);
  }

  event.preventDefault();
  drag.x = event.clientX;
  drag.y = event.clientY;
  scheduleDragFrame();
}

function clearMatrixDrag() {
  const drag = matrixDrag;
  if (!drag) return;
  matrixDrag = null;

  if (drag.preview) {
    suppressPointerClick = true;
    cancelAnimationFrame(drag.frame);
    drag.preview.remove();
    drag.row.classList.remove("is-drag-source");
    drag.target?.classList.remove("is-drop-target");
    matrixGrid.classList.remove("is-dragging");
    if (matrixGrid.hasPointerCapture(drag.pointerId)) matrixGrid.releasePointerCapture(drag.pointerId);
  }
  if (drag.renderPending) requestAnimationFrame(render);
}

function finishMatrixDrag(event) {
  const drag = matrixDrag;
  if (!drag || drag.pointerId !== event.pointerId) return;
  const target = drag.preview && dropPanelAt(drag, event.clientX, event.clientY);
  clearMatrixDrag();
  if (target) moveTaskToQuadrant(drag.taskId, target.dataset.quadrant);
}

async function moveTaskToQuadrant(taskId, quadrant) {
  const task = tasks.find((item) => item.id === taskId);
  if (!task || task.quadrant === quadrant || moving.has(taskId)) return;

  moving.add(taskId);
  try {
    await change("/api/tasks/" + taskId, "PATCH", { quadrant });
    showToast("已移到「" + quadrants[quadrant].title + "」", task.title, "move");
  } catch (error) {
    showToast("未能移动待办", error.message, "error");
  } finally {
    moving.delete(taskId);
  }
}

function timeGroups(visible, now) {
  const past = [];
  const upcoming = [];
  const unscheduled = [];

  for (const task of visible) {
    if (!task.scheduledAt) unscheduled.push(task);
    else if (Date.parse(task.scheduledAt) <= now) past.push(task);
    else upcoming.push(task);
  }

  const byTime = (first, second) => first.scheduledAt.localeCompare(second.scheduledAt)
    || second.createdAt.localeCompare(first.createdAt);
  return [
    ["已过计划时间", past.sort((first, second) => byTime(second, first))],
    ["接下来的待办", upcoming.sort(byTime)],
    ["未设时间", unscheduled.sort((first, second) => second.createdAt.localeCompare(first.createdAt))],
  ];
}

function renderTimeGroups(visible, now) {
  const container = element("timeline-groups");
  const sections = timeGroups(visible, now).filter(([, items]) => items.length);
  const panels = sections.map(([title, items]) => {
    const section = node("section", "timeline-section");
    const heading = node("h2", "", title);
    const list = node("ul", "panel task-list");
    list.append(...items.map((task) => taskRow(task)));
    section.append(heading, list);
    return section;
  });
  container.replaceChildren(...panels);
}

function renderOrdered(visible, now) {
  const orderedView = element("ordered-view");
  const focused = focusedTaskAction(orderedView);
  const timeline = view === "timeline";
  const showGroups = timeline && visible.length > 0;
  const list = element("task-list");
  const groups = element("timeline-groups");
  const emptyScope = view === "reminders" || view === "completed" ? view : scope;
  const emptyStates = {
    reminders: ["暂无提醒", "编辑一项待办，设置计划时间并开启提醒。"],
    completed: ["还没有完成的待办", "勾选待办后，它会出现在这里。"],
    today: ["今天还没有安排", "设置今天的计划时间，就能在这里看到。"],
    open: ["没有待完成的待办", "可以添加新的待办，或者切换到全部。"],
    all: ["还没有待办", "添加一项要做的事，开始整理你的计划。"],
  };
  let [emptyTitle, emptyDescription] = emptyStates[emptyScope];
  if (viewingSnapshot) emptyDescription = emptyScope === "open" ? "切换至「全部」可查看已完成的待办。" : "";
  if (revision < 0) {
    emptyTitle = browserStore || connected ? "正在加载待办…" : "正在连接本机服务…";
    emptyDescription = "";
  }

  if (showGroups) renderTimeGroups(visible, now);
  else groups.replaceChildren();
  list.replaceChildren(...(timeline ? [] : visible.map((task) => taskRow(task))));
  list.hidden = timeline || visible.length === 0;
  groups.hidden = !showGroups;
  element("task-panel").hidden = showGroups;
  element("task-panel").setAttribute("aria-busy", String(revision < 0));
  element("task-empty").hidden = visible.length > 0;
  element("empty-title").textContent = emptyTitle;
  element("empty-description").textContent = emptyDescription;
  element("empty-description").hidden = !emptyDescription;
  element("empty-create").hidden = revision < 0 || !timeline;
  element("section-count").textContent = revision < 0 ? "" : "共 " + visible.length + " 项";
  restoreTaskFocus(orderedView, focused);
}

function formatFileSize(bytes) {
  if (bytes >= 1024 ** 2) return fileSizeFormat.format(bytes / 1024 ** 2) + " MB";
  if (bytes >= 1024) return fileSizeFormat.format(bytes / 1024) + " KB";
  return bytes + " B";
}

function attachmentPath(taskId, attachmentId) {
  const root = "/api/tasks/" + taskId + "/attachments";
  return attachmentId ? root + "/" + attachmentId : root;
}

function attachmentRow(attachment, task, { pending = false, showTask = false } = {}) {
  const row = node("li", "attachment-row");
  const provider = attachment.url ? window.todoFileLinks.provider(attachment.url) : "";
  const cloud = provider === "科大云盘";
  const picture = node("span", "attachment-icon");
  const dot = attachment.name.lastIndexOf(".");
  const extension = dot > 0 ? attachment.name.slice(dot).toLowerCase() : "";
  if (extension === ".pdf") picture.dataset.format = "pdf";
  if (extension === ".ppt" || extension === ".pptx") picture.dataset.format = "slides";
  if (cloud) picture.dataset.format = "cloud";
  picture.append(icon(cloud ? "cloud" : "file"));

  const copy = node("div", "attachment-copy");
  const name = node("strong", "attachment-name", attachment.name);
  name.title = attachment.name;
  const meta = node("div", "attachment-meta");
  meta.append(node("span", "", provider || formatFileSize(attachment.size)));
  if (pending) meta.append(node("span", "attachment-pending", attachment.url ? "待保存" : "待上传"));
  if (showTask) {
    const taskLink = taskButton("attachment-task-link", "edit-files", task);
    taskLink.textContent = task.title;
    taskLink.setAttribute("aria-label", "打开待办：" + task.title);
    taskLink.title = task.title;
    meta.append(taskLink);
    const time = node("time", "", fullDate.format(new Date(attachment.uploadedAt)));
    time.dateTime = attachment.uploadedAt;
    meta.append(time);
  }
  copy.append(name, meta);

  const actions = node("div", "attachment-actions");
  if (pending) {
    const remove = node("button", "icon-button attachment-delete");
    remove.type = "button";
    remove.dataset.action = "remove-pending-file";
    remove.dataset.attachmentId = attachment.id;
    remove.title = attachment.url ? "移除待保存链接" : "移除待上传文件";
    remove.setAttribute("aria-label", remove.title + "：" + attachment.name);
    remove.append(icon("x"));
    actions.append(remove);
  } else {
    if (attachment.url) {
      const link = node("a", "button button-secondary attachment-open");
      link.href = attachment.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      const action = cloud ? "在科大云盘打开" : "在 GitHub 查看";
      link.setAttribute("aria-label", action + "：" + attachment.name);
      link.append(icon("external"), action);
      actions.append(link);
    } else if (nativeOpenExtensions.has(extension)) {
      const open = taskButton("button button-secondary attachment-open", "open-attachment", task);
      open.dataset.attachmentId = attachment.id;
      open.setAttribute("aria-label", "用本机应用打开：" + attachment.name);
      open.title = "用本机应用打开";
      open.append(icon("external"), "打开");
      actions.append(open);
    }
    if (!attachment.url) {
      const download = node("a", "icon-button attachment-download");
      download.href = attachmentPath(task.id, attachment.id);
      download.download = attachment.name;
      download.setAttribute("aria-label", "下载文件：" + attachment.name);
      download.title = "下载文件";
      download.append(icon("download"));
      actions.append(download);
    }
    const remove = taskButton("icon-button attachment-delete", "delete-attachment", task);
    remove.dataset.attachmentId = attachment.id;
    remove.title = attachment.url ? "移除链接" : "删除文件";
    remove.setAttribute("aria-label", remove.title + "：" + attachment.name);
    remove.append(icon("trash"));
    actions.append(remove);
  }
  row.append(picture, copy, actions);
  return row;
}

function renderFiles() {
  const list = element("files-list");
  const focused = focusedTaskAction(list);
  const query = element("files-search").value.trim().toLocaleLowerCase();
  const files = tasks.flatMap((task) => (task.attachments ?? []).map((attachment) => ({ task, attachment })));
  const filtered = files.filter(({ task, attachment }) =>
    attachment.name.toLocaleLowerCase().includes(query) || task.title.toLocaleLowerCase().includes(query)
      || (attachment.url && (attachment.url.toLocaleLowerCase().includes(query)
        || window.todoFileLinks.provider(attachment.url).toLocaleLowerCase().includes(query)))
  );
  filtered.sort((first, second) => second.attachment.uploadedAt.localeCompare(first.attachment.uploadedAt));
  list.replaceChildren(...filtered.map(({ task, attachment }) => attachmentRow(attachment, task, { showTask: true })));
  list.hidden = !filtered.length;
  element("files-empty").hidden = filtered.length > 0;
  element("files-count").textContent = revision < 0 ? "" : query
    ? filtered.length + " 个结果" : files.length + (browserStore ? " 个链接" : " 个附件");
  element("files-empty-title").textContent = revision < 0 ? "正在加载文件…" : query ? "找不到匹配的文件"
    : browserStore ? "暂无文件链接" : "暂无附件";
  element("files-empty-message").textContent = revision < 0 ? "" : query
    ? "换个文件名或待办名称试试。"
    : browserStore ? "在待办的「文件链接」中添加科大云盘或 GitHub 链接。" : "在待办的「附件」中添加文件或分享链接。";
  element("files-empty-link").hidden = revision < 0 || Boolean(query);
  restoreTaskFocus(list, focused);
}

function render() {
  const now = new Date();
  displayedDate = dateKey(now);
  displayedMinute = Math.floor(now.valueOf() / 60000);
  const matrix = view === "matrix";
  const timeline = view === "timeline";
  const files = view === "files";
  const reminders = tasks.filter(isActiveReminder).sort(orderReminders);
  const unread = reminders.filter(isUnread).length;
  const today = tasks.filter((task) => task.scheduledAt && dateKey(new Date(task.scheduledAt)) === displayedDate);
  const completed = tasks.filter((task) => task.completed);

  element("topbar-date").dateTime = displayedDate;
  element("topbar-date").textContent = shortDate.format(now) + " · " + weekday.format(now);
  element("matrix-summary").textContent = revision < 0 ? "正在加载待办…"
    : tasks.length - completed.length + " 项待完成 · 今天 " + today.length + " 项"
      + (completed.length ? " · " + completed.length + " 项已完成" : "");

  element("matrix-view").hidden = !matrix;
  element("ordered-view").hidden = matrix || files;
  element("files-view").hidden = !files;
  element("view-title").textContent = views[view].title;
  let viewDescription = "";
  if (timeline) viewDescription = "逾期单列，接下来的待办按计划时间由近到远排列。";
  if (view === "reminders") {
    viewDescription = viewingSnapshot ? "查看在 Mac 上设置的提醒。"
      : browserStore ? "设置计划时间并打开提醒。网页打开时会提示到期事项。"
      : desktopReminders
      ? "到时会在这里提示。保持本机服务运行，也可接收 macOS 通知。"
      : "为待办设置计划时间并开启提醒，到时可在这里查看。";
  }
  element("view-description").textContent = viewDescription;
  element("view-description").hidden = !viewDescription;
  element("timeline-filters").hidden = !timeline;
  element("read-reminders").hidden = view !== "reminders" || unread === 0;
  element("sample-note").hidden = (!matrix && !timeline) || !tasks.some((task) => task.example);

  for (const button of document.querySelectorAll(".navigation [data-nav]")) {
    if (button.dataset.nav === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  for (const button of document.querySelectorAll("[data-filter]")) {
    button.setAttribute("aria-pressed", String(button.dataset.filter === scope));
  }

  element("notification-dot").hidden = unread === 0;
  element("nav-indicator").hidden = unread === 0;
  document.querySelector(".notification-button").setAttribute("aria-label",
    unread ? "查看提醒，有 " + unread + " 项未读" : "查看提醒"
  );

  if (files) {
    renderFiles();
  } else if (matrix || timeline) {
    let visible = tasks.slice();
    if (scope === "today") visible = today;
    if (scope === "open") visible = tasks.filter((task) => !task.completed);
    if (matrix) renderMatrix(visible);
    else renderOrdered(visible, now);
  } else {
    renderOrdered(view === "reminders" ? reminders : completed.sort(orderTasks), now);
  }
}

function navigate(next, nextScope = defaultScope(next), updateLocation = true) {
  const changedView = view !== next;
  if (changedView || scope !== nextScope) clearMatrixDrag();
  view = next;
  scope = nextScope;
  if (updateLocation && (browserStore ? viewFromLocation() !== next : views[next].path !== location.pathname)) {
    const nextPath = browserStore ? (next === "matrix" ? "./" : "./?view=" + next) : views[next].path;
    history.pushState(null, "", nextPath);
  }
  render();
  if (changedView) window.scrollTo(0, 0);
}

function showToast(title, message = "", kind = "success") {
  const toast = node("div", "toast");
  toast.dataset.kind = kind;
  const badge = node("span", "toast-icon");
  badge.append(icon(["success", "move", "refresh"].includes(kind) ? "check" : "bell"));
  const copy = node("span", "toast-copy");
  copy.append(node("strong", "", title));
  if (message) copy.append(node("span", "", message));
  const close = node("button", "icon-button");
  close.type = "button";
  close.setAttribute("aria-label", "关闭提示");
  close.append(icon("x"));
  close.addEventListener("click", () => toast.remove());
  toast.append(badge, copy, close);

  const stack = element("toast-stack");
  if (kind === "move") stack.querySelector('[data-kind="move"]')?.remove();
  while (stack.children.length >= 3) stack.firstElementChild.remove();
  stack.append(toast);
  const duration = kind === "reminder" ? 12500 : kind === "move" ? 2700 : 4500;
  window.setTimeout(() => toast.remove(), duration);
}

function updateConnection(isOnline) {
  connected = isOnline;
  element("storage-status").textContent = browserStore ? (isOnline ? "浏览器储存" : "储存不可用")
    : isOnline ? (remote ? "已连接主机" : "本机存储") : "服务未连接";
  element("storage-dot").classList.toggle("online", isOnline);
  element("storage-dot").classList.toggle("offline", !isOnline);
  const message = element("connection-message");
  message.textContent = browserStore ? "无法读取浏览器储存。请检查此网站的储存权限。"
    : remote ? "暂时无法连接待办主机，网页会自动重连。"
    : "暂时无法连接本机服务。启动待办 OS 后，网页会自动重连。";
  message.hidden = isOnline;
  for (const button of document.querySelectorAll("[data-create]")) button.disabled = !isOnline || viewingSnapshot;
  updateSyncUI(isOnline);
}

async function request(path, method = "GET", input) {
  if (browserStore) return browserStore.request(path, method, input);
  const options = { method };
  if (input instanceof Blob) {
    options.headers = { "Content-Type": "application/octet-stream" };
    options.body = input;
  } else if (input !== undefined) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(input);
  }

  let response;
  try {
    response = await fetch(path, options);
  } catch {
    updateConnection(false);
    throw new Error("无法连接本机服务。");
  }

  if (remote && response.status === 401) {
    location.assign("/login?next=" + encodeURIComponent(location.pathname + location.search + location.hash));
    throw new Error("请重新登录。");
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "保存失败，请重试。");
  return result;
}

function applySnapshot(snapshot) {
  if (snapshot.revision < revision) return;
  syncStatus = snapshot.deviceSync;
  updateConnection(true);
  if (snapshot.revision === revision && displayedMinute === Math.floor(Date.now() / 60000)) return;

  revision = snapshot.revision;
  tasks = snapshot.tasks;
  desktopReminders = snapshot.desktopReminders;
  maxAttachmentBytes = snapshot.maxAttachmentBytes ?? maxAttachmentBytes;
  nativeOpenExtensions = new Set(snapshot.nativeOpenExtensions ?? []);
  render();
  if (element("task-dialog").open) {
    if (viewingSnapshot) {
      const current = tasks.find(task => task.id === editorTask?.id);
      if (!current) element("task-dialog").close();
      else if (JSON.stringify(current) !== JSON.stringify(editorTask)) openEditor(current, { tab: editorTab });
    } else renderEditorFiles();
  }

  const newlyDue = tasks.filter((task) => isUnread(task) && announced.get(task.id) !== task.remindedAt);
  for (const task of newlyDue) announced.set(task.id, task.remindedAt);
  if (newlyDue.length === 1) showToast("待办提醒", newlyDue[0].title, "reminder");
  if (newlyDue.length > 1) showToast("有 " + newlyDue.length + " 项待办到时", "打开提醒查看详情。", "reminder");
}

function refresh() {
  if (activeRefresh) return activeRefresh;
  activeRefresh = request("/api/tasks")
    .then(applySnapshot)
    .catch(() => updateConnection(false))
    .finally(() => { activeRefresh = null; });
  return activeRefresh;
}

async function change(path, method, input) {
  const snapshot = await request(path, method, input);
  applySnapshot(snapshot);
  return snapshot;
}

function formError(id, message = "") {
  const error = element(id);
  error.hidden = !message;
  error.textContent = message;
}

function syncReminderField(timeChanged = false) {
  const time = element("task-time");
  const reminder = element("task-remind");
  const hasTime = Boolean(time.value);
  if (!hasTime) reminder.checked = false;
  else if (timeChanged && reminder.disabled) reminder.checked = true;

  reminder.disabled = !hasTime;
  element("reminder-help").textContent = hasTime ? "计划时间到达后显示提醒" : "设置计划时间后可开启";
}

function renderNotePreview() {
  const mode = element("note-spread").dataset.mode;
  if (mode === "write") return;
  const preview = element("note-preview");
  const input = element("task-notes");
  if (!input.value.trim()) {
    preview.replaceChildren(node("p", "preview-empty", "暂无备注"));
  } else if (markdown) {
    preview.innerHTML = markdown.render(input.value);
  } else {
    preview.replaceChildren(node("pre", "", input.value));
  }

  const headings = mode === "preview" ? Array.from(preview.querySelectorAll("h1, h2, h3")) : [];
  const bookmarks = headings.map((heading, index) => {
    heading.id = "note-section-" + index;
    const label = heading.textContent.trim();
    const button = node("button", "", label);
    button.type = "button";
    button.dataset.noteBookmark = heading.id;
    button.dataset.level = heading.tagName.slice(1);
    button.title = label;
    const item = node("li");
    item.append(button);
    return item;
  });
  element("note-bookmark-list").replaceChildren(...bookmarks);
  element("note-bookmarks").hidden = !bookmarks.length;
}

function setNoteMode(mode) {
  element("note-spread").dataset.mode = mode;
  element("note-writing").hidden = mode === "preview";
  element("note-format").hidden = mode === "preview";
  element("note-reading").hidden = mode === "write";
  for (const button of document.querySelectorAll("[data-note-mode]")) {
    button.setAttribute("aria-pressed", String(button.dataset.noteMode === mode));
  }
  renderNotePreview();
}

function insertNoteFormat(format) {
  const input = element("task-notes");
  const { selectionStart: start, selectionEnd: end, value } = input;
  const selected = value.slice(start, end);
  const formats = {
    heading: ["## ", "", "小节标题"],
    bold: ["**", "**", "重点"],
    list: ["- ", "", "下一步"],
    code: ["`", "`", "代码"],
  };
  let [prefix, suffix, placeholder] = formats[format];
  if (format === "heading" || format === "list") {
    if (start && value[start - 1] !== "\n") prefix = "\n\n" + prefix;
    if (end < value.length && value[end] !== "\n") suffix = "\n" + suffix;
  }
  const content = selected || placeholder;
  const replacement = prefix + content + suffix;
  if (value.length - (end - start) + replacement.length > input.maxLength) return;
  input.setRangeText(replacement, start, end);
  input.focus();
  input.setSelectionRange(start + prefix.length, start + prefix.length + content.length);
  renderNotePreview();
}

function renderEditorFiles() {
  const saved = tasks.find((task) => task.id === editorTask?.id);
  const attachments = saved?.attachments ?? [];
  const uploadedIds = new Set(attachments.map((file) => file.id));
  const rows = attachments.map((file) => attachmentRow(file, saved));
  for (const item of pendingFiles) {
    if (!uploadedIds.has(item.id) && !(item.url && attachments.some(saved => saved.url === item.url))) {
      const file = item.url ? item : { id: item.id, name: item.file.name, size: item.file.size };
      rows.push(attachmentRow(file, null, { pending: true }));
    }
  }
  element("editor-file-list").replaceChildren(...rows);
  element("editor-file-list").hidden = !rows.length;
  element("editor-file-empty").hidden = rows.length > 0;
  element("editor-file-count").textContent = String(rows.length);
  element("editor-file-count").hidden = !rows.length;
  if (!browserStore) element("upload-limit").textContent = "PDF、PPT、PPTX 等格式 · 每个最多 " + formatFileSize(maxAttachmentBytes);
}

function setEditorTab(tab) {
  editorTab = tab;
  element("task-dialog").dataset.editorTab = tab;
  for (const button of element("editor-tabs").querySelectorAll("button")) {
    const active = button.dataset.editorTab === tab;
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
    element(button.getAttribute("aria-controls")).hidden = !active;
  }
  const title = element("task-title").value.trim();
  element("dialog-task-name").textContent = title;
  element("dialog-task-name").hidden = tab === "details" || !title;
  if (tab === "files") renderEditorFiles();
}

function updateEditorProgress(message = "") {
  const progress = element("task-form-progress");
  progress.textContent = message;
  progress.hidden = !message;
}

function stageAttachments(files) {
  if (element("save-task").disabled) return;
  const oversized = [];
  for (const file of files) {
    if (file.size > maxAttachmentBytes) {
      oversized.push(file.name);
    } else {
      pendingFiles.push({ id: crypto.randomUUID(), file });
    }
  }
  formError("task-form-error", oversized.length
    ? "超过单文件大小上限 " + formatFileSize(maxAttachmentBytes) + "：" + oversized.join("、")
    : "");
  renderEditorFiles();
}

function stageFileLink(required = false) {
  const field = element("file-link-url");
  const title = element("file-link-name");
  if (!required && !field.value.trim() && !title.value.trim()) return true;
  try {
    const link = window.todoFileLinks.create(field.value, title.value);
    const saved = tasks.find((task) => task.id === editorTask?.id)?.attachments ?? [];
    if (![...saved, ...pendingFiles].some((item) => item.url === link.url)) pendingFiles.push(link);
    field.value = "";
    title.value = "";
    formError("task-form-error");
    renderEditorFiles();
    return true;
  } catch (error) {
    setEditorTab("files");
    formError("task-form-error", error.message);
    field.focus();
    return false;
  }
}

function openEditor(task = null, { quadrant = "later", tab = "details" } = {}) {
  if (viewingSnapshot && !task) return;
  if (!connected) return showToast(browserStore ? "浏览器储存不可用" : "无法连接本机服务", "", "error");
  editorTask = task;
  pendingFiles = [];
  element("task-form").reset();
  element("dialog-title").textContent = viewingSnapshot ? "查看待办" : task ? "编辑待办" : "新建待办";
  element("task-title").value = task?.title ?? "";
  element("task-category").value = task?.category ?? "personal";
  element("task-quadrant").value = task?.quadrant ?? quadrant;
  element("task-time").value = timeInputValue(task?.scheduledAt);
  element("task-remind").checked = Boolean(task?.remind);
  element("task-notes").value = task?.notes ?? "";
  element("save-task").textContent = task ? "保存修改" : "创建待办";
  formError("task-form-error");
  updateEditorProgress();
  syncReminderField();
  const defaultNoteMode = matchMedia("(min-width: 44rem)").matches ? "compare" : "write";
  if (viewingSnapshot) {
    for (const field of document.querySelectorAll("#editor-pane-details input, #editor-pane-details select")) {
      if (field.type === "text") field.readOnly = true;
      else field.disabled = true;
    }
    element("task-notes").readOnly = true;
    document.querySelector("#task-dialog .dialog-actions [data-close]").textContent = "关闭";
  }
  setNoteMode(viewingSnapshot || (tab === "notes" && task?.notes?.trim()) ? "preview" : defaultNoteMode);
  setEditorTab(tab);
  renderEditorFiles();
  if (!element("task-dialog").open) element("task-dialog").showModal();
  if (tab !== "details") element("editor-tab-" + tab).focus();
}

function showConfirmation({ path, result, title, description, buttonLabel = "删除" }) {
  confirmAction = { path, result };
  element("confirm-title").textContent = title;
  element("confirm-description").textContent = description;
  element("confirm-button").textContent = buttonLabel;
  formError("confirm-error");
  element("confirm-dialog").showModal();
}

function confirmDeletion(task) {
  if (!task) {
    return showConfirmation({
      path: "/api/examples",
      result: "已清除示例",
      title: "清除示例？",
      description: "将删除清单中的示例待办。",
      buttonLabel: "清除示例",
    });
  }
  showConfirmation({
    path: "/api/tasks/" + task.id,
    result: "已删除待办",
    title: "删除待办？",
    description: "将删除「" + task.title + "」及其提醒和" + (browserStore ? "文件链接。" : "附件。"),
  });
}

function confirmAttachmentDeletion(task, attachment) {
  showConfirmation({
    path: attachmentPath(task.id, attachment.id),
    result: attachment.url ? "已移除链接" : "已删除文件",
    title: attachment.url ? "移除文件链接？" : "删除文件？",
    description: "将从「" + task.title + "」中" + (attachment.url ? "移除" : "删除") + "「" + attachment.name + "」。",
    buttonLabel: attachment.url ? "移除链接" : "删除",
  });
}

async function openLocalAttachment(task, attachment, button) {
  button.disabled = true;
  try {
    await request(attachmentPath(task.id, attachment.id) + "/open", "POST", {});
    showToast("已交给本机应用", attachment.name);
  } catch (error) {
    if (element("task-dialog").open) formError("task-form-error", error.message);
    else showToast("无法打开文件", error.message, "error");
  } finally {
    button.disabled = false;
  }
}

async function toggleTask(task, button) {
  if (toggling.has(task.id)) return;
  toggling.add(task.id);
  button.disabled = true;
  try {
    await change("/api/tasks/" + task.id, "PATCH", { completed: !task.completed });
  } catch (error) {
    showToast("未能更新待办", error.message, "error");
  } finally {
    button.disabled = false;
    toggling.delete(task.id);
  }
}

document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-nav], [data-filter], [data-create], [data-close], [data-action]");
  if (!button || button.disabled) return;
  if (button.dataset.nav) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    return navigate(button.dataset.nav);
  }
  if (button.dataset.filter) return navigate(view, button.dataset.filter);
  if (button.hasAttribute("data-create")) return openEditor(null, { quadrant: button.dataset.quadrant });
  if (button.dataset.close) {
    const dialog = element(button.dataset.close);
    if (!dialog.querySelector("[type='submit']").disabled) dialog.close();
    return;
  }
  if (button.dataset.action === "clear-examples") return confirmDeletion(null);
  if (button.dataset.action === "remove-pending-file") {
    const removed = pendingFiles.find(item => item.id === button.dataset.attachmentId);
    pendingFiles = pendingFiles.filter((item) => item.id !== button.dataset.attachmentId);
    renderEditorFiles();
    element(removed?.url ? "file-link-url" : "choose-attachments").focus();
    return;
  }

  const task = tasks.find((item) => item.id === button.dataset.taskId);
  if (!task) return;
  if (button.dataset.action === "edit") return openEditor(task);
  if (button.dataset.action === "edit-notes") return openEditor(task, { tab: "notes" });
  if (button.dataset.action === "edit-files") return openEditor(task, { tab: "files" });
  if (["delete-attachment", "open-attachment"].includes(button.dataset.action)) {
    const attachment = task.attachments?.find((file) => file.id === button.dataset.attachmentId);
    if (!attachment) return;
    return button.dataset.action === "open-attachment"
      ? openLocalAttachment(task, attachment, button)
      : confirmAttachmentDeletion(task, attachment);
  }
  if (button.dataset.action === "move") {
    openEditor(task);
    if (element("task-dialog").open) element("task-quadrant").focus();
    return;
  }
  if (button.dataset.action === "delete") return confirmDeletion(task);
  if (button.dataset.action === "toggle") return toggleTask(task, button);
});

element("task-time").addEventListener("input", () => syncReminderField(true));
element("files-search").addEventListener("input", renderFiles);
element("editor-tabs").addEventListener("click", (event) => {
  const tab = event.target.closest("[data-editor-tab]");
  if (tab) setEditorTab(tab.dataset.editorTab);
});
element("editor-tabs").addEventListener("keydown", (event) => {
  const tabs = Array.from(element("editor-tabs").querySelectorAll("[data-editor-tab]"));
  const current = tabs.findIndex((tab) => tab.dataset.editorTab === editorTab);
  let next;
  if (event.key === "ArrowRight") next = (current + 1) % tabs.length;
  if (event.key === "ArrowLeft") next = (current + tabs.length - 1) % tabs.length;
  if (event.key === "Home") next = 0;
  if (event.key === "End") next = tabs.length - 1;
  if (next === undefined) return;
  event.preventDefault();
  setEditorTab(tabs[next].dataset.editorTab);
  tabs[next].focus();
});
element("editor-pane-notes").addEventListener("click", (event) => {
  const button = event.target.closest("[data-note-mode], [data-note-format], [data-note-bookmark]");
  if (!button) return;
  if (button.dataset.noteMode) return setNoteMode(button.dataset.noteMode);
  if (button.dataset.noteFormat) return insertNoteFormat(button.dataset.noteFormat);
  const heading = element(button.dataset.noteBookmark);
  if (!heading) return;
  for (const bookmark of element("note-bookmark-list").querySelectorAll("button")) {
    if (bookmark === button) bookmark.setAttribute("aria-current", "location");
    else bookmark.removeAttribute("aria-current");
  }
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  heading.scrollIntoView({ block: "start", behavior: "instant" });
});
element("task-notes").addEventListener("input", renderNotePreview);
element("add-file-link").addEventListener("click", () => stageFileLink(true));
for (const id of ["file-link-url", "file-link-name"]) {
  element(id).addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    stageFileLink(true);
  });
}
if (!browserStore) {
  element("choose-attachments").addEventListener("click", () => element("attachment-picker").click());
  element("attachment-picker").addEventListener("change", (event) => {
    stageAttachments(event.target.files);
    event.target.value = "";
  });
  element("attachment-drop").addEventListener("dragover", (event) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    if (!element("save-task").disabled) event.currentTarget.classList.add("is-over");
  });
  element("attachment-drop").addEventListener("dragleave", (event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.classList.remove("is-over");
  });
  element("attachment-drop").addEventListener("drop", (event) => {
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    event.currentTarget.classList.remove("is-over");
    stageAttachments(event.dataTransfer.files);
  });
}

for (const dialog of document.querySelectorAll("dialog")) {
  dialog.addEventListener("cancel", (event) => {
    if (dialog.querySelector("[type='submit']").disabled) event.preventDefault();
  });
}

element("task-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (viewingSnapshot) return;
  const save = element("save-task");
  if (save.disabled) return;
  formError("task-form-error");
  if (!stageFileLink()) return;

  const title = element("task-title").value.trim();
  if (!title || title.length > 100) {
    setEditorTab("details");
    formError("task-form-error", "请填写 1 到 100 个字的待办名称。");
    return element("task-title").focus();
  }
  const timeField = element("task-time");
  const time = timeField.value;
  const parsed = time ? new Date(time) : null;
  if (timeField.validity.badInput || (parsed && !Number.isFinite(parsed.valueOf()))) {
    setEditorTab("details");
    formError("task-form-error", "请选择有效的计划时间。");
    return timeField.focus();
  }

  const original = editorTask;
  const scheduledAt = original && time === timeInputValue(original.scheduledAt)
    ? original.scheduledAt
    : parsed?.toISOString() ?? null;
  const payload = {
    title,
    category: element("task-category").value,
    quadrant: element("task-quadrant").value,
    notes: element("task-notes").value,
    scheduledAt,
    remind: Boolean(scheduledAt && element("task-remind").checked),
  };
  const totalFiles = pendingFiles.length;
  const links = pendingFiles.filter(item => item.url);
  if (links.length) payload.fileLinks = links;
  let uploading = false;
  save.disabled = true;
  element("editor-fields").disabled = true;
  try {
    let taskId = original?.id;
    if (original) {
      const updates = Object.fromEntries(Object.entries(payload).filter(([key, value]) => original[key] !== value));
      if (Object.hasOwn(updates, "scheduledAt") && !scheduledAt) updates.remind = false;
      const current = tasks.find(task => task.id === original.id);
      if (!current) throw new Error("这条待办已被删除。");
      const conflict = Object.keys(updates).some(key => key !== "fileLinks"
        && current[key] !== original[key] && current[key] !== updates[key]);
      if (conflict) throw new Error("另一台设备改动了相同内容。请复制你的修改，重新打开这条待办核对后再保存。");
      if (Object.keys(updates).length) await change("/api/tasks/" + original.id, "PATCH", updates);
    } else {
      const saved = await change("/api/tasks", "POST", payload);
      taskId = saved.taskId;
    }

    editorTask = { ...payload, id: taskId };
    pendingFiles = pendingFiles.filter(item => item.file);
    const uploadCount = pendingFiles.length;
    if (uploadCount) {
      uploading = true;
      element("dialog-title").textContent = "编辑待办";
      save.textContent = "保存修改";
      for (let index = 0; pendingFiles.length; index++) {
        const { id, file } = pendingFiles[0];
        updateEditorProgress("正在上传 " + (index + 1) + "/" + uploadCount + " · " + file.name);
        const query = new URLSearchParams({ id, name: file.name });
        await change(attachmentPath(taskId) + "?" + query, "POST", file);
        pendingFiles.shift();
        renderEditorFiles();
      }
    }
    element("task-dialog").close();
    if (!original && view !== "matrix" && view !== "timeline" && !(view === "files" && totalFiles)) navigate("matrix");
    if (!original && view === "timeline" && scope === "today"
        && (!scheduledAt || dateKey(new Date(scheduledAt)) !== displayedDate)) {
      navigate("timeline", "open");
    }
    const messages = [];
    if (links.length) messages.push("已保存 " + links.length + " 个文件链接");
    if (uploadCount) messages.push("已上传 " + uploadCount + " 个附件");
    showToast(original ? "已保存修改" : "已添加待办", messages.join("，"));
  } catch (error) {
    formError("task-form-error", uploading ? "待办已保存。附件上传失败，可再次保存重试。" + error.message : error.message);
  } finally {
    save.disabled = false;
    element("editor-fields").disabled = false;
    updateEditorProgress();
  }
});

element("confirm-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = element("confirm-button");
  if (button.disabled || !confirmAction) return;
  const action = confirmAction;
  formError("confirm-error");
  button.disabled = true;
  try {
    await change(action.path, "DELETE");
    element("confirm-dialog").close();
    showToast(action.result);
  } catch (error) {
    formError("confirm-error", error.message);
  } finally {
    button.disabled = false;
  }
});

element("read-reminders").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const timestamps = tasks.filter(isUnread).map((task) => task.remindedAt).sort();
  const through = timestamps.at(-1);
  if (!through) return;

  button.disabled = true;
  try {
    await change("/api/reminders/read", "POST", { through });
  } catch (error) {
    showToast("未能更新提醒", error.message, "error");
  } finally {
    button.disabled = false;
  }
});

document.addEventListener("pointerdown", () => {
  suppressPointerClick = false;
}, { capture: true });

document.addEventListener("click", (event) => {
  if (suppressPointerClick && event.detail > 0) {
    event.preventDefault();
    event.stopImmediatePropagation();
    suppressPointerClick = false;
  }
}, { capture: true });

matrixGrid.addEventListener("pointerdown", startMatrixDrag);
window.addEventListener("pointermove", moveMatrixDrag, { passive: false });
window.addEventListener("pointerup", finishMatrixDrag);
window.addEventListener("pointercancel", (event) => {
  if (event.pointerId === matrixDrag?.pointerId) clearMatrixDrag();
});
matrixGrid.addEventListener("lostpointercapture", (event) => {
  if (event.target === matrixGrid && event.pointerId === matrixDrag?.pointerId) clearMatrixDrag();
});
window.addEventListener("blur", clearMatrixDrag);
window.addEventListener("scroll", scheduleDragFrame, { passive: true });
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && matrixDrag) clearMatrixDrag();
});

buildMatrix();
render();
refresh();
window.setInterval(() => {
  if (!document.hidden) refresh();
}, 2500);
function refreshLatest() {
  reader?.invalidate();
  return refresh();
}
window.addEventListener("focus", refreshLatest);
window.addEventListener("online", refreshLatest);
if (browserStore) window.addEventListener("storage", refresh);
window.addEventListener("popstate", () => {
  const current = viewFromLocation();
  navigate(current, defaultScope(current), false);
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshLatest();
});

function syncDescription() {
  if (paired) {
    if (reader.warning) return reader.warning;
    return reader.updatedAt ? "最近同步 · " + relativeTime(reader.updatedAt) : "正在读取加密清单…";
  }
  if (syncStatus?.writable && !syncStatus.online) return "正在连接双向同步服务，连接后请重新打开配对码。";
  if (syncStatus?.writable && syncStatus.online) return syncStatus.state === "retry" ? "双向同步已连接，备用副本等待更新。" : "双向同步已连接";
  if (syncStatus?.state === "retry") return "暂时无法同步，待办已保存在本机，稍后自动重试。";
  if (syncStatus?.state === "pending") return "正在同步新的修改…";
  return syncStatus?.updatedAt ? "已同步 · " + relativeTime(syncStatus.updatedAt) : "";
}

function updateSyncUI(online) {
  const trigger = element("sync-trigger");
  trigger.hidden = !(browserStore || syncStatus) || remote;
  if (trigger.hidden) return;
  const warning = paired && reader.warning;
  trigger.toggleAttribute("data-pending", Boolean(warning) || Boolean(syncStatus && syncStatus.state !== "ready"));
  element("sync-label").textContent = paired ? (warning ? "等待连接" : viewingSnapshot ? "只读清单" : "双向同步")
    : browserStore ? "连接 Mac"
    : syncStatus.state === "retry" ? "等待同步" : syncStatus.state === "pending" ? "同步中" : "设备同步";
  trigger.title = syncDescription() || "连接 Mac 的待办清单";
  if (element("sync-dialog").open) element("sync-status").textContent = syncDescription();
  if (!browserStore) {
    if (location.hash === "#devices") {
      history.replaceState(null, "", location.pathname + location.search);
      openSyncDialog();
    }
    return;
  }
  element("sync-notice").hidden = false;
  element("sync-notice-text").textContent = paired
    ? viewingSnapshot ? "旧版只读清单 · 请重新扫描 Mac「设备同步」里的二维码以开启编辑"
      : reader.online ? "已连接 Mac · 修改会同步到其他设备" : reader.updatedAt ? "备用清单 · " + relativeTime(reader.updatedAt) : "正在连接 Mac…"
    : "这份清单只保存在此浏览器。首次连接请扫描 Mac 上的二维码，或打开专属链接。";
  element("sync-notice-action").textContent = paired ? "刷新" : "如何连接";
  if (paired) {
    element("storage-status").textContent = !online || warning ? "等待同步" : viewingSnapshot ? "只读 · 已同步" : "已双向同步";
    element("storage-dot").classList.toggle("online", online && !warning);
    element("storage-dot").classList.toggle("offline", !online || Boolean(warning));
    element("connection-message").hidden = !warning && online;
    element("connection-message").textContent = warning || "同步清单暂不可用。";
  }
}

function drawPairingCode({ size, pixels }) {
  const canvas = element("sync-code");
  const scale = 8;
  canvas.width = canvas.height = (size + 8) * scale;
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#173c30";
  for (let i = 0; i < pixels.length; i++) {
    if (pixels[i] === "1") context.fillRect((i % size + 4) * scale, (Math.floor(i / size) + 4) * scale, scale, scale);
  }
  canvas.hidden = false;
}

async function openSyncDialog() {
  const dialog = element("sync-dialog");
  if (dialog.open || remote) return;
  const link = element("sync-open");
  const status = element("sync-status");
  const intro = element("sync-intro");
  const detail = element("sync-detail");
  status.textContent = syncDescription();
  dialog.showModal();
  if (paired) {
    element("sync-title").textContent = "Mac 同步清单";
    intro.textContent = viewingSnapshot
      ? "当前为旧版只读链接。在 Mac 本机点击「设备同步」，用此设备重新扫码即可编辑。"
      : "与 Mac 共用一份清单，可新增、编辑、拖动和完成待办。保存时 Mac 需要开机联网。";
    detail.textContent = "断开后会切回此浏览器原来的清单。下次连接需重新扫描二维码或打开专属链接。";
    element("sync-disconnect").hidden = element("sync-refresh").hidden = false;
  } else if (browserStore) {
    element("sync-title").textContent = "连接 Mac 的待办";
    intro.textContent = "在运行待办 OS 的 Mac 上打开本机网页，点击右上角「设备同步」。手机可用相机扫码，其他电脑可打开复制的专属链接。";
    detail.textContent = "配对后显示 Mac 的清单。此浏览器原来的待办会保留，可随时切回。";
    link.href = "http://127.0.0.1:8787/#devices";
    link.textContent = "在这台 Mac 上配对";
    link.hidden = false;
  } else if (syncStatus) {
    intro.textContent = syncStatus.writable
      ? "用手机相机扫码，或在其他设备上打开专属链接。已用过旧版只读链接的设备需重新扫码一次。"
      : "用手机相机扫码，或在其他设备上打开专属链接查看清单。";
    detail.textContent = syncStatus.writable
      ? "持有链接的人可查看、修改和删除待办，请勿转发。Mac 需保持联网，附件和论文留在本机。"
      : "持有链接的人能查看待办和备注，请勿转发。";
    try {
      const pair = await request("/api/device-sync/pair", "POST", {});
      if (!dialog.open) return;
      drawPairingCode(pair);
      link.href = pair.url;
      link.hidden = element("sync-copy").hidden = false;
    } catch {
      status.textContent = "无法生成配对链接，请检查本机服务并重试。";
    }
  }
}

async function syncNow(button) {
  button.disabled = true;
  try {
    await refreshLatest();
    if (!element("sync-dialog").open && !reader.warning) {
      element("toast-stack").querySelector('[data-kind="refresh"]')?.remove();
      showToast("已刷新同步清单", "", "refresh");
    } else if (!element("sync-dialog").open) {
      showToast("未能更新清单", reader.warning, "error");
    }
  } finally { button.disabled = false; }
}

element("sync-trigger").addEventListener("click", openSyncDialog);
element("sync-notice-action").addEventListener("click", e => paired ? syncNow(e.currentTarget) : openSyncDialog());
element("sync-refresh").addEventListener("click", e => syncNow(e.currentTarget));
element("sync-disconnect").addEventListener("click", () => {
  try { reader.disconnect(); } catch (error) { element("sync-status").textContent = error.message; }
});
element("sync-copy").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  try {
    await navigator.clipboard.writeText(element("sync-open").href);
    button.textContent = "已复制";
    setTimeout(() => { button.textContent = "复制专属链接"; }, 2400);
  } catch {
    element("sync-status").textContent = "请右键点击「打开同步网页」，选择复制链接。";
  }
});
element("sync-dialog").addEventListener("close", () => {
  element("sync-open").removeAttribute("href");
  element("sync-open").hidden = element("sync-copy").hidden = element("sync-code").hidden = true;
  element("sync-code").width = 0;
});
window.addEventListener("hashchange", () => {
  if (!browserStore && syncStatus && location.hash === "#devices") updateSyncUI(connected);
});
