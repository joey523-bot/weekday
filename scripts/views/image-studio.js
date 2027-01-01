import {
  STUDIO_TOOLS, blobOf, canvas2d, fitImageDimensions, intent, portraitCrop, release,
} from "../utils/image-studio.js";
import { editImage, extractPortrait, portraitOutput } from "../services/image-edit.js";

const colors = { red: "#d92b2b", white: "#ffffff", blue: "#1698e8" };
const hints = {
  idphoto: "例如，换红底一寸",
  erase: "例如，去掉右边的人和他的影子",
  watermark: "",
  custom: "描述想改的内容",
};

function studioMarkup() {
  return `
    <header>
      <h2 id="imageStudioTitle">图片处理</h2>
      <button data-act="pick" hidden>换照片</button>
      <button data-act="save" hidden>保存</button>
      <button data-close-dialog aria-label="关闭图片处理" autofocus>×</button>
    </header>
    <input type="file" accept="image/*" aria-label="选择照片" hidden>
    <div class="st-stage">
      <button class="st-empty" data-act="open">
        <svg viewBox="0 0 48 48" aria-hidden="true"><rect x="6" y="9" width="34" height="32" rx="6"/><path d="m7 34 10-11 8 8 6-6 9 9M37 3v12m-6-6h12"/><circle cx="18" cy="17" r="2"/></svg>
        <strong>选择一张照片</strong><span>支持 JPG、PNG、WebP</span>
      </button>
      <div class="st-viewport" hidden>
        <div class="st-image">
          <canvas class="st-photo" role="img" aria-label="照片预览"></canvas>
          <canvas class="st-mask" aria-label="编辑选区，方向键移动，空格涂抹，按住 Shift 和方向键连续涂抹"></canvas>
          <span class="st-cursor" hidden></span>
        </div>
      </div>
      <div class="st-progress" hidden><span role="status"></span><button data-act="stop">停止等待</button></div>
    </div>
    <section class="st-panel">
      <div class="st-result" hidden>
        <button data-act="zoom-out" aria-label="缩小">−</button>
        <button data-act="zoom-fit" aria-label="适应窗口">适屏</button>
        <button data-act="zoom-in" aria-label="放大">＋</button>
        <button data-act="undo">撤销</button>
        <button data-act="restore">还原</button>
        <button data-act="compare">按住看原图</button>
      </div>
      <p role="alert" hidden></p>
      <div class="st-chips" role="group" aria-label="修图方式">
        ${STUDIO_TOOLS.map(({ id, title }) => `<button data-tool="${id}" aria-pressed="false">${title}</button>`).join("")}
      </div>
      <div class="st-colors" hidden>
        <button data-color="red"><i></i>红</button>
        <button data-color="white"><i></i>白</button>
        <button data-color="blue"><i></i>蓝</button>
        <label class="st-custom"><input type="color" aria-label="自定义底色" value="#ffffff"></label>
        <select name="size" aria-label="证件照尺寸">
          <option value="original">原尺寸</option>
          <option value="one">一寸 · 295×413</option>
          <option value="two">二寸 · 413×579</option>
        </select>
      </div>
      <div class="st-paint" hidden>
        <button data-act="paint">涂抹</button>
        <button data-act="eraser">擦除</button>
        <button data-act="undo-mask">撤销笔画</button>
        <button data-act="clear-mask">清空</button>
        <label>笔刷<input type="range" min="4" max="96" value="28" aria-label="笔刷大小"></label>
      </div>
      <form hidden>
        <textarea rows="1" maxlength="500" aria-label="修图要求"></textarea>
        <span class="st-selection-label" hidden></span>
        <button type="submit" aria-label="发送修图要求">处理</button>
      </form>
      <small class="st-note">部分照片会提交给阿里云百炼处理，可能计费</small>
    </section>`;
}

