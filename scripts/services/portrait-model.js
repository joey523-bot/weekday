import { canvas2d, release } from "../utils/image-studio.js";

// MODNet expects RGB normalized to [-1,1] and both dimensions divisible by 32.
export function portraitInputSize(width, height) {
  const scale = Math.min(512 / Math.min(width, height), 768 / Math.max(width, height));
  const align = n => Math.max(32, Math.round(n * scale / 32) * 32);
  return [align(width), align(height)];
}

async function predict(image, signal, status) {
  signal.throwIfAborted();
  const worker = new Worker(new URL("./portrait-worker.js", import.meta.url), { type: "module" });
  let timer, stop, onProgress;
  try {
    return await new Promise((resolve, reject) => {
      stop = () => reject(signal.reason);
      signal.addEventListener("abort", stop, { once: true });
      const resetTimer = () => {
        clearTimeout(timer);
        timer = setTimeout(() => reject(Error("人像模型加载超时")), 90000);
      };
      onProgress = ({ data }) => {
        if (data?.type === "portrait-progress") resetTimer();
      };
      navigator.serviceWorker?.addEventListener("message", onProgress);
      resetTimer();
      worker.onerror = event => {
        event.preventDefault();
        reject(Error(event.message || "人像模型加载失败"));
      };
      worker.onmessage = ({ data }) => {
        if (data.ready) return status("MODNet 正在本机提取人像…");
        if (data.alpha) resolve(data.alpha);
        else reject(Error(data.error || "人像识别失败"));
      };
      worker.postMessage({ rgba: image.data, width: image.width, height: image.height }, [image.data.buffer]);
    });
  } finally {
    clearTimeout(timer);
    navigator.serviceWorker?.removeEventListener("message", onProgress);
    signal.removeEventListener("abort", stop);
    worker.terminate();
  }
}

export async function portraitMatte(source, signal, status) {
  const [w, h] = portraitInputSize(source.width, source.height);
  const input = canvas2d(w, h);
  try {
    input.fillStyle = "white";
    input.fillRect(0, 0, w, h);
    input.imageSmoothingQuality = "high";
    input.drawImage(source, 0, 0, w, h);
    status("正在加载 MODNet 人像模型…", true);
    const alpha = await predict(input.getImageData(0, 0, w, h), signal, status);
    signal.throwIfAborted();
    const mask = input.createImageData(w, h);
    let clear = 0, solid = 0;
    for (let p = 0; p < alpha.length; p++) {
      if (alpha[p] < 8) clear++;
      if (alpha[p] > 247) solid++;
      // Snap small prediction errors in opaque interiors and empty areas.
      mask.data[p * 4 + 3] = alpha[p] < 8 ? 0 : alpha[p] > 247 ? 255 : alpha[p];
    }
    if (clear < w * h * 0.01 || solid < w * h * 0.04) throw Error("未检测到有效人像");
    input.putImageData(mask, 0, 0);
    return input.canvas;
  } catch (error) {
    release(input.canvas);
    throw error;
  }
}
