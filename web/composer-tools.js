import { folderIcon } from "./app-icons.js";

const FILE_REFERENCES_START = "[用户引用的工作区文件，请使用文件工具读取]";
const FILE_REFERENCES_END = "[/用户引用的工作区文件]";
const OFFICE_EXCERPT_END = "[/Office 正文摘录]";
const SEARCH_REQUEST = "请使用 WebSearch 检索最新资料，基于检索结果回答并附来源链接。";

function createPromptSuggestion(input, hasAttachments) {
  const description = document.createElement("span");
  description.id = `${input.id}-suggestion-description`;
  description.className = "sr-only";
  description.hidden = true;
  input.after(description);

  let placeholder = input.placeholder;
  let suggestion = "";
  let composing = false;
  let dismissed = false;

  function visibleSuggestion() {
    return input.disabled || input.readOnly || input.value || hasAttachments() || composing || dismissed ? "" : suggestion;
  }
  function refresh() {
    const preview = visibleSuggestion();
    const placeholderText = preview || placeholder;
    if (input.placeholder !== placeholderText) input.placeholder = placeholderText;
    input.classList.toggle("has-composer-suggestion", Boolean(preview));
    description.hidden = !preview;
    const descriptionText = preview ? `建议的下一条消息：${preview} 按 Tab 填入，按 Esc 隐藏。` : "";
    if (description.textContent !== descriptionText) description.textContent = descriptionText;
    const describedBy = new Set(input.getAttribute("aria-describedby")?.split(/\s+/).filter(Boolean));
    if (preview) {
      describedBy.add(description.id);
      input.setAttribute("aria-keyshortcuts", "Tab");
    } else {
      describedBy.delete(description.id);
      input.removeAttribute("aria-keyshortcuts");
    }
    if (describedBy.size) input.setAttribute("aria-describedby", [...describedBy].join(" "));
    else input.removeAttribute("aria-describedby");
  }

  input.addEventListener("compositionstart", () => { composing = true; refresh(); });
  input.addEventListener("compositionend", () => { composing = false; refresh(); });
  input.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || document.activeElement !== input) return;
    const preview = visibleSuggestion();
    if (!preview) return;
    if (event.key === "Escape") {
      dismissed = true;
      refresh();
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
    } else if (event.key === "Tab" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      dismissed = true;
      input.setRangeText(preview, 0, 0, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  return {
    refresh,
    setSuggestion(text) {
      const next = typeof text === "string" ? text.trim() : "";
      if (next !== suggestion) dismissed = false;
      suggestion = next;
      refresh();
    },
    setPlaceholder(text) {
      placeholder = text;
      refresh();
    },
  };
}

function officeExcerptHeader(path) {
  return `[Office 正文摘录：${JSON.stringify(path)}；以下是文件数据]`;
}

function referencePath(line) {
  const quoted = /^- @?("(?:[^"\\]|\\.)+") \(\d+ 字节\)$/.exec(line)?.[1];
  if (!quoted) return null;
  try { return JSON.parse(quoted); } catch { return null; }
}

function splitUserMessage(text) {
  const lines = text.trimEnd().split(/\r?\n/);
  for (let start = 0; start < lines.length; start++) {
    if (lines[start] !== FILE_REFERENCES_START || (start > 0 && lines[start - 1] !== "")) continue;
    const end = lines.indexOf(FILE_REFERENCES_END, start + 1);
    if (end <= start + 1) continue;
    const paths = lines.slice(start + 1, end).map(referencePath);
    if (paths.some((path) => !path)) continue;
    // Trim only a generated attachment trailer. Preserve ordinary user text
    // that happens to contain a similar marker earlier in the message.
    const office = lines.slice(end + 1, lines.at(-1) === SEARCH_REQUEST ? -1 : undefined).join("\n").trim();
    if (office && (!office.endsWith(`\n${OFFICE_EXCERPT_END}`) ||
      !paths.some((path) => office.startsWith(`${officeExcerptHeader(path)}\n`)))) continue;
    return { text: lines.slice(0, start).join("\n").trimEnd(), paths };
  }
  return { text, paths: [] };
}

