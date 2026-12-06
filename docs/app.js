(() => {
  const API = (window.REMOTE_ADMIN_API || "").replace(/\/$/, "");
  const $ = (id) => document.getElementById(id);
  const tokenInput = $("token");
  const form = $("commandForm");
  const commandInput = $("command");
  const usernameInput = $("username");
  const sendButton = $("sendButton");
  const historyList = $("historyList");
  const serverList = $("serverList");
  const sessionKey = "remoteAdminToken";
  const history = new Map();
  let refreshTimer = null;
  let polling = false;

  function setNotice(element, message, kind = "") {
    element.textContent = message;
    element.className = `notice ${kind}`.trim();
  }

  function setConnection(online, message) {
    $("connectionDot").classList.toggle("online", online);
    $("connectionLabel").textContent = message;
  }

  function getToken() {
    return sessionStorage.getItem(sessionKey) || "";
  }

  async function api(path, options = {}) {
    if (!API || API.includes("YOUR-WORKER")) {
      throw new Error("Set the Cloudflare Worker URL in config.js first.");
    }
    const headers = { ...(options.headers || {}) };
    if (options.body) headers["Content-Type"] = "application/json";
    if (getToken()) headers.Authorization = `Bearer ${getToken()}`;

    const response = await fetch(`${API}${path}`, { ...options, headers, cache: "no-store" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    return data;
  }

  function make(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function renderServers(servers) {
    $("serverCount").textContent = String(servers.length);
    serverList.replaceChildren();
    if (!servers.length) {
      serverList.append(make("div", "empty-state", "No active servers have checked in yet."));
      return;
    }

    for (const server of servers) {
      const card = make("div", "server-card");
      const top = make("div", "server-top");
      top.append(make("span", "", `${server.players.length} player${server.players.length === 1 ? "" : "s"}`));
      top.append(make("span", "server-place", `Place ${server.placeId}`));
      card.append(top);

      const tags = make("div", "player-tags");
      for (const player of server.players) {
        const tag = make("span", "player-tag", player.username);
        tag.title = player.displayName || player.username;
        tags.append(tag);
      }
      if (server.players.length === 0) tags.append(make("span", "player-tag", "Empty server"));
      card.append(tags);
      serverList.append(card);
    }
  }

  async function refreshServers() {
    if (polling || !getToken()) return;
    polling = true;
    try {
      const data = await api("/api/admin/servers", { method: "GET" });
      renderServers(data.servers || []);
      setConnection(true, "Connected");
      setNotice($("authNotice"), "Admin token accepted.", "success");
    } catch (error) {
      setConnection(false, "Connection error");
      setNotice($("authNotice"), error.message, "error");
    } finally {
      polling = false;
    }
  }

  function renderHistory() {
    historyList.replaceChildren();
    const items = Array.from(history.values()).reverse();
    if (!items.length) {
      historyList.append(make("div", "empty-state", "No commands sent in this session."));
      return;
    }

    for (const item of items) {
      const row = make("div", "history-item");
      const left = make("div");
      left.append(make("div", "history-title", `${item.commandText} → ${item.username}`));
      const details = [item.time, item.result].filter(Boolean).join(" · ");
      left.append(make("div", "history-meta", details));
      const status = make("span", `status ${item.status}`, item.status);
      row.append(left, status);
      historyList.append(row);
    }
  }

  async function watchCommand(commandId) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < 65_000) {
      await new Promise((resolve) => setTimeout(resolve, 1800));
      const item = history.get(commandId);
      if (!item) return;
      try {
        const data = await api(`/api/admin/command?id=${encodeURIComponent(commandId)}`, { method: "GET" });
        const command = data.command;
        item.status = command.status;
        item.result = command.result || "";
        renderHistory();
        if (["completed", "failed", "expired"].includes(command.status)) return;
      } catch (error) {
        item.result = error.message;
        renderHistory();
        return;
      }
    }
    const item = history.get(commandId);
    if (item && ["queued", "delivered"].includes(item.status)) {
      item.result = "Still waiting. Check whether the Roblox server is online.";
      renderHistory();
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    setNotice($("formNotice"), "");
    if (!getToken()) {
      setNotice($("formNotice"), "Connect with your admin token first.", "error");
      return;
    }

    sendButton.disabled = true;
    const input = commandInput.value.trim();
    try {
      const data = await api("/api/admin/execute", {
        method: "POST",
        body: JSON.stringify({ username: usernameInput.value.trim(), input }),
      });
      const item = {
        id: data.commandId,
        username: data.targetUsername,
        commandText: input,
        time: new Date().toLocaleTimeString(),
        status: data.status || "queued",
        result: "Queued for the matching server.",
      };
      history.set(data.commandId, item);
      renderHistory();
      setNotice($("formNotice"), `Queued for ${data.targetUsername}. Tracking delivery…`, "success");
      watchCommand(data.commandId);
    } catch (error) {
      setNotice($("formNotice"), error.message, "error");
    } finally {
      sendButton.disabled = false;
    }
  });

  $("saveToken").addEventListener("click", async () => {
    const value = tokenInput.value.trim();
    if (!value) {
      setNotice($("authNotice"), "Paste your admin token first.", "error");
      return;
    }
    sessionStorage.setItem(sessionKey, value);
    await refreshServers();
  });

  $("forgetToken").addEventListener("click", () => {
    sessionStorage.removeItem(sessionKey);
    tokenInput.value = "";
    renderServers([]);
    $("serverCount").textContent = "—";
    setConnection(false, "Not connected");
    setNotice($("authNotice"), "Disconnected.");
  });

  $("refreshServers").addEventListener("click", refreshServers);
  $("clearHistory").addEventListener("click", () => {
    history.clear();
    renderHistory();
  });

  document.querySelectorAll(".example").forEach((button) => {
    button.addEventListener("click", () => {
      commandInput.value = button.dataset.command || "";
      commandInput.focus();
      if (button.dataset.command === "bring Builderman") {
        commandInput.setSelectionRange(6, commandInput.value.length);
      }
    });
  });

  const existingToken = getToken();
  if (existingToken) {
    tokenInput.value = existingToken;
    refreshServers();
  }
  refreshTimer = window.setInterval(refreshServers, 7000);
  window.addEventListener("beforeunload", () => {
    if (refreshTimer) window.clearInterval(refreshTimer);
  });
})();
