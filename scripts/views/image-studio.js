import {
  STUDIO_TOOLS,
  BACKGROUNDS,
  canvas2d,
  fitImageDimensions,
  paintStroke,
  portraitCrop,
  drawPortrait,
  release,
  blobOf,
} from "../utils/image-studio.js";
import { createSegmenter } from "../utils/image-segment.js";
import { imageCapabilities, detectWatermarks, editImage } from "../services/image-edit.js";
import { shell, icon } from "./studio-shell.js";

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
  dialog.innerHTML = shell();
  root.append(dialog);
  const q = (s) => dialog.querySelector(s),
    btn = (k) => q('[data-act="' + k + '"]'),
    field = (k) => q('[data-field="' + k + '"]');
  const group = (k) => q('[data-group="' + k + '"]'),
    value = (k) => Number(field(k).value);
  const work = q(".st-work"),
    home = q(".st-home"),
    stage = q(".st-stage"),
    frame = q(".st-frame");
  const view = q("[data-layer=view]").getContext("2d"),
    mask = q("[data-layer=mask]").getContext("2d", { willReadFrequently: true });
  const file = field("file"),
    busy = q(".st-busy"),
    msg = q(".st-message"),
    permission = q(".st-permission");
  const recognition = q(".st-recognition"),
    progress = recognition.querySelector("span"),
    segmenter = createSegmenter();
  let source,
    result,
    tool,
    mode,
    engine,
    originalMatte,
    recognizing,
    targetColor = "",
    session,
    job,
    choice,
    requestConsent,
    timer;
  let ops = [],
    future = [],
    drag,
    compare = false,
    portrait = false,
    globalEdit = false,
    color = "",
    zoom = 1,
    dx = 0,
    dy = 0,
    pan = false;
  let caps = {},
    loadSeq = 0;

  function toast(text) {
    clearTimeout(timer);
    msg.hidden = !text;
    msg.textContent = text;
    if (text)
      timer = setTimeout(() => {
        msg.hidden = true;
      }, 4600);
  }
  function cancel() {
    job?.abort();
    job = null;
    busy.hidden = true;
    permission.hidden = true;
    requestConsent = null;
    work.inert = false;
    q(".st-head").inert = false;
    q(".st-controls").inert = false;
    dialog.classList.remove("is-busy");
  }
  async function run(label, task) {
    if (job) return;
    const controller = (job = new AbortController());
    busy.querySelector("span").textContent = label;
    busy.hidden = false;
    toast("");
    dialog.classList.add("is-busy");
    q(".st-controls").inert = true;
    try {
      await task(controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) toast(e.message || "处理失败，请重试。");
    } finally {
      if (job === controller) {
        cancel();
        render();
      }
    }
  }
  function clearOps() {
    for (const s of [...ops, ...future]) release(s.bitmap);
    ops = [];
    future = [];
    drag = null;
  }
  function resetZoom() {
    zoom = 1;
    dx = dy = 0;
    pan = false;
  }
  function leave() {
    loadSeq++;
    cancel();
    clearOps();
    resetZoom();
    compare = false;
    stopRecognition();
    segmenter.close();
    release(result, originalMatte, mask.canvas, view.canvas);
    result = originalMatte = tool = choice = null;
    field("instruction").value = "";
    file.value = "";
    toast("");
    work.hidden = true;
    home.hidden = false;
    dialog.classList.remove("editing");
    q("#imageStudioTitle").textContent = "图片处理";
    btn("back").hidden = btn("pick").hidden = btn("save").hidden = true;
    btn("forget").hidden = !source;
    q(".st-start h3").textContent = source ? "接下来想怎么修？" : "想怎么修这张图？";
    q(".st-start p").textContent = source
      ? "已保留当前底图，可切换工具。"
      : "选择工具后打开照片，关闭后清除本次编辑。";
  }
  function wipeMemory() {
    session?.abort();
    caps = {};
    release(source);
    source = null;
    leave();
  }
  entry.addEventListener("click", () => {
    session?.abort();
    const ctrl = (session = new AbortController());
    imageCapabilities(ctrl.signal)
      .then((info) => {
        if (!ctrl.signal.aborted) {
          caps = info;
          render();
        }
      })
      .catch(() => {});
  });
  dialog.addEventListener("close", () => {
    if (!dialog.open) wipeMemory();
  });
  dialog.addEventListener("cancel", (e) => {
    if (!recognition.hidden) {
      e.preventDefault();
      stopRecognition();
      render();
    } else if (!permission.hidden || job) {
      e.preventDefault();
      cancel();
    } else wipeMemory();
  });

  function enter(next) {
    leave();
    tool = next;
    mode = tool.mode;
    portrait = tool.panel === "portrait";
    globalEdit = false;
    color = "";
    engine = tool.panel === "custom" ? "light" : "local";
    for (const input of dialog.querySelectorAll("input[type=range],input[type=color]"))
      input.value = input.defaultValue;
    field("size").value = "original";
    const size = fitImageDimensions(source.width, source.height, 1536);
    mask.canvas.width = size.width;
    mask.canvas.height = size.height;
    home.hidden = true;
    work.hidden = false;
    dialog.classList.add("editing");
    q("#imageStudioTitle").textContent = tool.title;
    q(".st-caption h3").textContent = tool.title;
    btn("back").hidden = btn("pick").hidden = false;
    render();
    paint();
  }

  file.addEventListener("change", async () => {
    const input = file.files[0],
      next = choice || tool;
    file.value = "";
    choice = null;
    if (!input || !next || !session) return;
    const owner = session,
      seq = ++loadSeq;
    if (input.size > 40 * 1024 * 1024) return toast("文件超过 40 MB，请先压缩。");
    const url = URL.createObjectURL(input);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      if (seq !== loadSeq || owner.signal.aborted || !dialog.open) return;
      const w = img.naturalWidth,
        h = img.naturalHeight;
      if (w * h > 16777216 || Math.max(w, h) > 8192)
        return toast("超出本机编辑上限，请选用 1600 万像素以内、长边不超过 8192 的照片。");
      const ctx = canvas2d(w, h);
      ctx.drawImage(img, 0, 0);
      release(source);
      source = ctx.canvas;
      enter(next);
    } catch {
      if (seq === loadSeq && !owner.signal.aborted) toast("无法打开这张图片，请换用 JPG、PNG 或 WebP。");
    } finally {
      URL.revokeObjectURL(url);
    }
  });

  function crop() {
    return portraitCrop(
      source.width,
      source.height,
      field("size").value,
      value("scale") / 100,
      value("x") / 100,
      value("y") / 100,
    );
  }
  function fit() {
    if (!tool || !stage.clientHeight) return;
    const scale = Math.min(stage.clientWidth / view.canvas.width, stage.clientHeight / view.canvas.height) * zoom;
    const w = view.canvas.width * scale,
      h = view.canvas.height * scale;
    const limit = (a, max) => Math.min(Math.max(0, max), Math.max(-Math.max(0, max), a));
    dx = limit(dx, (w - stage.clientWidth) / 2);
    dy = limit(dy, (h - stage.clientHeight) / 2);
    Object.assign(frame.style, {
      width: w + "px",
      height: h + "px",
      transform: "translate(" + dx + "px," + dy + "px)",
    });
  }
  new ResizeObserver(fit).observe(stage);
  function drawMask() {
    const { width, height } = mask.canvas;
    mask.clearRect(0, 0, width, height);
    if (portrait && originalMatte) mask.drawImage(originalMatte, 0, 0, width, height);
    for (const op of ops) paintStroke(mask, op);
    if (drag?.op) paintStroke(mask, drag.op);
  }
  function paint() {
    if (!tool) return;
    drawMask();
    const cut = portrait && (!result || compare) ? crop() : null;
    const base = result || source;
    const w = cut ? cut[6] : base.width,
      h = cut ? cut[7] : base.height;
    const size = fitImageDimensions(w, h, 1536);
    if (view.canvas.width !== size.width || view.canvas.height !== size.height) {
      view.canvas.width = size.width;
      view.canvas.height = size.height;
    }
    view.clearRect(0, 0, size.width, size.height);
    if (cut) drawPortrait(view, source, mask.canvas, compare ? null : color, cut);
    else view.drawImage(compare ? source : base, 0, 0, size.width, size.height);
    mask.canvas.style.opacity = portrait || compare || globalEdit || result ? "0" : ".52";
    q(".st-tag").textContent =
      (compare ? "原图" : result ? "效果" : portrait ? "预览" : "底图") + " · " + w + " × " + h;
    fit();
  }

  function render() {
    if (!tool) return;
    const custom = tool.panel === "custom",
      retouch = tool.panel === "portrait" && !portrait;
    const editing = !result,
      canDraw = !globalEdit && (!portrait || !!color);
    const mark = (k, active) => btn(k).setAttribute("aria-pressed", String(active));
    q(".st-fields").hidden = q(".st-bottom").hidden = !editing;
    q(".st-result").hidden = editing;
    btn("save").hidden = !result && !portrait;
    btn("save").disabled = !!targetColor;
    group("id").hidden = tool.panel !== "portrait";
    btn("back").setAttribute("aria-label", result ? "返回工具并放弃当前效果" : "返回工具");
    group("portrait").hidden = !portrait;
    group("crop").hidden = field("size").value === "original";
    group("custom").hidden = group("scope").hidden = !custom;
    group("engine").hidden = tool.panel !== "repair";
    group("light").hidden = engine !== "light";
    field("instruction").hidden = engine !== "cloud";
    btn("detect").hidden = !tool.detect || !caps.detect;
    group("modes").hidden = !canDraw;
    btn("point").hidden = !tool.point;
    btn("box").hidden = portrait || retouch;
    btn("pen").innerHTML = icon("pen") + (portrait ? "保留人物" : "涂抹");
    btn("subtract").innerHTML = icon("eraser") + (portrait ? "去掉背景" : "擦除");
    group("brush").hidden = !canDraw || !["pen", "subtract"].includes(mode);
    for (const k of ["pen", "point", "box", "subtract"]) mark(k, mode === k && !pan);
    for (const [k, v] of Object.entries({
      all: globalEdit,
      local: !globalEdit,
      device: engine === "local",
      cloud: engine === "cloud",
      prompt: engine === "cloud",
      light: engine === "light",
      bg: portrait,
      retouch,
      pan,
    }))
      mark(k, v);
    for (const b of dialog.querySelectorAll("[data-bg]"))
      b.setAttribute("aria-pressed", String((BACKGROUNDS[b.dataset.bg] || "") === (targetColor || color)));
    for (const r of dialog.querySelectorAll('input[type="range"]'))
      r.nextElementSibling.value = r.value + (r === field("radius") ? " px" : "");
    btn("zoom").textContent = zoom + "×";
    btn("pan").disabled = zoom === 1;
    btn("undo").disabled = !result && (globalEdit || !ops.length);
    btn("redo").disabled = !!result || globalEdit || !future.length;
    btn("clear").hidden = globalEdit || (portrait && !color);
    btn("clear").disabled = !ops.length;
    btn("clear").textContent = portrait ? "重置轮廓" : "清空选区";
    btn("apply").textContent = portrait
      ? "应用证件照"
      : engine === "light"
        ? "预览调光"
        : engine === "cloud"
          ? "云端处理"
          : retouch
            ? "修补瑕疵"
            : "消除选区";
    q(".st-caption small").textContent = tool.intro;
    const tip = pan
      ? "拖动画面，点手掌返回编辑"
      : portrait
        ? color
          ? "底色实时预览，可涂抹修正轮廓"
          : "保留原底，可调整尺寸"
        : globalEdit
          ? "全图修改会影响整张照片"
          : mode === "point"
            ? "轻点目标，橙色区域可继续修正"
            : mode === "box"
              ? "拖出方框，框住要修改的部分"
              : mode === "subtract"
                ? "擦掉多选的部分"
                : "涂抹要修改的位置";
    const cloud = engine === "cloud";
    btn("apply").disabled = !!targetColor || !!recognizing || (cloud && !caps.configured);
    q(".st-hint").textContent = targetColor
      ? "暂时显示原图，可调整尺寸或切换底色"
      : cloud && !caps.configured
        ? "云端未配置或无权限，请使用本地功能。"
        : tip + " · " + (cloud ? "云端" : "本机");
    frame.style.cursor = pan ? "grab" : canDraw && editing ? "crosshair" : "default";
  }

  function commit(op) {
    for (const item of future) release(item.bitmap);
    future = [];
    ops.push(op);
    render();
    paint();
  }
  function stopRecognition() {
    recognizing?.abort();
    recognizing = null;
    targetColor = "";
    recognition.hidden = true;
  }
  function applyMatte(matte, brush) {
    originalMatte = matte;
    color = targetColor;
    mode = brush;
    stopRecognition();
    render();
    paint();
  }
  async function recognize(point) {
    const controller = (recognizing = new AbortController());
    const { signal } = controller;
    recognition.hidden = false;
    btn("manual").hidden = !!point;
    progress.textContent = "正在加载识别组件…";
    toast("");
    render();
    try {
      const bitmap = await segmenter.select(source, point, signal, () => {
        progress.textContent = point ? "正在识别目标…" : "正在提取人像…";
      });
      if (signal.aborted) return release(bitmap);
      if (point) {
        stopRecognition();
        commit({ bitmap });
      } else applyMatte(bitmap, "pen");
    } catch (e) {
      if (signal.aborted) return;
      recognizing = null;
      if (point) {
        stopRecognition();
        mode = "pen";
        toast(e.message + "，请手动涂抹。");
      } else {
        // Preserve the original. Tapping a swatch again retries without losing crop settings.
        progress.textContent = e.message + "，点底色重试";
      }
      render();
    }
  }
  function chooseColor(next) {
    if (!next || originalMatte) {
      stopRecognition();
      color = next;
      render();
      paint();
      return;
    }
    targetColor = next;
    if (recognizing) render();
    else recognize(null);
  }

  function coords(e) {
    const rect = frame.getBoundingClientRect();
    const limit = (x) => Math.max(0, Math.min(1, x));
    const x = limit((e.clientX - rect.left) / rect.width),
      y = limit((e.clientY - rect.top) / rect.height);
    if (!portrait) return [x, y];
    const [cx, cy, w, h] = crop();
    return [(cx + x * w) / source.width, (cy + y * h) / source.height];
  }
  frame.onpointerdown = (e) => {
    if (job || drag || !e.isPrimary || e.button !== 0) return;
    if (pan) {
      drag = { dx: e.clientX - dx, dy: e.clientY - dy };
      frame.setPointerCapture(e.pointerId);
      return;
    }
    if (result || globalEdit || compare || (portrait && !color)) return;
    const p = coords(e);
    if (mode === "point") {
      if (ops.filter((op) => op.bitmap).length >= 8) return toast("最多选取 8 个目标，请先处理当前选区。");
      if (!recognizing) recognize({ x: p[0], y: p[1] });
      return;
    }
    const radius =
      (value("radius") / frame.getBoundingClientRect().width) * (portrait ? crop()[2] / source.width : 1);
    drag = { op: { kind: mode, radius, points: [p] } };
    frame.setPointerCapture(e.pointerId);
    drawMask();
  };
  frame.onpointermove = (e) => {
    if (!drag || !e.isPrimary) return;
    if (drag.op) {
      drag.op.points.push(coords(e));
      if (portrait) paint();
      else drawMask();
    } else {
      dx = e.clientX - drag.dx;
      dy = e.clientY - drag.dy;
      fit();
    }
  };
  frame.onpointerup = (e) => {
    if (!drag || !e.isPrimary) return;
    const op = drag.op;
    drag = null;
    if (op) {
      op.points.push(coords(e));
      if (op.kind === "box" && op.points.at(-1).some((x, i) => Math.abs(x - op.points[0][i]) < 0.001)) {
        toast("请拖动框选，或切换到涂抹。");
        drawMask();
        return;
      }
      commit(op);
    }
  };
  frame.onpointercancel = () => {
    drag = null;
    paint();
  };
  frame.onlostpointercapture = () => {
    if (drag) {
      drag = null;
      paint();
    }
  };
  const compareBtn = btn("compare");
  function comparing(active) {
    compare = active;
    paint();
  }
  compareBtn.onpointerdown = (e) => {
    compareBtn.setPointerCapture(e.pointerId);
    comparing(true);
  };
  compareBtn.onlostpointercapture = () => comparing(false);
  compareBtn.onkeydown = (e) => {
    if ([" ", "Enter"].includes(e.key)) comparing(true);
  };
  compareBtn.onkeyup = compareBtn.onblur = () => comparing(false);
  compareBtn.oncontextmenu = (e) => e.preventDefault();
  function consent(detect, action) {
    if (!caps.configured) return toast("请先配置云端服务并检查账号权限。");
    const name = { dashscope: "阿里云百炼", gemini: "Google Gemini", openai: "OpenAI" }[caps.provider];
    const area = detect
      ? "照片缩略图，用于定位候选水印"
      : globalEdit
        ? "整张照片和修图要求"
        : "选区、周边画面和修图要求，选区较大时可能包含全图";
    q(".st-permission p").textContent = "将向" + name + "发送" + area + "。服务商可能计费，并按其政策处理数据。";
    permission.hidden = false;
    requestConsent = action;
    work.inert = true;
    q(".st-head").inert = true;
    q(".st-controls").inert = true;
    btn("cancel").focus();
  }
  function locate() {
    if (ops.some((op) => op.detected)) return toast("已有识别结果，请调整选区或清空后再次识别。");
    consent(true, () =>
      run("正在定位水印…", async (signal) => {
        const boxes = await detectWatermarks(source, signal);
        signal.throwIfAborted();
        if (!boxes.length) throw Error("未找到明确的水印，请手动框选。");
        const bitmap = canvas2d(mask.canvas.width, mask.canvas.height);
        for (const [a, b, c, d] of boxes)
          paintStroke(bitmap, {
            kind: "box",
            points: [
              [a / 1000, b / 1000],
              [c / 1000, d / 1000],
            ],
          });
        commit({ bitmap: bitmap.canvas, detected: true });
        toast("已选中候选区域，请检查是否包含原图配文。");
      }),
    );
  }
  function portraitOutput() {
    const rect = crop(),
      ctx = canvas2d(rect[6], rect[7]);
    drawPortrait(ctx, source, mask.canvas, color, rect);
    return ctx.canvas;
  }
  function apply() {
    if (portrait) {
      if (!color && field("size").value === "original") return toast("请选择新底色或尺寸。");
      result = portraitOutput();
      resetZoom();
      render();
      paint();
      return;
    }
    if (!globalEdit && !ops.length) return toast("请先在照片上选择修改范围。");
    const instruction = field("instruction").value.trim();
    if (engine === "light" && !value("brightness") && !value("contrast")) return toast("请调整亮度或对比度。");
    if (tool.panel === "custom" && engine === "cloud" && !instruction) return toast("请输入修图要求。");
    const process = () =>
      run(engine === "cloud" ? "云端处理中…" : "正在本机处理…", async (signal) => {
        const output = await editImage({
          source,
          selection: globalEdit ? null : mask,
          tool: tool.id,
          engine,
          provider: caps.provider,
          instruction,
          brightness: value("brightness"),
          contrast: value("contrast"),
          signal,
        });
        if (signal.aborted) {
          release(output);
          return;
        }
        result = output;
        resetZoom();
        paint();
      });
    if (engine === "cloud") consent(false, process);
    else process();
  }
  function adjust() {
    release(result);
    result = null;

    resetZoom();
    render();
    paint();
  }
  async function save() {
    const owner = session;
    let tmp;
    try {
      if (!result && portrait) tmp = portraitOutput();
      if (!result && !tmp) return;
      const blob = await blobOf(result || tmp);
      if (owner.signal.aborted) return;
      const out = new File([blob], "weekday-" + Date.now() + ".png", { type: "image/png" });
      if (navigator.canShare?.({ files: [out] })) {
        await navigator.share({ files: [out] });
        return;
      }
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = out.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (e) {
      if (e.name !== "AbortError") toast("保存失败，请重试。");
    } finally {
      release(tmp);
    }
  }

  dialog.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.disabled) return;
    const k = b.dataset.act;
    if (k === "stop" || k === "cancel") {
      cancel();
      return;
    }
    if (k === "confirm") {
      const action = requestConsent;
      cancel();
      action?.();
      return;
    }
    if (b.hasAttribute("data-close-dialog")) {
      wipeMemory();
      return;
    }
    if (job || !permission.hidden) return;
    if (b.dataset.tool) {
      choice = STUDIO_TOOLS.find((t) => t.id === b.dataset.tool);
      if (source) enter(choice);
      else file.click();
      return;
    }
    if (k === "forget") {
      release(source);
      source = null;
      leave();
      return;
    }
    if (!tool) return;
    if (k === "manual" && targetColor) {
      const full = canvas2d(1, 1);
      full.fillRect(0, 0, 1, 1);
      return applyMatte(full.canvas, "subtract");
    }
    if (k === "stop-recognition") {
      stopRecognition();
      render();
      return;
    }
    if (b.dataset.bg) return chooseColor(BACKGROUNDS[b.dataset.bg] || "");
    if (k === "back") return leave();
    if (k === "pick") {
      choice = tool;
      file.click();
      return;
    }
    if (!recognition.hidden && !["zoom", "pan", "compare", "bg"].includes(k)) stopRecognition();
    if (k === "save") return save();
    if (k === "detect") return locate();
    if (k === "apply") return apply();
    if (k === "adjust" || (k === "undo" && result)) return adjust();
    if (k === "continue") {
      release(source);
      source = result;
      result = null;
      leave();
      return;
    }
    if (k === "zoom") {
      zoom = zoom === 4 ? 1 : zoom * 2;
      dx = dy = 0;
      pan = false;
    }
    if (k === "pan") pan = !pan;
    if (k === "undo" && ops.length) future.push(ops.pop());
    if (k === "redo" && future.length) ops.push(future.pop());
    if (k === "clear") {
      future.push(...ops.reverse());
      ops = [];
    }
    if (["pen", "subtract", "box", "point"].includes(k)) {
      mode = k;
      pan = false;
    }
    if (k === "bg" || k === "retouch") {
      if (portrait === (k === "bg")) return;
      clearOps();
      portrait = k === "bg";
      mode = "pen";
      resetZoom();
    }
    if (k === "all" || k === "local") {
      globalEdit = k === "all";
      resetZoom();
    }
    if (k === "light" || k === "device") engine = k === "light" ? "light" : "local";
    if (k === "cloud" || k === "prompt") engine = "cloud";
    render();
    paint();
  });
  dialog.addEventListener("input", (e) => {
    if (!tool || job || e.target === file || e.target === field("instruction")) return;
    if (e.target === field("color")) return chooseColor(e.target.value);
    render();
    if (portrait) paint();
  });
  return { wipeMemory };
}
