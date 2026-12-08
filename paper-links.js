(() => {
  const key = "todo-os-web.papers.v1";
  const form = document.getElementById("paper-link-form");
  const title = document.getElementById("paper-title");
  const url = document.getElementById("paper-url");
  const list = document.getElementById("paper-links");
  const empty = document.getElementById("paper-empty");
  const message = document.getElementById("paper-link-error");

  function httpsLink(value) {
    const link = new URL(value);
    if (link.protocol !== "https:" || link.username || link.password) throw new Error("请填写 HTTPS 论文网页链接。");
    return link;
  }

  function read() {
    const links = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(links)) throw new Error("无法读取论文链接。");
    return links;
  }

  function showError(error) {
    message.textContent = error?.message ?? "";
    message.hidden = !error;
  }

  function render() {
    try {
      const rows = read().map((entry) => {
        const link = httpsLink(entry.url);
        const row = document.createElement("li");
        row.className = "attachment-row paper-link-row";
        const copy = document.createElement("div");
        copy.className = "attachment-copy";
        const open = document.createElement("a");
        open.className = "attachment-name";
        open.href = link.href;
        open.target = "_blank";
        open.rel = "noopener noreferrer";
        open.textContent = entry.title;
        const host = document.createElement("div");
        host.className = "attachment-meta";
        host.textContent = link.hostname;
        copy.append(open, host);
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "text-button";
        remove.setAttribute("aria-label", "移除链接：" + entry.title);
        remove.textContent = "移除";
        remove.addEventListener("click", () => {
          try {
            localStorage.setItem(key, JSON.stringify(read().filter(({ id }) => id !== entry.id)));
            showError();
            render();
          } catch (error) { showError(error); }
        });
        row.append(copy, remove);
        return row;
      });
      list.replaceChildren(...rows);
      empty.hidden = rows.length > 0;
    } catch {
      showError(new Error("无法读取论文链接。请检查浏览器是否允许网站储存。"));
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    try {
      const name = title.value.trim();
      if (!name) throw new Error("请填写论文标题。");
      const link = httpsLink(url.value.trim());
      const previous = read();
      localStorage.setItem(key, JSON.stringify([
        { id: crypto.randomUUID(), title: name, url: link.href },
        ...previous.filter((entry) => entry.url !== link.href),
      ]));
      form.reset();
      showError();
      render();
    } catch (error) {
      showError(error);
    }
  });
  window.addEventListener("storage", (event) => { if (event.key === key) render(); });
  render();
})();
