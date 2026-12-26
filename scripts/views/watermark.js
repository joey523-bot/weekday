import { fitImageDimensions } from "../utils/watermark.js";

/**
 * 极简图片去水印（选图自动处理 → 直接展示干净结果）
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
    '<span>图片去水印<small>选图自动去除水印 · 不保存，关闭即清除</small></span><span aria-hidden="true">›</span>';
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
      <input type="file" accept="image/*" class="sr-only" data-wm-file aria-label="选择要去除水印的图片" />

      <button type="button" class="wm-upload" data-wm-pick>
        <strong>选择图片</strong>
        <span>自动去除水印并保留原图文字 · 不保存，关闭即清除</span>
      </button>

      <div class="wm-workspace" data-wm-workspace hidden>
        <div class="wm-stage">
          <img class="wm-preview-img" data-wm-img alt="去水印图片预览" />
          <div class="wm-loading" data-wm-loading hidden>
            <span class="wm-spinner" aria-hidden="true"></span>
            <span>正在处理…</span>
          </div>
        </div>

        <div class="wm-actions" data-wm-result-actions hidden>
          <button type="button" class="button button--primary" data-wm-save>保存到相册</button>
          <button type="button" class="button button--secondary" data-wm-pick>换一张</button>
        </div>

        <div class="wm-actions" data-wm-error-actions hidden>
          <button type="button" class="button button--primary" data-wm-retry>重试</button>
          <button type="button" class="button button--secondary" data-wm-pick>换一张</button>
        </div>

        <div class="wm-meta-row" data-wm-meta hidden>
          <button type="button" class="wm-text-btn" data-wm-toggle-orig>查看原图</button>
          <span class="wm-meta-sep">·</span>
          <span>长按图片也可存储</span>
        </div>
      </div>

      <p class="wm-status" role="status" aria-live="polite" data-wm-status hidden></p>
    </div>
  `;
  root.append(dialog);

  const q = (sel) => dialog.querySelector(sel);
  const fileInput = q("[data-wm-file]");
  const uploadBox = q(".wm-upload");
  const workspace = q("[data-wm-workspace]");
  const imgEl = q("[data-wm-img]");
  const loadingOverlay = q("[data-wm-loading]");
  const resultActions = q("[data-wm-result-actions]");
  const errorActions = q("[data-wm-error-actions]");
  const metaRow = q("[data-wm-meta]");
  const toggleOrigBtn = q("[data-wm-toggle-orig]");
  const statusEl = q("[data-wm-status]");

  const session = {
    uploadBlob: null,
    origUrl: "",
    resultUrl: "",
    resultBlob: null,
    showingOrig: false,
    busy: false,
    requestSeq: 0
  };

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
    session.requestSeq += 1;
    revokeUrls();
    session.uploadBlob = null;
    session.resultBlob = null;
    session.showingOrig = false;
    session.busy = false;
    fileInput.value = "";
    imgEl.removeAttribute("src");
    uploadBox.hidden = false;
    workspace.hidden = true;
    loadingOverlay.hidden = true;
    resultActions.hidden = true;
    errorActions.hidden = true;
    metaRow.hidden = true;
    toggleOrigBtn.textContent = "查看原图";
    setStatus("");
  }

  async function processCurrentImage() {
    if (!session.uploadBlob || session.busy) return;
    const seq = ++session.requestSeq;
    session.busy = true;
    session.showingOrig = false;
    loadingOverlay.hidden = false;
    resultActions.hidden = true;
    errorActions.hidden = true;
    metaRow.hidden = true;
    setStatus("");

    try {
      const resp = await fetch("/api/watermark/remove?mode=meme", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "image/jpeg" },
        body: session.uploadBlob
      });

      if (seq !== session.requestSeq) return;

      if (!resp.ok) {
        const errPayload = await resp.json().catch(() => null);
        throw new Error(errPayload?.error || `处理失败（HTTP ${resp.status}）`);
      }

      const outBlob = await resp.blob();
      if (seq !== session.requestSeq) return;

      if (session.resultUrl) URL.revokeObjectURL(session.resultUrl);
      session.resultBlob = outBlob;
      session.resultUrl = URL.createObjectURL(outBlob);
      imgEl.src = session.resultUrl;
      toggleOrigBtn.textContent = "查看原图";
      resultActions.hidden = false;
      metaRow.hidden = false;
    } catch (error) {
      if (seq !== session.requestSeq) return;
      errorActions.hidden = false;
      setStatus(error.message || "处理失败，请重试。", "error");
    } finally {
      if (seq === session.requestSeq) {
        session.busy = false;
        loadingOverlay.hidden = true;
      }
    }
  }

  function loadImageFile(file) {
    if (!file || !file.type.startsWith("image/")) {
      setStatus("请选择图片文件。", "error");
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = async () => {
      const { width, height } = fitImageDimensions(
        img.naturalWidth || img.width,
        img.naturalHeight || img.height,
        2048
      );
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d").drawImage(img, 0, 0, width, height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.93));
      canvas.width = 1;
      canvas.height = 1;

      if (!blob) {
        URL.revokeObjectURL(url);
        setStatus("图片读取失败，请换一张重试。", "error");
        return;
      }

      if (session.origUrl) URL.revokeObjectURL(session.origUrl);
      if (session.resultUrl) {
        URL.revokeObjectURL(session.resultUrl);
        session.resultUrl = "";
      }
      session.origUrl = url;
      session.uploadBlob = blob;
      session.resultBlob = null;
      imgEl.src = url;

      uploadBox.hidden = true;
      workspace.hidden = false;
      processCurrentImage();
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setStatus("图片读取失败，请换一张重试。", "error");
    };
    img.src = url;
  }

  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    if (file) loadImageFile(file);
  });

  async function saveResult() {
    if (!session.resultBlob || !session.resultUrl) return;
    const ext = session.resultBlob.type.includes("png") ? "png" : "jpg";
    const file = new File([session.resultBlob], `clean-${Date.now()}.${ext}`, {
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

  dialog.addEventListener("click", (evt) => {
    if (evt.target.closest("[data-wm-pick]")) {
      if (session.busy) return;
      fileInput.value = "";
      fileInput.click();
      return;
    }
    if (evt.target.closest("[data-wm-retry]")) {
      processCurrentImage();
      return;
    }
    if (evt.target.closest("[data-wm-save]")) {
      saveResult();
      return;
    }
    if (evt.target.closest("[data-wm-toggle-orig]")) {
      if (!session.origUrl || !session.resultUrl) return;
      session.showingOrig = !session.showingOrig;
      imgEl.src = session.showingOrig ? session.origUrl : session.resultUrl;
      toggleOrigBtn.textContent = session.showingOrig ? "查看结果" : "查看原图";
    }
  });

  dialog.addEventListener("close", () => {
    wipeMemory();
  });

  return { wipeMemory };
}
