import { WATERMARK_PRESETS, fitImageDimensions } from "../utils/watermark.js";

/**
 * 隐私图片去水印工具（一键自动去水印）
 * - 纯临时会话内存处理：不写入 D1、不存 R2、不写 localStorage/IndexedDB
 * - 关闭弹窗即彻底释放预览与 Blob URL，多用户之间完全不可见
 */
export function setupWatermark(root) {
  const appearanceEntry = root.querySelector('[data-open-dialog="settingsAppearance"]');
  if (!appearanceEntry) return null;

  const entryButton = document.createElement("button");
  entryButton.type = "button";
  entryButton.className = "settings-entry";
  entryButton.dataset.openDialog = "watermarkDialog";
  entryButton.innerHTML =
    '<span>图片去水印<small>一键自动清理水印 · 仅临时处理，不保存</small></span><span aria-hidden="true">›</span>';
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

      <input type="file" accept="image/*" class="sr-only" data-wm-file aria-label="选择要去除水印的图片" />

      <button type="button" class="wm-upload" data-wm-pick>
        <strong>从相册选择图片</strong>
        <span>自动去除抖音号、小红书、微博角标等水印，完整保留原图配文与画质。</span>
      </button>

      <div class="wm-workspace" data-wm-workspace hidden>
        <div class="wm-stage" data-wm-stage>
          <img class="wm-preview-img" data-wm-preview alt="待处理图片" />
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
            <button type="button" class="button button--secondary" data-wm-pick>再处理一张</button>
          </div>
          <p class="form-note" style="margin:0;text-align:center;">iPhone 点「保存到相册」后选「存储图像」，或将滑块拉到最左后长按图片存储。</p>
        </div>

        <div class="wm-panel" data-wm-controls>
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
            <button type="button" class="button button--primary" data-wm-run>开始去水印</button>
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
  const previewImg = q("[data-wm-preview]");
  const compareBox = q("[data-wm-compare]");
  const resultBar = q("[data-wm-result-bar]");
  const controlsPanel = q("[data-wm-controls]");
  const beforeImg = q("[data-wm-before]");
  const afterImg = q("[data-wm-after]");
  const beforeClip = q("[data-wm-before-clip]");
  const slider = q("[data-wm-slider]");
  const hintInput = q("[data-wm-hint]");
  const statusEl = q("[data-wm-status]");
  const runBtn = q("[data-wm-run]");

  const session = {
    preset: "meme",
    uploadBlob: null,
    origUrl: "",
    resultUrl: "",
    resultBlob: null,
    busy: false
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
    session.uploadBlob = null;
    session.resultBlob = null;
    fileInput.value = "";
    hintInput.value = "";
    previewImg.removeAttribute("src");
    beforeImg.removeAttribute("src");
    afterImg.removeAttribute("src");
    uploadBox.hidden = false;
    workspace.hidden = true;
    stage.hidden = false;
    controlsPanel.hidden = false;
    compareBox.hidden = true;
    resultBar.hidden = true;
    setStatus("图片仅在当前页面临时处理，关闭即清除。");
  }

  function showEditor() {
    stage.hidden = false;
    controlsPanel.hidden = false;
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

  function loadImageFile(file) {
    if (!file || !file.type.startsWith("image/")) {
      setStatus("请选择有效的图片文件。", "error");
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = async () => {
      const { width, height } = fitImageDimensions(img.naturalWidth || img.width, img.naturalHeight || img.height, 2048);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d").drawImage(img, 0, 0, width, height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.93));
      canvas.width = 1;
      canvas.height = 1;

      if (!blob) {
        URL.revokeObjectURL(url);
        setStatus("图片读取失败，请换一张图片重试。", "error");
        return;
      }

      if (session.origUrl) URL.revokeObjectURL(session.origUrl);
      session.origUrl = url;
      session.uploadBlob = blob;
      previewImg.src = url;
      beforeImg.src = url;

      uploadBox.hidden = true;
      workspace.hidden = false;
      showEditor();
      setStatus(`已载入图片（${width}×${height}），点击「开始去水印」即可自动清理。`);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setStatus("图片读取失败，请换一张图片重试。", "error");
    };
    img.src = url;
  }

  slider.addEventListener("input", () => {
    beforeClip.style.width = `${slider.value}%`;
  });

  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    if (file) loadImageFile(file);
  });

  async function runRemoval() {
    if (!session.uploadBlob || session.busy) return;
    session.busy = true;
    runBtn.disabled = true;
    runBtn.textContent = "处理中…";
    setStatus("正在自动清理水印并还原画面，通常需要 10 秒左右，请稍候…");

    try {
      const params = new URLSearchParams({ mode: session.preset });
      const hint = hintInput.value.trim();
      if (hint) params.set("hint", hint);

      const resp = await fetch(`/api/watermark/remove?${params.toString()}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "image/jpeg" },
        body: session.uploadBlob
      });

      if (!resp.ok) {
        const errPayload = await resp.json().catch(() => null);
        throw new Error(errPayload?.error || `处理失败（HTTP ${resp.status}）`);
      }

      const outBlob = await resp.blob();
      showResult(outBlob);
      setStatus("去水印完成，未保存任何图片记录，可直接保存到相册。", "success");
    } catch (error) {
      setStatus(error.message || "去水印失败，请稍后重试。", "error");
    } finally {
      session.busy = false;
      runBtn.disabled = false;
      runBtn.textContent = "开始去水印";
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

  dialog.addEventListener("click", (evt) => {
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
    if (evt.target.closest("[data-wm-run]")) {
      runRemoval();
      return;
    }
    if (evt.target.closest("[data-wm-save]")) {
      saveResult();
    }
  });

  // Closing the dialog ALWAYS wipes all image data from memory so nothing lingers.
  dialog.addEventListener("close", () => {
    wipeMemory();
  });

  return { wipeMemory };
}
