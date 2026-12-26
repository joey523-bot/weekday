import {
  STUDIO_TOOLS,
  IDPHOTO_BG_OPTIONS,
  CUSTOM_QUICK_IDEAS,
  fitImageDimensions,
  renderGuideImageBlob
} from "../utils/image-studio.js";

const TOOL_ICONS = {
  watermark:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 4.2L18 9l-4.2 1.8L12 15l-1.8-4.2L6 9l4.2-1.8L12 3Z"/><path d="M5 19l2-2m12 2-2-2"/></svg>',
  erase:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m7 21-4.3-4.3a2 2 0 0 1 0-2.8l9.2-9.2a2 2 0 0 1 2.8 0l5.6 5.6a2 2 0 0 1 0 2.8L13 21H7Z"/><path d="M22 21H7"/><path d="m5 11 9 9"/></svg>',
  idphoto:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="18" rx="2.5"/><circle cx="12" cy="10" r="3"/><path d="M7.5 18a4.5 4.5 0 0 1 9 0"/></svg>',
  custom:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 4V2m0 14v-2M8 9h2m10 0h2m-4.2 2.8 1.4 1.4M17.8 6.2l1.4-1.4M3 21l9-9m.2-5.8-1.4-1.4"/></svg>'
};

/**
 * 极简隐私「图片处理」模块
 * - 统一入口：去水印、消路人/杂物、证件照处理、自由修图
 * - 全程临时内存处理：不入库、不留痕、关闭弹窗即销毁
 */