// Keep brush paths in photo coordinates so zooming, scrolling and resizing never shift a selection.
function drawStroke(ctx, stroke, points, bounds, color, operation) {
  const [x, y, w, h] = bounds;
  const [first, ...rest] = points;
  ctx.save();
  ctx.globalCompositeOperation = operation;
  ctx.lineWidth = stroke.width * w;
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.strokeStyle = ctx.fillStyle = color;
  ctx.beginPath();
  if (!rest.length) {
    ctx.arc(x + first.x * w, y + first.y * h, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.moveTo(x + first.x * w, y + first.y * h);
    for (const point of rest) ctx.lineTo(x + point.x * w, y + point.y * h);
    ctx.stroke();
  }
  ctx.restore();
}

function createWorkspace(dialog, onChange) {
  const viewport = dialog.querySelector(".st-viewport");
  const surface = dialog.querySelector(".st-image");
  const photo = dialog.querySelector(".st-photo");
  const mask = dialog.querySelector(".st-mask");
  const cursor = dialog.querySelector(".st-cursor");
  const brush = dialog.querySelector('input[type="range"]');
  const strokes = [];
  let active, mode, portrait, zoom = 1, pointer;
  let position = { x: 0.5, y: 0.5 };

  function layout() {
    if (viewport.hidden || !viewport.clientWidth) return;
    const oldWidth = surface.clientWidth;
    const oldHeight = surface.clientHeight;
    const center = (offset, windowSize, size) => size > windowSize ? (offset + windowSize / 2) / size : 0.5;
    const x = center(viewport.scrollLeft, viewport.clientWidth, oldWidth);
    const y = center(viewport.scrollTop, viewport.clientHeight, oldHeight);
    const scale = Math.min(viewport.clientWidth / photo.width, viewport.clientHeight / photo.height) * zoom;
    surface.style.width = photo.width * scale + "px";
    surface.style.height = photo.height * scale + "px";
    viewport.scrollLeft = x * surface.clientWidth - viewport.clientWidth / 2;
    viewport.scrollTop = y * surface.clientHeight - viewport.clientHeight / 2;
  }
  const observer = new ResizeObserver(layout);
  observer.observe(viewport);

  function show(image) {
    const { width, height } = fitImageDimensions(image.width, image.height, 2560);
    if (photo.width !== width || photo.height !== height) {
      photo.width = mask.width = width;
      photo.height = mask.height = height;
      redraw();
    }
    const ctx = photo.getContext("2d");
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(image, 0, 0, width, height);
    layout();
  }

  function preview(stroke, points) {
    const color = stroke.erase ? "#ff9d58" : "#66e7d6";
    drawStroke(mask.getContext("2d"), stroke, points, [0, 0, mask.width, mask.height],
      color, stroke.erase && !portrait ? "destination-out" : "source-over");
  }

  function redraw() {
    mask.getContext("2d").clearRect(0, 0, mask.width, mask.height);
    for (const stroke of strokes) preview(stroke, stroke.points);
  }

  function clear() {
    strokes.length = 0;
    active = pointer = null;
    cursor.hidden = true;
    redraw();
  }

  function setMode(next, edgeEdit) {
    mode = next;
    portrait = edgeEdit;
    mask.classList.toggle("st-drawing", !!mode);
    mask.tabIndex = mode ? 0 : -1;
    cursor.hidden = true;
    active = pointer = null;
  }

  function point(event) {
    const box = mask.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)),
      y: Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)),
    };
  }

  function displayCursor(pos) {
    position = pos;
    cursor.hidden = !mode;
    cursor.style.left = pos.x * 100 + "%";
    cursor.style.top = pos.y * 100 + "%";
    cursor.style.width = cursor.style.height = brush.value + "px";
  }

  function begin(pos) {
    active = { erase: mode === "eraser", width: Number(brush.value) / surface.clientWidth, points: [pos] };
    strokes.push(active);
    preview(active, [pos]);
    onChange();
  }

  function extend(pos) {
    const last = active.points.at(-1);
    if (last.x === pos.x && last.y === pos.y) return;
    active.points.push(pos);
    preview(active, [last, pos]);
  }

  mask.onpointerdown = (event) => {
    if (!mode || pointer != null || event.button !== 0 || dialog.getAttribute("aria-busy") === "true") return;
    event.preventDefault();
    pointer = event.pointerId;
    mask.setPointerCapture(pointer);
    const pos = point(event);
    displayCursor(pos);
    begin(pos);
  };
  mask.onpointermove = (event) => {
    if (!mode || (pointer != null && pointer !== event.pointerId)) return;
    const pos = point(event);
    displayCursor(pos);
    if (active) extend(pos);
  };
  mask.onpointerup = (event) => {
    if (pointer === event.pointerId && active) extend(point(event));
  };
  mask.onlostpointercapture = (event) => {
    if (pointer !== event.pointerId) return;
    pointer = active = null;
    cursor.hidden = event.pointerType !== "mouse";
  };
  mask.onpointerleave = () => {
    if (!active) cursor.hidden = true;
  };
  mask.onfocus = () => displayCursor(position);
  mask.onblur = () => { cursor.hidden = true; };
  mask.onkeydown = (event) => {
    if (!mode || active || dialog.getAttribute("aria-busy") === "true") return;
    const dx = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
    const dy = Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
    if (!dx && !dy && event.key !== " ") return;
    event.preventDefault();
    const pos = {
      x: Math.min(1, Math.max(0, position.x + dx * 4 / surface.clientWidth)),
      y: Math.min(1, Math.max(0, position.y + dy * 4 / surface.clientHeight)),
    };
    if (event.shiftKey || event.key === " ") {
      begin(position);
      extend(pos);
      active = null;
    }
    displayCursor(pos);
    cursor.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  return {
    show, clear, setMode,
    disconnect() { observer.disconnect(); },
    get zoom() { return zoom; },
    setZoom(value) {
      zoom = Math.max(1, Math.min(8, value));
      layout();
    },
    get hasPaint() { return strokes.length > 0; },
    undo() { strokes.pop(); redraw(); },
    selection(source) {
      if (!strokes.length) return null;
      const ctx = canvas2d(source.width, source.height);
      for (const stroke of strokes) {
        drawStroke(ctx, stroke, stroke.points, [0, 0, source.width, source.height],
          "#fff", stroke.erase ? "destination-out" : "source-over");
      }
      return ctx.canvas;
    },
    refine({ source, layer, size }) {
      const ctx = layer.getContext("2d");
      const bounds = portraitCrop(source.width, source.height, size);
      const original = ctx.createPattern(source, "no-repeat");
      for (const stroke of strokes) {
        drawStroke(ctx, stroke, stroke.points, bounds, original, stroke.erase ? "destination-out" : "source-over");
      }
    },
    release() {
      clear();
      release(photo, mask);
      zoom = 1;
      position = { x: 0.5, y: 0.5 };
    },
  };
}

