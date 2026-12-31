import { STUDIO_TOOLS, blobOf, canvas2d, fitImageDimensions, intent, release } from "../utils/image-studio.js";
import { editImage, extractPortrait, portraitOutput } from "../services/image-edit.js";

export function setupImageStudio(root) {
  const appearance = root.querySelector('[data-open-dialog="settingsAppearance"]');
  if (!appearance) return;
  const entry = document.createElement("button");
  entry.type = "button";
  entry.className = "settings-entry";
  entry.dataset.openDialog = "imageStudioDialog";
  entry.innerHTML =
    '<span>图片处理<small>去水印、消路人、证件照与自由修图</small></span><span aria-hidden="true">›</span>';
  appearance.before(entry);
  const dialog = document.createElement("dialog");
  dialog.id = "imageStudioDialog";
  dialog.className = "studio-dialog";
  dialog.setAttribute("aria-labelledby", "imageStudioTitle");
  dialog.innerHTML = `
  <header><h2 id="imageStudioTitle">AI 修图</h2>
    <button data-act="pick" hidden>换照片</button>
    <button data-act="save" hidden>保存</button>
    <button data-close-dialog aria-label="关闭图片处理">×</button>
  </header>
  <input type="file" accept="image/*" hidden>
  <div class="st-stage">
    <button class="st-empty" data-act="open">
      <svg viewBox="0 0 48 48" aria-hidden="true"><rect x="6" y="9" width="34" height="32" rx="6"/><path d="m7 34 10-11 8 8 6-6 9 9M37 3v12m-6-6h12"/><circle cx="18" cy="17" r="2"/></svg>
      <strong>选择一张照片</strong><span>说说你想怎么改</span>
    </button>
    <canvas hidden></canvas>
    <div class="st-progress" hidden><span role="status"></span><button data-act="stop">停止</button></div>
  </div>
  <section class="st-panel">
    <div class="st-result" hidden>
      <button data-act="restore">还原原图</button>
      <button data-act="compare">按住看原图</button>
    </div>
    <div class="st-last" hidden></div>
    <p role="alert" hidden></p>
    <div class="st-chips">${STUDIO_TOOLS.map((t) => `<button data-tool="${t.id}">${t.title}</button>`).join("")}</div>
    <form>
      <textarea rows="2" maxlength="500" aria-label="修图要求" placeholder="比如，把证件照换成白底"></textarea>
      <button type="submit" aria-label="发送修图要求"><svg viewBox="0 0 24 24"><path d="m5 12 7-7 7 7M12 5v15"/></svg></button>
    </form>
    <small>发送后由阿里云百炼处理照片和要求，可能计费</small>
  </section>`;
  root.append(dialog);
  const q = (s) => dialog.querySelector(s),
    btn = (k) => q('[data-act="' + k + '"]');
  const file = q("input"),
    text = q("textarea"),
    view = q("canvas"),
    progress = q(".st-progress");
  let original,
    current,
    portrait,
    last = "",
    job,
    load = 0;

  function message(s = "") {
    q('[role="alert"]').textContent = s;
    q('[role="alert"]').hidden = !s;
  }
  function render() {
    const edited = current && original !== current;
    btn("open").hidden = !!current;
    btn("pick").hidden = view.hidden = !current;
    q(".st-result").hidden = btn("save").hidden = q(".st-last").hidden = !edited;
    q(".st-last").textContent = last;
    text.placeholder = edited ? "继续说说还想怎么改…" : "比如，把证件照换成白底";
    q("form button").disabled = !!job || !text.value.trim();
    progress.hidden = !job;
    for (const el of dialog.querySelectorAll(".st-panel button:not([type=submit]),textarea,header [data-act]"))
      el.disabled = !!job;
  }
  function show(image) {
    if (!image) return;
    const { width, height } = fitImageDimensions(image.width, image.height, 1400);
    view.width = width;
    view.height = height;
    view.getContext("2d").drawImage(image, 0, 0, width, height);
  }
  function clearResult() {
    if (current !== original) release(current);
    release(portrait?.layer);
    portrait = null;
    current = original;
    last = "";
  }
  function stop() {
    job?.abort();
    job = null;
    render();
  }
  function wipeMemory() {
    load++;
    stop();
    clearResult();
    release(original, view);
    current = original = null;
    text.value = file.value = "";
    message();
    render();
  }
  dialog.addEventListener("close", () => {
    if (!dialog.open) wipeMemory();
  });
  dialog.addEventListener("cancel", (e) => {
    if (job) {
      e.preventDefault();
      stop();
    }
  });
  file.onchange = async () => {
    const input = file.files[0];
    file.value = "";
    if (!input || job) return;
    if (input.size > 40 * 1024 * 1024) return message("照片超过 40 MB，请先压缩。");
    const id = ++load,
      url = URL.createObjectURL(input);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      if (id !== load || !dialog.open) return;
      const w = img.naturalWidth,
        h = img.naturalHeight;
      if (w * h > 16777216 || Math.max(w, h) > 8192)
        return message("请选择 1600 万像素以内、长边不超过 8192 的照片。");
      const source = canvas2d(w, h);
      source.drawImage(img, 0, 0);
      clearResult();
      if (original) text.value = "";
      release(original);
      current = original = source.canvas;
      message();
      show(current);
      render();
    } catch {
      if (id === load) message("无法读取照片，请换用 JPG、PNG 或 WebP。");
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  q("form").onsubmit = async (e) => {
    e.preventDefault();
    const instruction = text.value.trim();
    if (job || !instruction) return;
    if (!current) return file.click();
    const { tool, color, size } = intent(instruction, !!portrait);
    if (tool === "idphoto" && !color && !portrait) return message("想换什么底色？可以说「红底一寸」或「蓝底」。");
    const controller = (job = new AbortController()),
      signal = controller.signal;
    const status = (s) => {
      if (!signal.aborted) progress.querySelector("span").textContent = s;
    };
    text.blur();
    message();
    status("准备照片…");
    render();
    let next;
    try {
      if (tool === "idphoto") {
        if (!portrait) {
          const layer = await extractPortrait(current, signal, status);
          if (signal.aborted) return release(layer);
          portrait = { layer, w: current.width, h: current.height };
        }
        portrait.color = color || portrait.color;
        portrait.size = size || portrait.size || "original";
        next = portraitOutput(portrait.layer, portrait.w, portrait.h, portrait.color, portrait.size);
      } else {
        next = await editImage(current, tool, instruction, signal, status);
        if (signal.aborted) return release(next);
        release(portrait?.layer);
        portrait = null;
      }
      if (current !== original) release(current);
      current = next;
      last = instruction;
      text.value = "";
      show(current);
    } catch (err) {
      if (!signal.aborted) message(err.message || "修图失败，已保留原图。");
    } finally {
      if (job === controller) stop();
    }
  };
  text.oninput = render;
  text.onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      q("form").requestSubmit();
    }
  };
  const compare = btn("compare");
  compare.onpointerdown = (e) => {
    compare.setPointerCapture(e.pointerId);
    show(original);
  };
  compare.onlostpointercapture = () => show(current);
  compare.onkeydown = (e) => {
    if (e.key === " " || e.key === "Enter") show(original);
  };
  compare.onkeyup = compare.onblur = () => show(current);
  dialog.onclick = async (e) => {
    const button = e.target.closest("button");
    if (!button || button.disabled) return;
    const act = button.dataset.act;
    if (act === "stop") {
      stop();
      message("已停止等待。已提交的任务可能仍会计费。");
      return;
    }
    if (job) return;
    if (act === "open" || act === "pick") return file.click();
    if (button.dataset.tool) {
      text.value = STUDIO_TOOLS.find((t) => t.id === button.dataset.tool).prompt;
      message();
      render();
      if (!current) file.click();
      else text.focus();
    }
    if (act === "restore") {
      clearResult();
      message();
      show(current);
      render();
    }
    if (act === "save") {
      const photo = current;
      try {
        const blob = await blobOf(photo);
        if (!dialog.open || current !== photo) return;
        const out = new File([blob], "weekday-" + Date.now() + ".png", { type: "image/png" });
        if (navigator.canShare?.({ files: [out] })) await navigator.share({ files: [out] });
        else {
          const link = document.createElement("a");
          link.href = URL.createObjectURL(out);
          link.download = out.name;
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        }
      } catch (err) {
        if (err.name !== "AbortError") message("保存失败，请重试。");
      }
    }
  };
  render();
  return { wipeMemory };
}