export function setupImageStudio(root) {
  const appearanceEntry = root.querySelector('[data-open-dialog="settingsAppearance"]');
  if (!appearanceEntry) return null;

  const entryButton = document.createElement("button");
  entryButton.type = "button";
  entryButton.className = "settings-entry";
  entryButton.dataset.openDialog = "imageStudioDialog";
  entryButton.innerHTML =
    '<span>图片处理<small>去水印、消路人、证件照与自由修图 · 不保存，关闭即清除</small></span><span aria-hidden="true">›</span>';
  appearanceEntry.before(entryButton);

  const dialog = document.createElement("dialog");
  dialog.id = "imageStudioDialog";
  dialog.className = "lifestyle-dialog studio-dialog";
  dialog.setAttribute("aria-labelledby", "imageStudioTitle");
  dialog.innerHTML = `
    <header class="lifestyle-dialog-head">
      <div class="studio-head-left">
        <button type="button" class="studio-back-btn" data-st-back aria-label="返回功能选择" hidden>‹</button>
        <h2 id="imageStudioTitle" data-st-title>图片处理</h2>
      </div>
      <button type="button" class="lifestyle-close" data-close-dialog aria-label="关闭">×</button>
    </header>
    <div class="lifestyle-dialog-body">
      <input type="file" accept="image/*" class="sr-only" data-st-file aria-label="选择要处理的图片" />

      <!-- Step 1: 2x2 scenario grid -->
      <div class="studio-home" data-st-home>
        <div class="studio-carry-banner" data-st-carry hidden>
          <img class="studio-carry-thumb" data-st-carry-thumb alt="" />
          <span>已载入当前图片，选择下一步处理</span>
          <button type="button" class="studio-text-btn" data-st-clear-carry>清空</button>
        </div>
        <div class="studio-grid">
          ${STUDIO_TOOLS.map(
            (tool) => `
            <button type="button" class="studio-card" data-st-tool="${tool.id}">
              <span class="studio-card__icon" aria-hidden="true">${TOOL_ICONS[tool.id]}</span>
              <strong>${tool.title}</strong>
              <small>${tool.subtitle}</small>
            </button>`
          ).join("")}
        </div>
        <p class="studio-footnote">仅在当前页面临时处理，不保存图片，关闭即清除，其他人看不到。</p>
      </div>

      <!-- Step 2: Upload prompt when no image loaded -->
      <div class="studio-upload-view" data-st-upload-view hidden>
        <button type="button" class="studio-upload" data-st-pick>
          <strong>选择图片</strong>
          <span data-st-upload-hint>仅临时处理，不保存</span>
        </button>
      </div>

      <!-- Step 3: Interactive edit & direct result workspace -->
      <div class="studio-work" data-st-work hidden>
        <div class="studio-stage">
          <div class="studio-img-frame" data-st-frame>
            <img class="studio-img" data-st-img alt="图片预览" />
            <div class="studio-pins" data-st-pins></div>
          </div>
          <div class="studio-loading" data-st-loading hidden>
            <span class="studio-spinner" aria-hidden="true"></span>
            <span data-st-loading-text>正在处理…</span>
          </div>
        </div>

        <!-- Tool-specific lightweight controls (hidden once result is displayed) -->
        <div class="studio-controls" data-st-controls hidden>
          <div class="studio-pin-bar" data-st-pin-bar hidden>
            <span class="studio-hint" data-st-pin-hint>轻点照片标出要去掉的人或杂物</span>
            <button type="button" class="studio-text-btn" data-st-clear-pins hidden>清除标记</button>
          </div>

          <div class="studio-bg-picker" data-st-bg-picker hidden>
            ${IDPHOTO_BG_OPTIONS.map(
              (opt, idx) => `
              <button type="button" class="studio-bg-btn${idx === 0 ? " is-active" : ""}" data-st-bg="${opt.id}">
                ${opt.swatch ? `<span class="studio-swatch" style="background:${opt.swatch}"></span>` : ""}
                <span>${opt.label}</span>
              </button>`
            ).join("")}
          </div>

          <div class="studio-ideas" data-st-ideas hidden>
            ${CUSTOM_QUICK_IDEAS.map(
              (idea) => `<button type="button" class="studio-idea-chip" data-st-idea="${idea}">${idea}</button>`
            ).join("")}
          </div>

          <input
            type="text"
            class="input studio-input"
            maxlength="240"
            data-st-instruction
            hidden
          />

          <div class="studio-actions">
            <button type="button" class="button button--primary" data-st-run>开始处理</button>
            <button type="button" class="button button--secondary" data-st-pick>换一张</button>
          </div>
        </div>

        <!-- Clean direct-result controls -->
        <div class="studio-result-bar" data-st-result-bar hidden>
          <div class="studio-actions">
            <button type="button" class="button button--primary" data-st-save>保存到相册</button>
            <button type="button" class="button button--secondary" data-st-continue>继续修这张</button>
          </div>
          <div class="studio-meta-row">
            <button type="button" class="studio-text-btn" data-st-toggle-orig>查看原图</button>
            <span class="studio-meta-sep">·</span>
            <button type="button" class="studio-text-btn" data-st-pick>换一张</button>
            <span class="studio-meta-sep">·</span>
            <span>长按图片也可存储</span>
          </div>
        </div>

        <!-- Error retry controls -->
        <div class="studio-actions" data-st-error-actions hidden>
          <button type="button" class="button button--primary" data-st-retry>重试</button>
          <button type="button" class="button button--secondary" data-st-pick>换一张</button>
        </div>
      </div>

      <p class="studio-status" role="status" aria-live="polite" data-st-status hidden></p>
    </div>
  `;
  root.append(dialog);

  const q = (sel) => dialog.querySelector(sel);
  const titleEl = q("[data-st-title]");
  const backBtn = q("[data-st-back]");
  const fileInput = q("[data-st-file]");
  const homeView = q("[data-st-home]");
  const carryBanner = q("[data-st-carry]");
  const carryThumb = q("[data-st-carry-thumb]");
  const uploadView = q("[data-st-upload-view]");
  const uploadHint = q("[data-st-upload-hint]");
  const workView = q("[data-st-work]");
  const imgFrame = q("[data-st-frame]");
  const imgEl = q("[data-st-img]");
  const pinsLayer = q("[data-st-pins]");
  const loadingOverlay = q("[data-st-loading]");
  const loadingText = q("[data-st-loading-text]");
  const controlsBox = q("[data-st-controls]");
  const pinBar = q("[data-st-pin-bar]");
  const pinHint = q("[data-st-pin-hint]");
  const clearPinsBtn = q("[data-st-clear-pins]");
  const bgPicker = q("[data-st-bg-picker]");
  const ideasBox = q("[data-st-ideas]");
  const instructionInput = q("[data-st-instruction]");
  const runBtn = q("[data-st-run]");
  const resultBar = q("[data-st-result-bar]");
  const toggleOrigBtn = q("[data-st-toggle-orig]");
  const errorActions = q("[data-st-error-actions]");
  const statusEl = q("[data-st-status]");

  const session = {
    view: "home", // "home" | "upload" | "edit" | "result"
    toolId: "",
    workingBlob: null,
    workingUrl: "",
    workingImg: null,
    workingW: 0,
    workingH: 0,
    resultBlob: null,
    resultUrl: "",
    pins: [],
    bgColor: "keep",
    showingOrig: false,
    busy: false,
    requestSeq: 0
  };

  const getTool = (id = session.toolId) => STUDIO_TOOLS.find((t) => t.id === id) || STUDIO_TOOLS[0];

  function setStatus(text, tone = "") {
    if (!text) {
      statusEl.hidden = true;
      statusEl.textContent = "";
      delete statusEl.dataset.tone;
      return;
    }
    statusEl.hidden = false;
    statusEl.textContent = text;
    if (tone) statusEl.dataset.tone = tone;
    else delete statusEl.dataset.tone;
  }

  function revokeUrl(prop) {
    if (session[prop]) {
      URL.revokeObjectURL(session[prop]);
      session[prop] = "";
    }
  }

  function wipeMemory() {
    session.requestSeq += 1;
    revokeUrl("workingUrl");
    revokeUrl("resultUrl");
    session.view = "home";
    session.toolId = "";
    session.workingBlob = null;
    session.workingImg = null;
    session.workingW = 0;
    session.workingH = 0;
    session.resultBlob = null;
    session.pins = [];
    session.bgColor = "keep";
    session.showingOrig = false;
    session.busy = false;
    fileInput.value = "";
    instructionInput.value = "";
    imgEl.removeAttribute("src");
    carryThumb.removeAttribute("src");
    pinsLayer.innerHTML = "";
    renderUI();
    setStatus("");
  }

  function renderPins() {
    pinsLayer.innerHTML = session.pins
      .map(
        (pin, idx) =>
          `<button type="button" class="studio-pin" data-st-remove-pin="${idx}" style="left:${(pin.x * 100).toFixed(2)}%;top:${(pin.y * 100).toFixed(2)}%" aria-label="移除标记 ${idx + 1}">${idx + 1}</button>`
      )
      .join("");
    clearPinsBtn.hidden = session.pins.length === 0;
  }

  function renderUI() {
    const tool = session.toolId ? getTool() : null;
    const isHome = session.view === "home";
    const isUpload = session.view === "upload";
    const isEdit = session.view === "edit";
    const isResult = session.view === "result";

    titleEl.textContent = isHome ? "图片处理" : tool?.title || "图片处理";
    backBtn.hidden = isHome;

    homeView.hidden = !isHome;
    uploadView.hidden = !isUpload;
    workView.hidden = !(isEdit || isResult);

    if (isHome) {
      const hasCarry = Boolean(session.workingBlob && session.workingUrl);
      carryBanner.hidden = !hasCarry;
      if (hasCarry) carryThumb.src = session.workingUrl;
    }

    if (isUpload && tool) {
      const hints = {
        watermark: "选图后自动去水印并保留原配文 · 不保存",
        erase: "选图后轻点要去掉的人或杂物 · 不保存",
        idphoto: "支持换蓝/白/红底与自然去小瑕疵 · 不保存",
        custom: "选图后用一句话说明修改需求 · 不保存"
      };
      uploadHint.textContent = hints[tool.id] || "仅临时处理，不保存";
    }

    if (isEdit && tool) {
      imgEl.src = session.workingUrl;
      controlsBox.hidden = session.busy || tool.autoRun;
      resultBar.hidden = true;
      errorActions.hidden = true;
      pinsLayer.hidden = !tool.allowPins;
      imgFrame.classList.toggle("is-pinnable", Boolean(tool.allowPins && !session.busy));

      pinBar.hidden = !tool.allowPins;
      if (tool.id === "erase") {
        pinHint.textContent = session.pins.length
          ? `已标记 ${session.pins.length} 处（点红点可取消）`
          : "轻点照片标记要去掉的人或物（不标则自动消背景路人）";
        instructionInput.hidden = false;
        instructionInput.placeholder = "补充说明（可选），如：去掉右边的人";
        runBtn.textContent = "开始消除";
      } else if (tool.id === "idphoto") {
        pinHint.textContent = session.pins.length
          ? `已标记 ${session.pins.length} 处小瑕疵（点红点可取消）`
          : "可选：轻点照片标出要修的小瑕疵（不改五官）";
        instructionInput.hidden = true;
        runBtn.textContent = "开始处理";
      } else if (tool.id === "custom") {
        instructionInput.hidden = false;
        instructionInput.placeholder = "输入想怎么改，例如：去掉眼镜反光";
        runBtn.textContent = "开始修图";
      }

      bgPicker.hidden = tool.id !== "idphoto";
      ideasBox.hidden = tool.id !== "custom";
      renderPins();
    }

    if (isResult) {
      imgEl.src = session.showingOrig ? session.workingUrl : session.resultUrl;
      controlsBox.hidden = true;
      resultBar.hidden = false;
      errorActions.hidden = true;
      pinsLayer.hidden = true;
      imgFrame.classList.remove("is-pinnable");
      toggleOrigBtn.textContent = session.showingOrig ? "查看结果" : "查看原图";
    }

    loadingOverlay.hidden = !session.busy;
  }

  function enterTool(toolId) {
    session.toolId = toolId;
    session.pins = [];
    session.bgColor = "keep";
    instructionInput.value = "";
    dialog.querySelectorAll("[data-st-bg]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.stBg === "keep");
    });
    setStatus("");

    if (session.workingBlob && session.workingUrl) {
      session.view = "edit";
      renderUI();
      if (getTool(toolId).autoRun) {
        processImage();
      }
    } else {
      session.view = "upload";
      renderUI();
    }
  }

  async function loadBlobIntoSession(blob) {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    try {
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error("图片读取失败"));
        img.src = url;
      });
    } catch (error) {
      URL.revokeObjectURL(url);
      setStatus("图片读取失败，请换一张重试。", "error");
      return;
    }

    const { width, height } = fitImageDimensions(
      img.naturalWidth || img.width,
      img.naturalHeight || img.height,
      2048
    );
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d").drawImage(img, 0, 0, width, height);
    const normalizedBlob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.93));
    canvas.width = 1;
    canvas.height = 1;

    if (!normalizedBlob) {
      URL.revokeObjectURL(url);
      setStatus("图片读取失败，请换一张重试。", "error");
      return;
    }

    revokeUrl("workingUrl");
    revokeUrl("resultUrl");
    session.workingUrl = url;
    session.workingBlob = normalizedBlob;
    session.workingImg = img;
    session.workingW = width;
    session.workingH = height;
    session.resultBlob = null;
    session.pins = [];
    session.showingOrig = false;
    setStatus("");

    session.view = "edit";
    renderUI();
    if (getTool().autoRun) {
      processImage();
    }
  }

  async function processImage() {
    if (!session.workingBlob || session.busy) return;
    const tool = getTool();
    const instruction = instructionInput.value.trim();

    if (tool.id === "custom" && !instruction) {
      setStatus("请输入一句你想怎么修图，或点一下快捷灵感。", "error");
      instructionInput.focus();
      return;
    }

    const seq = ++session.requestSeq;
    session.busy = true;
    session.showingOrig = false;
    loadingText.textContent = tool.id === "watermark" ? "正在去除水印…" : "正在处理图片…";
    setStatus("");
    errorActions.hidden = true;
    renderUI();

    try {
      const form = new FormData();
      form.append("tool", tool.id);
      form.append("image", session.workingBlob, "input.jpg");
      if (instruction) form.append("instruction", instruction);
      if (tool.id === "idphoto") form.append("bgColor", session.bgColor);
      if (tool.allowPins && session.pins.length > 0 && session.workingImg) {
        form.append("pins", JSON.stringify(session.pins));
        const guideBlob = await renderGuideImageBlob(
          session.workingImg,
          session.workingW,
          session.workingH,
          session.pins
        );
        if (guideBlob) form.append("guide", guideBlob, "guide.jpg");
      }

      const resp = await fetch("/api/image/edit", {
        method: "POST",
        credentials: "same-origin",
        body: form
      });

      if (seq !== session.requestSeq) return;

      if (!resp.ok) {
        const errPayload = await resp.json().catch(() => null);
        throw new Error(errPayload?.error || `处理失败（HTTP ${resp.status}）`);
      }

      const outBlob = await resp.blob();
      if (seq !== session.requestSeq) return;

      revokeUrl("resultUrl");
      session.resultBlob = outBlob;
      session.resultUrl = URL.createObjectURL(outBlob);
      session.busy = false;
      session.view = "result";
      renderUI();
    } catch (error) {
      if (seq !== session.requestSeq) return;
      session.busy = false;
      renderUI();
      if (tool.autoRun) {
        controlsBox.hidden = true;
        errorActions.hidden = false;
      }
      setStatus(error.message || "处理失败，请重试。", "error");
    }
  }

  async function saveResult() {
    if (!session.resultBlob || !session.resultUrl) return;
    const ext = session.resultBlob.type.includes("png") ? "png" : "jpg";
    const file = new File([session.resultBlob], `weekday-${session.toolId || "edit"}-${Date.now()}.${ext}`, {
      type: session.resultBlob.type || "image/jpeg"
    });

    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (error) {
        if (error?.name === "AbortError") return;
      }
    }

    const link = document.createElement("a");
    link.href = session.resultUrl;
    link.download = file.name;
    link.click();
  }

  async function continueEditingResult() {
    if (!session.resultBlob) return;
    const nextBlob = session.resultBlob;
    const url = URL.createObjectURL(nextBlob);
    const img = new Image();
    try {
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = url;
      });
    } catch {
      URL.revokeObjectURL(url);
      return;
    }

    revokeUrl("workingUrl");
    revokeUrl("resultUrl");
    session.workingUrl = url;
    session.workingBlob = nextBlob;
    session.workingImg = img;
    session.workingW = img.naturalWidth || img.width;
    session.workingH = img.naturalHeight || img.height;
    session.resultBlob = null;
    session.pins = [];
    session.showingOrig = false;
    session.toolId = "";
    session.view = "home";
    setStatus("");
    renderUI();
  }

  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setStatus("请选择图片文件。", "error");
      return;
    }
    loadBlobIntoSession(file);
  });

  imgFrame.addEventListener("click", (evt) => {
    if (session.view !== "edit" || session.busy) return;
    const tool = getTool();
    if (!tool.allowPins) return;

    const removeBtn = evt.target.closest("[data-st-remove-pin]");
    if (removeBtn) {
      const idx = Number(removeBtn.dataset.stRemovePin);
      if (Number.isInteger(idx)) {
        session.pins.splice(idx, 1);
        renderUI();
      }
      return;
    }

    if (session.pins.length >= 8) {
      setStatus("最多标记 8 处，可先点红点取消多余标记。", "error");
      return;
    }
    const rect = imgEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.max(0, Math.min(1, (evt.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (evt.clientY - rect.top) / rect.height));
    session.pins.push({ x, y });
    setStatus("");
    renderUI();
  });

  dialog.addEventListener("click", (evt) => {
    const toolBtn = evt.target.closest("[data-st-tool]");
    if (toolBtn) {
      enterTool(toolBtn.dataset.stTool);
      return;
    }

    if (evt.target.closest("[data-st-back]")) {
      if (session.busy) return;
      session.toolId = "";
      session.view = "home";
      session.pins = [];
      setStatus("");
      renderUI();
      return;
    }

    if (evt.target.closest("[data-st-clear-carry]")) {
      wipeMemory();
      return;
    }

    if (evt.target.closest("[data-st-pick]")) {
      if (session.busy) return;
      fileInput.value = "";
      fileInput.click();
      return;
    }

    if (evt.target.closest("[data-st-clear-pins]")) {
      session.pins = [];
      setStatus("");
      renderUI();
      return;
    }

    const bgBtn = evt.target.closest("[data-st-bg]");
    if (bgBtn) {
      session.bgColor = bgBtn.dataset.stBg;
      dialog.querySelectorAll("[data-st-bg]").forEach((btn) => {
        btn.classList.toggle("is-active", btn === bgBtn);
      });
      return;
    }

    const ideaBtn = evt.target.closest("[data-st-idea]");
    if (ideaBtn) {
      const text = ideaBtn.dataset.stIdea;
      const cur = instructionInput.value.trim();
      instructionInput.value = cur ? `${cur}，${text}` : text;
      setStatus("");
      return;
    }

    if (evt.target.closest("[data-st-run]") || evt.target.closest("[data-st-retry]")) {
      processImage();
      return;
    }

    if (evt.target.closest("[data-st-save]")) {
      saveResult();
      return;
    }

    if (evt.target.closest("[data-st-continue]")) {
      continueEditingResult();
      return;
    }

    if (evt.target.closest("[data-st-toggle-orig]")) {
      if (!session.workingUrl || !session.resultUrl) return;
      session.showingOrig = !session.showingOrig;
      renderUI();
    }
  });

  dialog.addEventListener("close", () => {
    wipeMemory();
  });

  return { wipeMemory };
}