export function setupImageStudio(root) {
  let entry = root.querySelector('[data-open-dialog="imageStudioDialog"]');
  if (!entry) {
    const appearance = root.querySelector('[data-open-dialog="settingsAppearance"]');
    if (!appearance) return;
    entry = document.createElement("button");
    entry.type = "button";
    entry.className = "settings-entry";
    entry.dataset.openDialog = "imageStudioDialog";
    entry.setAttribute("aria-haspopup", "dialog");
    entry.innerHTML = '<span>图片处理<small>证件照、消路人、去水印与自由修图</small></span><span aria-hidden="true">›</span>';
    appearance.before(entry);
  }
  const dialog = document.createElement("dialog");
  dialog.id = "imageStudioDialog";
  dialog.className = "studio-dialog";
  dialog.setAttribute("aria-labelledby", "imageStudioTitle");
  dialog.innerHTML = studioMarkup();
  root.append(dialog);

  const q = (selector) => dialog.querySelector(selector);
  const btn = (act) => q(`[data-act="${act}"]`);
  const file = q('input[type="file"]');
  const text = q("textarea");
  const size = q('[name="size"]');
  const color = q('input[type="color"]');
  const progress = q(".st-progress");
  const workspace = createWorkspace(dialog, render);
  let original, current, previous, portrait, job, mode, comparing, loading, selectedTool;
  let tool = "idphoto";
  let load = 0;
  let modelProgress = null;
  let modelLoading = "";

  function downloadNote() {
    return modelProgress !== null && modelProgress < 100 ? `正在下载人像模型 ${modelProgress}%` : "";
  }

  function portraitNote() {
    const state = downloadNote() || (modelProgress === 100 ? "本机 MODNet 已就绪" : "优先使用本机 MODNet");
    return state + "。本机无法处理时可能上传百炼并计费。";
  }

  function message(value = "") {
    q('[role="alert"]').textContent = value;
    q('[role="alert"]').hidden = !value;
  }

  function render() {
    const edited = current && original !== current;
    const edgeEdit = tool === "idphoto" && !!portrait;
    const selected = workspace.hasPaint;
    const busy = !!job || loading;
    dialog.setAttribute("aria-busy", String(!!busy));
    btn("open").hidden = !!current;
    btn("pick").hidden = q(".st-viewport").hidden = q(".st-result").hidden = q("form").hidden = !current;
    btn("save").hidden = !edited;
    progress.hidden = !job;
    btn("open").disabled = !!busy;
    q(".st-colors").hidden = !current || tool !== "idphoto";
    q(".st-paint").hidden = !current || tool === "custom" || (tool === "idphoto" && !edgeEdit);
    q(".st-paint label").hidden = !mode;
    q(".st-mask").hidden = !!comparing;
    text.placeholder = hints[tool];
    const automatic = tool === "watermark" && !mode && !selected;
    text.hidden = !!mode || selected || automatic;
    const label = q(".st-selection-label");
    label.hidden = !text.hidden || automatic;
    label.textContent = edgeEdit ? "保留绿色区域，移除橙色区域" : "只修复涂抹区域";
    for (const el of dialog.querySelectorAll(".st-panel button, .st-panel input, select, textarea, header [data-act]"))
      el.disabled = busy;
    for (const button of dialog.querySelectorAll("[data-tool]"))
      button.setAttribute("aria-pressed", String(button.dataset.tool === tool));
    for (const button of dialog.querySelectorAll("[data-color]"))
      button.setAttribute("aria-pressed", String(colors[button.dataset.color] === color.value));
    for (const key of ["paint", "eraser"])
      btn(key).setAttribute("aria-pressed", String(mode === key));
    btn("paint").textContent = edgeEdit ? "保留人像" : "涂抹";
    btn("eraser").textContent = edgeEdit ? "移除背景" : "擦除";
    btn("eraser").disabled = busy || (!edgeEdit && !selected);
    btn("undo-mask").disabled = btn("clear-mask").disabled = busy || !selected;
    btn("zoom-out").disabled = busy || workspace.zoom === 1;
    btn("zoom-in").disabled = busy || workspace.zoom === 8;
    btn("zoom-fit").textContent = workspace.zoom === 1 ? "适屏" : workspace.zoom + "×";
    btn("compare").disabled = btn("restore").disabled = busy || !edited;
    btn("undo").disabled = busy || !previous;
    const submit = q('button[type="submit"]');
    submit.disabled = busy || (!!mode && !selected) || (tool === "custom" && !text.value.trim());
    submit.textContent = automatic ? "一键去水印" : selected ? "应用选区" : edgeEdit ? "换底" : "处理";
    submit.setAttribute("aria-label", automatic ? "一键去水印" : "发送修图要求");
    submit.classList.toggle("st-auto", automatic);
    const notice = "云端处理由阿里云百炼提供，可能计费。";
    const tips = {
      erase: "可指定左侧或右侧。多人靠得近时，请涂抹目标及影子。",
      watermark: "自动识别水印和字幕。需要时会上传局部图片识别字幕。",
      custom: "全图处理可能改变其他细节。",
    };
    q(".st-note").textContent = edgeEdit
      ? `${portrait.method}。放大后可涂抹保留或移除的部分。`
      : tool === "idphoto" ? portraitNote() : notice + (current && !selected ? tips[tool] || "" : "");
  }

  function paint(next) {
    mode = next;
    workspace.setMode(next, tool === "idphoto" && !!portrait);
    render();
  }

  function resetSelection() {
    workspace.clear();
    paint(null);
    text.value = "";
    selectedTool = false;
    message();
  }

  function replace(next, nextPortrait = null, remember = true) {
    const old = [previous?.image, previous?.portrait?.layer, previous?.portrait?.source,
      current, portrait?.layer, portrait?.source];
    previous = remember ? { image: current, portrait, tool: portrait ? "idphoto" : tool } : null;
    current = next;
    portrait = nextPortrait;
    if (portrait) {
      color.value = portrait.color;
      size.value = portrait.size;
    }
    const keep = new Set([original, current, portrait?.layer, portrait?.source,
      previous?.image, previous?.portrait?.layer, previous?.portrait?.source]);
    for (const image of new Set(old)) if (!keep.has(image)) release(image);
    resetSelection();
    render();
    workspace.show(current);
  }

  function stop() {
    job?.abort();
    job = null;
    render();
  }

  function wipeMemory() {
    load++;
    loading = false;
    stop();
    for (const image of new Set([original, current, portrait?.layer, portrait?.source,
      previous?.image, previous?.portrait?.layer, previous?.portrait?.source])) release(image);
    original = current = previous = portrait = comparing = null;
    workspace.release();
    tool = "idphoto";
    color.value = colors.white;
    size.value = "original";
    file.value = "";
    resetSelection();
    render();
  }

  const lifecycle = new AbortController();
  const events = { signal: lifecycle.signal };
  navigator.serviceWorker?.addEventListener("message", ({ data }) => {
    if (!dialog.open || data?.type !== "portrait-progress") return;
    modelProgress = data.percent;
    if (tool !== "idphoto" || portrait) return;
    q(".st-note").textContent = portraitNote();
    if (job && modelLoading) progress.querySelector("span").textContent = downloadNote() || modelLoading;
  }, events);
  dialog.addEventListener("close", () => {
    if (!dialog.open) wipeMemory();
  }, events);
  window.addEventListener("pagehide", wipeMemory, events);
  dialog.addEventListener("cancel", (event) => {
    if (job) {
      event.preventDefault();
      btn("stop").click();
    }
  }, events);
  q("[data-close-dialog]").addEventListener("click", () => dialog.close(), events);
  entry.addEventListener("click", async () => {
    if (dialog.open) return;
    dialog.showModal();
    navigator.serviceWorker?.controller?.postMessage({ type: "prepare-portrait", foreground: true });
    const id = load;
    try {
      const response = await fetch("/api/image/edit", { cache: "no-store", signal: lifecycle.signal });
      if (load !== id || !dialog.open || job) return;
      if (!response.ok) message("修图服务暂时不可用。");
      else {
        const info = await response.json();
        if (info.configured === false && load === id && dialog.open && !job)
          message("图片处理服务尚未配置。");
      }
    } catch {
      if (load === id && dialog.open && !job) message("暂时无法连接修图服务，请检查网络。");
    }
  }, events);

  file.onchange = async () => {
    const input = file.files[0];
    file.value = "";
    if (!input || job || loading) return;
    if (input.size > 40 * 1024 * 1024) return message("照片超过 40 MB，请先压缩。");
    const id = ++load;
    const url = URL.createObjectURL(input);
    loading = true;
    render();
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      if (id !== load || !dialog.open) return;
      const w = image.naturalWidth, h = image.naturalHeight;
      if (w * h > 16777216 || Math.max(w, h) > 8192)
        return message("请选择 1677 万像素以内、长边不超过 8192 的照片。");
      const source = canvas2d(w, h);
      source.drawImage(image, 0, 0);
      const selected = tool;
      const explicit = selectedTool;
      wipeMemory();
      original = current = source.canvas;
      tool = selected;
      selectedTool = explicit;
      render();
      workspace.show(current);
    } catch {
      if (id === load) message("无法读取照片，请换用 JPG、PNG 或 WebP。");
    } finally {
      URL.revokeObjectURL(url);
      if (id === load) {
        loading = false;
        render();
      }
    }
  };

  function updatePortrait(photo = portrait) {
    const { layer, source } = photo;
    const nextPortrait = { layer, source, method: photo.method, color: color.value, size: size.value };
    let refined;
    try {
      if (workspace.hasPaint) {
        refined = canvas2d(layer.width, layer.height);
        refined.drawImage(layer, 0, 0);
        workspace.refine({ ...photo, layer: refined.canvas });
        nextPortrait.layer = refined.canvas;
      }
      const output = portraitOutput(nextPortrait.layer, source.width, source.height, color.value, size.value);
      replace(output, nextPortrait);
    } catch (error) {
      release(refined?.canvas);
      throw error;
    }
  }

  q("form").onsubmit = async (event) => {
    event.preventDefault();
    if (job || loading || !current) return;
    const instruction = text.value.trim();
    const parsed = intent(instruction, !!portrait);
    if (instruction && !workspace.hasPaint && !selectedTool) tool = parsed.tool;
    if (tool === "idphoto") {
      if (parsed.color) color.value = parsed.color;
      if (parsed.size) size.value = parsed.size;
    }
    if (tool === "custom" && !instruction) return;
    const controller = job = new AbortController();
    const { signal } = controller;
    const status = (value, preparingModel = false) => {
      if (signal.aborted) return;
      modelLoading = preparingModel ? value : "";
      progress.querySelector("span").textContent = (preparingModel && downloadNote()) || value;
    };
    text.blur();
    message();
    status("准备照片…");
    render();
    let mask, layer;
    try {
      if (tool === "idphoto") {
        if (portrait) updatePortrait();
        else {
          const extracted = await extractPortrait(current, signal, status);
          layer = extracted.layer;
          signal.throwIfAborted();
          updatePortrait({ source: current, layer, method: extracted.method });
          layer = null;
        }
      } else {
        mask = workspace.selection(current);
        const next = await editImage(current, tool, mask ? "" : instruction, signal, status, mask);
        if (signal.aborted) return release(next);
        replace(next);
      }
    } catch (error) {
      if (!signal.aborted) message(error.message || "处理失败，请重试。");
    } finally {
      release(layer, mask);
      if (job === controller) stop();
    }
  };

  text.oninput = render;
  text.onkeydown = (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      q("form").requestSubmit();
    }
  };

  const compare = btn("compare");
  function showOriginal() {
    if (!current || job) return;
    comparing = true;
    q(".st-mask").hidden = true;
    workspace.show(original);
  }
  function showCurrent() {
    if (!current || !comparing) return;
    comparing = false;
    q(".st-mask").hidden = false;
    workspace.show(current);
  }
  compare.onpointerdown = (event) => {
    compare.setPointerCapture(event.pointerId);
    showOriginal();
  };
  compare.onlostpointercapture = compare.onblur = showCurrent;
  compare.onkeydown = (event) => {
    if (event.key === " " || event.key === "Enter") showOriginal();
  };
  compare.onkeyup = showCurrent;

  function colorChanged() {
    if (portrait && !workspace.hasPaint) updatePortrait();
    render();
  }
  color.onchange = size.onchange = colorChanged;

  async function save() {
    const photo = current;
    try {
      const blob = await blobOf(photo);
      if (!dialog.open || current !== photo) return;
      const output = new File([blob], "weekday-" + Date.now() + ".png", { type: "image/png" });
      if (navigator.canShare?.({ files: [output] })) {
        try {
          await navigator.share({ files: [output] });
          return;
        } catch (error) {
          if (error.name === "AbortError" || !dialog.open || current !== photo) return;
        }
      }
      const link = document.createElement("a");
      const url = URL.createObjectURL(output);
      link.href = url;
      link.download = output.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (error) {
      if (error.name !== "AbortError" && dialog.open) message("保存失败，请重试。");
    }
  }

  dialog.onclick = (event) => {
    const button = event.target.closest("button");
    if (!button || button.disabled) return;
    const { act, tool: target, color: choice } = button.dataset;
    if (act === "stop") {
      stop();
      message("已停止等待，提交的任务可能仍会计费。");
      return;
    }
    if (job || loading) return;
    if (target) {
      tool = target;
      resetSelection();
      selectedTool = true;
      if (!current) file.click();
      return;
    }
    if (choice) {
      color.value = colors[choice];
      colorChanged();
      return;
    }
    if (act === "open" || act === "pick") return file.click();
    if (act === "save") return save();
    if (act === "undo" || act === "restore") {
      if (act === "undo") {
        tool = previous.tool;
        replace(previous.image, previous.portrait, false);
      } else {
        replace(original, null, false);
      }
      workspace.setZoom(1);
    }
    if (act === "zoom-in") workspace.setZoom(workspace.zoom * 2);
    if (act === "zoom-out") workspace.setZoom(workspace.zoom / 2);
    if (act === "zoom-fit") workspace.setZoom(1);
    if (act === "paint" || act === "eraser") paint(mode === act ? null : act);
    if (act === "clear-mask" || act === "undo-mask") {
      if (act === "clear-mask") workspace.clear();
      else workspace.undo();
      if (!workspace.hasPaint && mode === "eraser" && tool !== "idphoto") paint("paint");
    }
    render();
  };
  render();
  return {
    destroy() {
      lifecycle.abort();
      dialog.close();
      wipeMemory();
      workspace.disconnect();
      dialog.remove();
    },
  };
}
