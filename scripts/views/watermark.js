import { WATERMARK_PRESETS, fitImageDimensions, localInpaintPixels } from "../utils/watermark.js";

/**
 * 隐私去水印工具（双模式：本地免费涂抹 + AI 智能去水印）
 * - 纯临时会话内存处理：不写入 D1、不存 R2、不写 localStorage/IndexedDB
 * - 关闭弹窗即彻底释放画布与 Blob URL，多用户之间完全不可见
 */
export function setupWatermark(root) {
  const appearanceEntry = root.querySelector('[data-open-dialog="settingsAppearance"]');
  if (!appearanceEntry) return null;

  const entryButton = document.createElement("button");
  entryButton.type = "button";
  entryButton.className = "settings-entry";
  entryButton.dataset.openDialog = "watermarkDialog";
  entryButton.innerHTML =
    '<span>图片去水印<small>本地涂抹或自动清理 · 仅临时处理，不保存</small></span><span aria-hidden="true">›</span>';
  appearanceEntry.before(entryButton);

  const dialog = document.createElement("dialog");
  dialog.id = "watermarkDialog";
  dialog.className = "lifestyle-dialog watermark-dialog";
  dialog.setAttribute("aria-labelledby", "watermarkDialogTitle");
  dialog.innerHTML = `
    <header class="lifestyle-dialog-head">
      <h2 id="watermarkDialogTitle">图片去水印</h2>
      <button type="button" class="lifestyle-close" data-close-dialog aria-label="关闭">×</button>
    </header>
    <div class="lifestyle-dialog-body">
      <p class="wm-privacy-note">仅在当前页面临时处理，不保存原图与结果，关闭后立即清除，其他人看不到。</p>

      <div class="wm-mode-tabs" role="tablist" aria-label="清理方式">
        <button type="button" class="wm-mode-tab is-active" data-wm-mode="local" role="tab" aria-selected="true">本地涂抹</button>
        <button type="button" class="wm-mode-tab" data-wm-mode="ai" role="tab" aria-selected="false">自动清理</button>
      </div>

      <input type="file" accept="image/*" class="sr-only" data-wm-file aria-label="选择要去除水印的图片" />

      <button type="button" class="wm-upload" data-wm-pick>
        <strong>从相册选择图片</strong>
        <span>角落或背景水印可直接涂抹；叠在文字上的水印可切到「自动清理」。</span>
      </button>

      <div class="wm-workspace" data-wm-workspace hidden>
        <div class="wm-stage" data-wm-stage>
          <div class="wm-canvas-wrap">
            <canvas data-wm-image></canvas>
            <canvas class="wm-mask-canvas" data-wm-mask></canvas>
          </div>
        </div>

        <div class="wm-compare" data-wm-compare hidden>
          <div class="wm-compare__inner">
            <img data-wm-after alt="去水印后的图片" />
            <div class="wm-compare__before" data-wm-before-clip>
              <img data-wm-before alt="原图" />
            </div>
            <span class="wm-compare__tag wm-compare__tag--left">原图</span>
            <span class="wm-compare__tag wm-compare__tag--right">去水印后</span>
          </div>
        </div>

        <div class="wm-result-bar" data-wm-result-bar hidden>
          <label class="wm-range-row">
            <span>原图</span>
            <input type="range" min="0" max="100" value="0" data-wm-slider aria-label="对比原图与去水印效果" />
            <span>结果</span>
          </label>
          <div class="wm-actions">
            <button type="button" class="button button--primary" data-wm-save>保存到相册</button>
            <button type="button" class="button button--secondary" data-wm-refine>继续涂抹微调</button>
          </div>
          <p class="form-note" style="margin:0;text-align:center;">iPhone 点「保存到相册」后选「存储图像」，或将滑块拉到最左后长按图片存储。</p>
        </div>

        <div class="wm-panel" data-wm-local-panel>
          <label class="wm-range-row">
            <span>画笔 <strong data-wm-brush-label>28</strong>px</span>
            <input type="range" min="8" max="90" value="28" data-wm-brush aria-label="涂抹画笔粗细" />
          </label>
          <div class="wm-chips">
            <button type="button" class="wm-chip" data-wm-undo>撤销涂抹</button>
            <button type="button" class="wm-chip" data-wm-clear-mask>清空涂抹</button>
            <button type="button" class="wm-chip" data-wm-pick>换一张图</button>
            <button type="button" class="wm-chip" data-wm-reset>清空退出</button>
          </div>
          <div class="wm-actions wm-actions--single">
            <button type="button" class="button button--primary" data-wm-run-local>开始清理</button>
          </div>
        </div>

        <div class="wm-panel" data-wm-ai-panel hidden>
          <div class="wm-chips" data-wm-presets>
            ${WATERMARK_PRESETS.map(
              (preset, idx) =>
                `<button type="button" class="wm-chip${idx === 0 ? " is-active" : ""}" data-wm-preset="${preset.id}">${preset.label}</button>`
            ).join("")}
          </div>
          <label class="field">
            <span class="field__label">补充说明（可选）</span>
            <input type="text" class="input" maxlength="200" placeholder="例如：去掉底部账号，保留原字幕" data-wm-hint />
          </label>
          <div class="wm-actions">
            <button type="button" class="button button--primary" data-wm-run-ai>自动清理</button>
            <button type="button" class="button button--secondary" data-wm-pick>换一张图</button>
          </div>
        </div>
      </div>

      <p class="wm-status" role="status" aria-live="polite" data-wm-status>图片仅在当前页面临时处理，关闭即清除。</p>
    </div>
  `;
  root.append(dialog);

  const q = (sel) => dialog.querySelector(sel);
  const fileInput = q("[data-wm-file]");
  const uploadBox = q(".wm-upload");
  const workspace = q("[data-wm-workspace]");
  const stage = q("[data-wm-stage]");
  const compareBox = q("[data-wm-compare]");
  const resultBar = q("[data-wm-result-bar]");
  const imageCanvas = q("[data-wm-image]");
  const maskCanvas = q("[data-wm-mask]");
  const imgCtx = imageCanvas.getContext("2d", { willReadFrequently: true });
  const maskCtx = maskCanvas.getContext("2d", { willReadFrequently: true });
  const beforeImg = q("[data-wm-before]");
  const afterImg = q("[data-wm-after]");
  const beforeClip = q("[data-wm-before-clip]");
  const slider = q("[data-wm-slider]");
  const brushInput = q("[data-wm-brush]");
  const brushLabel = q("[data-wm-brush-label]");
  const localPanel = q("[data-wm-local-panel]");
  const aiPanel = q("[data-wm-ai-panel]");
  const hintInput = q("[data-wm-hint]");
  const statusEl = q("[data-wm-status]");
  const runLocalBtn = q("[data-wm-run-local]");
  const runAiBtn = q("[data-wm-run-ai]");

  const session = {
    mode: "local",
    preset: "meme",
    hasImage: false,
    brushSize: 28,
    drawing: false,
    lastPt: null,
    history: [],
    origUrl: "",
    resultUrl: "",
    resultBlob: null,
    busy: false,
    aiStatusChecked: false
  };

  function setStatus(text, tone = "") {
    statusEl.textContent = text;
    if (tone) statusEl.dataset.tone = tone;
    else delete statusEl.dataset.tone;
  }

  function revokeUrls() {
    if (session.origUrl) {
      URL.revokeObjectURL(session.origUrl);
      session.origUrl = "";
    }
    if (session.resultUrl) {
      URL.revokeObjectURL(session.resultUrl);
      session.resultUrl = "";
    }
  }

  function wipeMemory() {
    revokeUrls();
    session.hasImage = false;
    session.resultBlob = null;
    session.history = [];
    session.drawing = false;
    session.lastPt = null;
    fileInput.value = "";
    hintInput.value = "";
    beforeImg.removeAttribute("src");
    afterImg.removeAttribute("src");
    imageCanvas.width = 1;
    imageCanvas.height = 1;
    maskCanvas.width = 1;
    maskCanvas.height = 1;
    imgCtx.clearRect(0, 0, 1, 1);
    maskCtx.clearRect(0, 0, 1, 1);
    uploadBox.hidden = false;
    workspace.hidden = true;
    stage.hidden = false;
    compareBox.hidden = true;
    resultBar.hidden = true;
    setStatus("已清除临时图片数据，不留任何记录。");
  }

  function showEditor() {
    stage.hidden = false;
    compareBox.hidden = true;
    resultBar.hidden = true;
  }

  function showResult(blob) {
    if (session.resultUrl) URL.revokeObjectURL(session.resultUrl);
    session.resultBlob = blob;
    session.resultUrl = URL.createObjectURL(blob);
    afterImg.src = session.resultUrl;
    slider.value = "0";
    beforeClip.style.width = "0%";
    stage.hidden = true;
    compareBox.hidden = false;
    resultBar.hidden = false;
  }

  function switchMode(nextMode) {
    session.mode = nextMode;
    dialog.querySelectorAll("[data-wm-mode]").forEach((btn) => {
      const active = btn.dataset.wmMode === nextMode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    localPanel.hidden = nextMode !== "local";
    aiPanel.hidden = nextMode !== "ai";
    maskCanvas.style.pointerEvents = nextMode === "local" ? "auto" : "none";
    maskCanvas.style.opacity = nextMode === "local" ? "1" : "0.2";

    if (nextMode === "ai") {
      if (!session.hasImage) setStatus("选择图片后可自动清理，处理完成后不会保留原图。");
      checkAiAvailability();
    } else if (session.hasImage) {
      setStatus("涂抹需要去掉的水印区域，然后点击「开始清理」。");
    } else {
      setStatus("图片仅在当前页面临时处理，关闭即清除。");
    }
  }

  async function checkAiAvailability() {
    if (session.aiStatusChecked) return;
    session.aiStatusChecked = true;
    try {
      const resp = await fetch("/api/watermark/remove", { credentials: "same-origin" });
      if (!resp.ok) return;
      const info = await resp.json();
      if (!info.allowed) {
        setStatus("当前账号暂未开启自动清理，可先使用「本地涂抹」。", "error");
      } else if (!info.configured) {
        setStatus("自动清理暂未开启，可先使用「本地涂抹」。");
      }
    } catch {
      // Ignore offline probe failures; request time will show actionable status.
    }
  }

  function loadImageFile(file) {
    if (!file || !file.type.startsWith("image/")) {
      setStatus("请选择有效的图片文件。", "error");
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const { width, height } = fitImageDimensions(img.naturalWidth || img.width, img.naturalHeight || img.height, 2048);
      imageCanvas.width = width;
      imageCanvas.height = height;
      maskCanvas.width = width;
      maskCanvas.height = height;
      imgCtx.drawImage(img, 0, 0, width, height);
      maskCtx.clearRect(0, 0, width, height);
      session.history = [];
      session.hasImage = true;

      if (session.origUrl) URL.revokeObjectURL(session.origUrl);
      session.origUrl = url;
      beforeImg.src = url;

      uploadBox.hidden = true;
      workspace.hidden = false;
      showEditor();
      setStatus(
        session.mode === "local"
          ? `已载入图片（${width}×${height}），涂抹水印区域后点击「开始清理」。`
          : `已载入图片（${width}×${height}），点击「自动清理」开始处理。`
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setStatus("图片读取失败，请换一张图片重试。", "error");
    };
    img.src = url;
  }

  // Mask drawing helpers
  function pointFromEvent(evt) {
    const rect = maskCanvas.getBoundingClientRect();
    const touch = evt.touches && evt.touches[0];
    const clientX = touch ? touch.clientX : evt.clientX;
    const clientY = touch ? touch.clientY : evt.clientY;
    const sx = maskCanvas.width / rect.width;
    const sy = maskCanvas.height / rect.height;
    return {
      x: (clientX - rect.left) * sx,
      y: (clientY - rect.top) * sy,
      scale: (sx + sy) * 0.5
    };
  }

  function pushMaskHistory() {
    if (session.history.length >= 12) session.history.shift();
    session.history.push(maskCtx.getImageData(0, 0, maskCanvas.width, maskCanvas.height));
  }

  function onDrawStart(evt) {
    if (session.mode !== "local" || !session.hasImage || session.busy) return;
    evt.preventDefault();
    pushMaskHistory();
    session.drawing = true;
    const pt = pointFromEvent(evt);
    session.lastPt = pt;
    maskCtx.fillStyle = "rgba(255, 69, 58, 0.72)";
    maskCtx.beginPath();
    maskCtx.arc(pt.x, pt.y, (session.brushSize * pt.scale) / 2, 0, Math.PI * 2);
    maskCtx.fill();
  }

  function onDrawMove(evt) {
    if (!session.drawing) return;
    evt.preventDefault();
    const pt = pointFromEvent(evt);
    maskCtx.strokeStyle = "rgba(255, 69, 58, 0.72)";
    maskCtx.lineWidth = session.brushSize * pt.scale;
    maskCtx.lineCap = "round";
    maskCtx.lineJoin = "round";
    maskCtx.beginPath();
    maskCtx.moveTo(session.lastPt.x, session.lastPt.y);
    maskCtx.lineTo(pt.x, pt.y);
    maskCtx.stroke();
    session.lastPt = pt;
  }

  function onDrawEnd() {
    session.drawing = false;
    session.lastPt = null;
  }

  maskCanvas.addEventListener("touchstart", onDrawStart, { passive: false });
  maskCanvas.addEventListener("touchmove", onDrawMove, { passive: false });
  maskCanvas.addEventListener("touchend", onDrawEnd);
  maskCanvas.addEventListener("mousedown", onDrawStart);
  window.addEventListener("mousemove", onDrawMove);
  window.addEventListener("mouseup", onDrawEnd);

  brushInput.addEventListener("input", () => {
    session.brushSize = Number(brushInput.value);
    brushLabel.textContent = String(session.brushSize);
  });

  slider.addEventListener("input", () => {
    beforeClip.style.width = `${slider.value}%`;
  });

  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    if (file) loadImageFile(file);
  });

  async function runLocal() {
    if (!session.hasImage || session.busy) return;
    const w = imageCanvas.width;
    const h = imageCanvas.height;
    const imgData = imgCtx.getImageData(0, 0, w, h);
    const maskData = maskCtx.getImageData(0, 0, w, h);

    session.busy = true;
    runLocalBtn.disabled = true;
    runLocalBtn.textContent = "处理中…";
    setStatus("正在处理图片…");

    await new Promise((resolve) => setTimeout(resolve, 25));
    try {
      const t0 = performance.now();
      const outPixels = localInpaintPixels(imgData.data, maskData.data, w, h);
      if (!outPixels) {
        setStatus("请先在图片上涂抹需要去掉的水印区域。", "error");
        return;
      }
      const outCanvas = document.createElement("canvas");
      outCanvas.width = w;
      outCanvas.height = h;
      outCanvas.getContext("2d").putImageData(new ImageData(outPixels, w, h), 0, 0);
      const blob = await new Promise((resolve) => outCanvas.toBlob(resolve, "image/jpeg", 0.95));
      if (!blob) throw new Error("生成结果图片失败");
      showResult(blob);
      setStatus(`清理完成（${Math.round(performance.now() - t0)}ms），拖动滑块可对比效果。`, "success");
    } catch (error) {
      setStatus(`处理失败：${error.message}`, "error");
    } finally {
      session.busy = false;
      runLocalBtn.disabled = false;
      runLocalBtn.textContent = "开始清理";
    }
  }

  async function runAi() {
    if (!session.hasImage || session.busy) return;
    session.busy = true;
    runAiBtn.disabled = true;
    runAiBtn.textContent = "处理中…";
    setStatus("正在清理水印，通常需要几秒，请稍候…");

    try {
      const blob = await new Promise((resolve) => imageCanvas.toBlob(resolve, "image/jpeg", 0.92));
      if (!blob) throw new Error("无法导出待处理图片");

      const params = new URLSearchParams({ mode: session.preset });
      const hint = hintInput.value.trim();
      if (hint) params.set("hint", hint);

      const resp = await fetch(`/api/watermark/remove?${params.toString()}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "image/jpeg" },
        body: blob
      });

      if (!resp.ok) {
        const errPayload = await resp.json().catch(() => null);
        throw new Error(errPayload?.error || `处理失败（HTTP ${resp.status}）`);
      }

      const outBlob = await resp.blob();
      showResult(outBlob);
      setStatus("清理完成，未保存任何图片记录，可直接保存到相册。", "success");
    } catch (error) {
      setStatus(error.message || "自动清理失败，请稍后重试。", "error");
    } finally {
      session.busy = false;
      runAiBtn.disabled = false;
      runAiBtn.textContent = "自动清理";
    }
  }

  async function saveResult() {
    if (!session.resultBlob || !session.resultUrl) return;
    const ext = session.resultBlob.type.includes("png") ? "png" : "jpg";
    const file = new File([session.resultBlob], `weekday-clean-${Date.now()}.${ext}`, {
      type: session.resultBlob.type || "image/jpeg"
    });

    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: "去水印图片" });
        setStatus("已打开系统分享面板，点「存储图像」即可保存到相册。", "success");
        return;
      } catch (error) {
        if (error?.name === "AbortError") return;
      }
    }

    const link = document.createElement("a");
    link.href = session.resultUrl;
    link.download = file.name;
    link.click();
    setStatus("已开始下载；在 iPhone 上也可把滑块拉到最左后长按图片存储。", "success");
  }

  function continueRefine() {
    if (!session.resultUrl) {
      showEditor();
      return;
    }
    const img = new Image();
    img.onload = () => {
      imageCanvas.width = img.naturalWidth || img.width;
      imageCanvas.height = img.naturalHeight || img.height;
      maskCanvas.width = imageCanvas.width;
      maskCanvas.height = imageCanvas.height;
      imgCtx.drawImage(img, 0, 0);
      maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
      session.history = [];
      switchMode("local");
      showEditor();
      setStatus("已将结果载回画布，可继续涂抹微调。");
    };
    img.src = session.resultUrl;
  }

  dialog.addEventListener("click", (evt) => {
    const modeBtn = evt.target.closest("[data-wm-mode]");
    if (modeBtn) {
      switchMode(modeBtn.dataset.wmMode);
      return;
    }

    const presetBtn = evt.target.closest("[data-wm-preset]");
    if (presetBtn) {
      session.preset = presetBtn.dataset.wmPreset;
      dialog.querySelectorAll("[data-wm-preset]").forEach((btn) => {
        btn.classList.toggle("is-active", btn === presetBtn);
      });
      return;
    }

    if (evt.target.closest("[data-wm-pick]")) {
      fileInput.value = "";
      fileInput.click();
      return;
    }
    if (evt.target.closest("[data-wm-undo]")) {
      const prev = session.history.pop();
      if (prev) maskCtx.putImageData(prev, 0, 0);
      return;
    }
    if (evt.target.closest("[data-wm-clear-mask]")) {
      if (session.hasImage) {
        pushMaskHistory();
        maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
      }
      return;
    }
    if (evt.target.closest("[data-wm-run-local]")) {
      runLocal();
      return;
    }
    if (evt.target.closest("[data-wm-run-ai]")) {
      runAi();
      return;
    }
    if (evt.target.closest("[data-wm-save]")) {
      saveResult();
      return;
    }
    if (evt.target.closest("[data-wm-refine]")) {
      continueRefine();
      return;
    }
    if (evt.target.closest("[data-wm-reset]")) {
      wipeMemory();
      dialog.close();
    }
  });

  // Closing the dialog ALWAYS wipes all image data from memory so nothing lingers.
  dialog.addEventListener("close", () => {
    wipeMemory();
  });

  return { wipeMemory };
}