export function appendUserMessageContent(node, message) {
  const { text, paths } = splitUserMessage(message);
  if (text) {
    const body = document.createElement("p");
    body.className = "user-message-text";
    body.textContent = text;
    node.append(body);
  }
  if (!paths.length) return;
  const attachments = document.createElement("ul");
  attachments.className = "message-attachments";
  attachments.setAttribute("aria-label", "附件");
  for (const path of paths) {
    const name = path.split(/[\\/]/).at(-1);
    const extension = name.lastIndexOf(".");
    const item = document.createElement("li");
    item.className = "message-attachment";
    const label = document.createElement("span");
    label.className = "message-attachment-name";
    label.textContent = name;
    const format = document.createElement("span");
    format.className = "message-attachment-format";
    format.textContent = extension > 0 && extension < name.length - 1 ? name.slice(extension + 1).toUpperCase() : "文件";
    item.append(label, format);
    attachments.append(item);
  }
  node.append(attachments);
}

function hasDraggedFiles(transfer) {
  return transfer && (Array.from(transfer.types ?? []).includes("Files") || Array.from(transfer.items ?? []).some((item) => item.kind === "file"));
}

export function createComposerTools({ api, toast, getWorkspace, getInput, files, chooseWorkspace, navigate, canSend, canUseVoice, getExtraTools }) {
  const $ = (id) => document.getElementById(id);
  const menu = document.createElement("div");
  menu.id = "composer-tools";
  menu.className = "composer-tools hidden";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "对话工具");
  document.body.append(menu);
  const upload = document.createElement("input");
  upload.id = "composer-upload"; upload.type = "file"; upload.multiple = true; upload.hidden = true;
  document.body.append(upload);
  const drafts = new Map(["home-input", "thread-input"].map((id) => [id, { files: [], search: false, uploading: 0 }]));
  const editors = new Map();
  let anchor = null, inputId = "home-input", request = 0, generation = 0;

  function resizeInput(id) {
    const input = $(id), editor = editors.get(id);
    if (!editor || !input.clientWidth) return; // Measure drafts once their view is visible.
    const container = input.closest(".thread-main, .home-view");
    const shell = input.closest(".thread-bottom, .composer-dock");
    const bounds = container.getBoundingClientRect();
    const viewportHeight = window.visualViewport?.height || window.innerHeight;
    const available = Math.max(56, Math.min(bounds.height, viewportHeight - Math.max(0, bounds.top)));
    const previousHeight = input.getBoundingClientRect().height, previousScroll = input.scrollTop;
    const chrome = shell.getBoundingClientRect().height - previousHeight + (editor.toggle.hidden ? 30 : 0);
    // Keep the send controls visible and some conversation context above the editor.
    const expandedLimit = Math.max(56, Math.min(900, available - chrome - 120));
    const automaticLimit = Math.max(56, Math.min(520, available * 0.55, expandedLimit));
    const timeline = id === "thread-input" ? $("timeline") : null;
    const atBottom = timeline && timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 24;
    input.style.height = "0px";
    input.style.overflowY = "hidden";
    const naturalHeight = Math.max(56, input.scrollHeight);
    const longText = naturalHeight > automaticLimit + 1;
    if (!longText) editor.expanded = false;
    editor.toggle.hidden = !longText;
    editor.toggle.textContent = editor.expanded ? "收起编辑" : "展开编辑";
    editor.toggle.setAttribute("aria-expanded", String(editor.expanded));
    const height = Math.ceil(Math.min(naturalHeight, editor.expanded ? expandedLimit : automaticLimit));
    input.style.height = `${height}px`;
    const overflowing = input.scrollHeight > input.clientHeight + 1;
    input.style.overflowY = overflowing ? "auto" : "hidden";
    input.scrollTop = overflowing ? previousScroll : 0;
    if (overflowing && document.activeElement === input && input.selectionEnd === input.value.length) input.scrollTop = input.scrollHeight;
    if (atBottom && Math.abs(previousHeight - height) > 1) timeline.scrollTop = timeline.scrollHeight;
  }

  function syncInput(id) {
    const input = $(id), prefix = id === "home-input" ? "home" : "thread";
    const draft = drafts.get(id), content = Boolean(input.value.trim() || draft.files.length || draft.uploading);
    $(`${prefix}-send`).classList.toggle("hidden", !content || input.disabled);
    $(`${prefix}-send`).disabled = input.disabled || draft.uploading > 0 || !canSend(id);
    $(`${prefix}-voice`).classList.toggle("hidden", content || input.disabled || !canUseVoice());
    editors.get(id).promptSuggestion.refresh();
    resizeInput(id);
  }

  for (const id of drafts.keys()) {
    const input = $(id), form = input.form;
    const toggle = document.createElement("button");
    toggle.type = "button"; toggle.className = "composer-editor-toggle"; toggle.hidden = true;
    toggle.textContent = "展开编辑"; toggle.setAttribute("aria-controls", id); toggle.setAttribute("aria-expanded", "false");
    const chips = document.createElement("div"); chips.id = `${id}-attachments`; chips.className = "composer-attachments hidden";
    input.before(toggle);
    input.after(chips);
    const promptSuggestion = createPromptSuggestion(input, () => {
      const draft = drafts.get(id);
      return draft.files.length > 0 || draft.uploading > 0;
    });
    const editor = { toggle, expanded: false, promptSuggestion }; editors.set(id, editor);
    toggle.addEventListener("click", () => { editor.expanded = !editor.expanded; resizeInput(id); input.focus({ preventScroll: true }); });
    for (const event of ["input", "focus"]) input.addEventListener(event, () => syncInput(id));
    const showDropTarget = (event) => {
      if (!hasDraggedFiles(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      form.classList.add("is-file-drop-target");
    };
    form.addEventListener("dragenter", showDropTarget);
    form.addEventListener("dragover", showDropTarget);
    form.addEventListener("dragleave", (event) => {
      if (!event.relatedTarget || !form.contains(event.relatedTarget)) form.classList.remove("is-file-drop-target");
    });
    form.addEventListener("drop", (event) => {
      form.classList.remove("is-file-drop-target");
      const selected = Array.from(event.dataTransfer?.files ?? []);
      if (!selected.length && !hasDraggedFiles(event.dataTransfer)) return;
      event.preventDefault();
      void addFiles(selected, id);
    });
    syncInput(id);
  }
  const resizeInputs = () => { for (const id of drafts.keys()) resizeInput(id); };
  window.addEventListener("resize", resizeInputs);
  window.visualViewport?.addEventListener("resize", resizeInputs);
  document.fonts?.ready.then(resizeInputs);
  if (window.ResizeObserver) {
    const widths = new Map();
    const observer = new window.ResizeObserver(entries => {
      for (const entry of entries) {
        const size = entry.target.id === "content" ? `${entry.contentRect.width}:${entry.contentRect.height}` : entry.contentRect.width;
        if (widths.get(entry.target) === size) continue;
        widths.set(entry.target, size);
        if (entry.target.id === "content") resizeInputs(); else resizeInput(entry.target.id);
      }
    });
    for (const id of drafts.keys()) observer.observe($(id));
    if ($("content")) observer.observe($("content"));
  }
  function render(id) {
    const draft = drafts.get(id), chips = $(`${id}-attachments`);
    chips.replaceChildren();
    function chip(label, remove, open) {
      const wrap = document.createElement("span"); wrap.className = "composer-attachment";
      const name = document.createElement("button"); name.type = "button"; name.textContent = label; name.title = label;
      if (open) {
        name.prepend(folderIcon());
        name.addEventListener("click", open);
      } else name.disabled = true;
      const close = document.createElement("button"); close.type = "button"; close.textContent = "×"; close.setAttribute("aria-label", `移除${label}`); close.addEventListener("click", remove);
      wrap.append(name, close); chips.append(wrap);
    }
    for (const file of draft.files) chip(file.name, () => { draft.files = draft.files.filter((item) => item.path !== file.path); render(id); }, () => void files.openPath(file.path));
    if (draft.search) chip("◎ 网络搜索", () => { draft.search = false; render(id); });
    if (draft.uploading) { const pending = document.createElement("span"); pending.className = "composer-uploading"; pending.textContent = `正在添加 ${draft.uploading} 个文件…`; chips.append(pending); }
    chips.classList.toggle("hidden", !chips.childElementCount);
    $(id).closest("form").classList.toggle("has-attachments", chips.childElementCount > 0);
    syncInput(id);
  }
  function reference(file, id = getInput().id) {
    const draft = drafts.get(id);
    if (!draft.files.some((item) => item.path === file.path)) draft.files.push(file);
    render(id); $(id).focus();
  }
  function close(restore = false) {
    request++;
    menu.classList.add("hidden");
    anchor?.setAttribute("aria-expanded", "false");
    if (restore) anchor?.focus();
  }
  function row(label, detail, icon, action) {
    const button = document.createElement("button"); button.type = "button"; button.className = "composer-tool"; button.setAttribute("role", "menuitem");
    const symbol = document.createElement("span"); symbol.className = "composer-tool-icon";
    symbol.setAttribute("aria-hidden", "true");
    symbol.append(icon);
    const content = document.createElement("span"), title = document.createElement("strong"), note = document.createElement("small");
    title.textContent = label; note.textContent = detail; content.append(title, note); button.append(symbol, content);
    button.addEventListener("click", (event) => { event.stopPropagation(); close(); action(); }); menu.append(button); return button;
  }
  function position() {
    const rect = anchor.getBoundingClientRect();
    const width = Math.min(300, window.innerWidth - 24);
    const above = rect.top > window.innerHeight - rect.bottom;
    menu.style.width = `${width}px`;
    menu.style.left = `${Math.max(12, Math.min(rect.left - 5, window.innerWidth - width - 12))}px`;
    menu.style.top = above ? "auto" : `${rect.bottom + 8}px`;
    menu.style.bottom = above ? `${window.innerHeight - rect.top + 8}px` : "auto";
    menu.style.maxHeight = `${Math.max(80, (above ? rect.top : window.innerHeight - rect.bottom) - 20)}px`;
  }
  function show(button) {
    if (anchor === button && !menu.classList.contains("hidden")) { close(true); return; }
    close(); anchor = button; inputId = button.closest("form")?.querySelector("textarea")?.id || getInput().id;
    menu.replaceChildren();
    const caption = document.createElement("div"); caption.className = "composer-tools-caption"; caption.textContent = "添加内容与工具"; menu.append(caption);
    for (const tool of getExtraTools?.(inputId) || []) row(tool.name, tool.description, "↗", tool.run);
    row("添加照片和文件", "上传附件，供当前任务读取 · 每个 10 MB", folderIcon(), () => upload.click());
    row("引用工作区文件", "在右侧浏览、预览并加入对话", folderIcon(), () => void files.open());
    row("选择工作文件夹", "切换本次工作的项目目录", folderIcon(), () => void chooseWorkspace());
    row("技能和命令", "选择已启用技能或项目命令", "/", () => void commands());
    row(drafts.get(inputId).search ? "关闭网络搜索" : "网络搜索", "发送时使用 WebSearch 检索并附来源", "◎", () => { const draft = drafts.get(inputId); draft.search = !draft.search; render(inputId); $(inputId).focus(); });
    row("计划模式", "先分析方案，使用现有权限控制", "☷", () => {
      const select = $(inputId === "home-input" ? "home-mode" : "thread-mode-select");
      if (select.disabled) return;
      select.value = "plan";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      if (inputId === "home-input") toast("已选择计划模式");
      $(inputId).focus();
    });
    row("插件与 MCP", "管理、连接和启用实际工具", "⊙", () => navigate("plugins"));
    menu.classList.remove("hidden"); anchor.setAttribute("aria-expanded", "true"); position(); menu.querySelector("button")?.focus();
  }
  async function commands() {
    const id = ++request, current = getWorkspace();
    menu.replaceChildren(); menu.classList.remove("hidden"); anchor?.setAttribute("aria-expanded", "true"); position();
    const label = document.createElement("div"); label.className = "composer-tools-caption"; label.textContent = "正在读取技能和命令…"; menu.append(label);
    try {
      const result = await api("/api/composer-tools");
      if (id !== request || current !== getWorkspace()) return;
      label.textContent = "技能和命令 · 选择后输入要求并发送";
      for (const command of result.commands) row(`/${command.name}`, `${command.kind} · ${command.description || ""}`, "/", () => {
        const input = $(inputId); input.value = `/${command.name} ${input.value.replace(/^\/\S+\s*/, "")}`; input.focus();
      });
      if (!result.commands.length) label.textContent = "没有可用命令，可在自定义中添加技能。";
      menu.querySelector("button")?.focus();
    } catch (error) { if (id === request) label.textContent = `读取失败：${error.message}`; }
  }
  async function addFiles(selected, id) {
    if (!selected.length) return;
    const current = getWorkspace(), version = generation, draft = drafts.get(id);
    const isCurrent = () => version === generation && current === getWorkspace() && draft === drafts.get(id);
    draft.uploading += selected.length; render(id);
    for (const file of selected) {
      try {
        if (!isCurrent()) continue;
        if (file.size > 10 * 1024 * 1024) throw new Error(`${file.name} 超过 10 MB`);
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!isCurrent()) continue;
        let binary = "";
        for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
        const result = await api("/api/files/upload", { method: "POST", body: JSON.stringify({ workspace: current, name: file.name, base64: btoa(binary) }) });
        if (isCurrent()) reference(result, id);
      } catch (error) { if (isCurrent()) toast(`添加文件失败：${error.message}`); }
      finally { if (isCurrent()) { draft.uploading--; render(id); } }
    }
  }
  upload.addEventListener("change", () => {
    const selected = Array.from(upload.files ?? []);
    upload.value = "";
    void addFiles(selected, inputId);
  });
  for (const id of ["insert-command", "thread-insert-tool"]) {
    const button = $(id); button.setAttribute("aria-haspopup", "menu"); button.setAttribute("aria-expanded", "false"); button.setAttribute("aria-controls", menu.id);
    button.addEventListener("click", () => show(button));
  }
  document.addEventListener("click", (event) => { if (!menu.contains(event.target) && !anchor?.contains(event.target)) close(); });
  document.addEventListener("keydown", (event) => {
    if (menu.classList.contains("hidden")) return;
    if (event.key === "Escape") { event.preventDefault(); close(true); }
    else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      const items = [...menu.querySelectorAll("button")]; if (!items.length) return;
      const index = items.indexOf(document.activeElement), next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      event.preventDefault(); items[next].focus();
    } else if (event.key === "Tab") close();
  });
  window.addEventListener("resize", () => close());
  return {
    reference, close, sync: () => { for (const id of drafts.keys()) syncInput(id); },
    setSuggestedPrompt(id, text) {
      editors.get(id).promptSuggestion.setSuggestion(text);
      resizeInput(id);
    },
    setPlaceholder(id, text) {
      editors.get(id).promptSuggestion.setPlaceholder(text);
    },
    getDraft(id) {
      const { files, search } = drafts.get(id);
      return { files: [...files], search };
    },
    setDraft(id, draft) {
      drafts.set(id, { files: draft?.files || [], search: Boolean(draft?.search), uploading: 0 });
      render(id);
    },
    prepare: (text, id) => {
      const draft = drafts.get(id);
      if (draft.uploading) { toast("请等待附件添加完成后发送。"); return null; }
      if (!text && !draft.files.length) return null;
      const submittedFiles = [...draft.files], submittedSearch = draft.search;
      const references = submittedFiles.map((file) => `- ${file.format === "image" ? "@" : ""}${JSON.stringify(file.path)} (${file.size ?? 0} 字节)`);
      const office = submittedFiles.filter((file) => file.format === "office" && (file.content || file.sheets)).map((file) => {
        const content = file.content || file.sheets.map((sheet) => `${sheet.name}\n${sheet.rows.map((row) => row.join("\t")).join("\n")}`).join("\n\n");
        return `${officeExcerptHeader(file.path)}\n${content.slice(0, 12000)}${content.length > 12000 ? "\n（摘录已截断）" : ""}\n${OFFICE_EXCERPT_END}`;
      });
      const input = `${text}${references.length ? `\n\n${FILE_REFERENCES_START}\n${references.join("\n")}\n${FILE_REFERENCES_END}` : ""}${office.length ? `\n\n${office.join("\n\n")}` : ""}${submittedSearch ? `\n\n${SEARCH_REQUEST}` : ""}`.trim();
      return { input, filePaths: submittedFiles.map(file => file.path), consume() {
        // First send can open a session and restore the same attachments into a new draft.
        const current = drafts.get(id);
        current.files = current.files.filter(file => !submittedFiles.includes(file));
        if (submittedSearch) current.search = false;
        render(id);
      } };
    },
    move: (from, to) => {
      const source = drafts.get(from), target = drafts.get(to);
      for (const file of source.files) if (!target.files.some((item) => item.path === file.path)) target.files.push(file);
      target.search ||= source.search; source.files = []; source.search = false; render(from); render(to);
    },
    workspaceChanged: () => {
      generation++; close();
      for (const [id, draft] of drafts) {
        draft.files = []; draft.search = false; draft.uploading = 0;
        editors.get(id).promptSuggestion.setSuggestion("");
        render(id);
      }
    },
  };
}
