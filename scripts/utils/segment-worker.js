// Classic worker: MediaPipe's WASM loader uses importScripts. Keep decoding,
// compilation and synchronous inference off the editor thread.
const root = new URL("../../assets/vision/", self.location.href).href;
let task;

async function load(point) {
  const urls = [];
  async function asset(name) {
    const response = await fetch(root + name);
    if (!response.ok) throw Error("下载失败");
    const url = URL.createObjectURL(await response.blob());
    urls.push(url);
    return url;
  }
  try {
    // Load the large binary and the weights concurrently with the JS wrapper.
    const [vision, wasmBinaryPath, modelAssetPath] = await Promise.all([
      import(root + "vision.js"),
      asset("vision_wasm_internal.wasm"),
      asset(point ? "magic_touch.tflite" : "selfie_segmenter.tflite"),
    ]);
    const type = point ? vision.InteractiveSegmenter : vision.ImageSegmenter;
    return await type.createFromOptions(
      { wasmLoaderPath: root + "vision_wasm_internal.js", wasmBinaryPath },
      { baseOptions: { modelAssetPath, delegate: "CPU" }, outputConfidenceMasks: true, outputCategoryMask: false },
    );
  } finally {
    for (const url of urls) URL.revokeObjectURL(url);
  }
}

self.onmessage = async ({ data: { image, point } }) => {
  try {
    task ||= await load(point);
    self.postMessage({ phase: "ready" });
    const mask = segment(task, image, point);
    self.postMessage({ mask }, [mask]);
  } catch {
    self.postMessage({ error: task ? "segment" : "load" });
  } finally {
    image.close();
  }
};

function canvas2d(w, h) {
  return new OffscreenCanvas(w, h).getContext("2d");
}

// Smooth only the uncertain boundary. Opaque hair, clothes and skin use the input pixels.
function segment(task, source, point) {
  const { width: w, height: h } = source;
  const input = canvas2d(w, h);
  input.drawImage(source, 0, 0, w, h);
  const result = point ? task.segment(input.canvas, { keypoint: point }) : task.segment(input.canvas);
  try {
    const mask = result.confidenceMasks?.at(-1);
    if (!mask) throw Error("没有识别到目标");
    const values = mask.getAsFloat32Array();
    const pixels = input.createImageData(w, h);
    let n = 0;
    for (let i = 0; i < values.length; i++) {
      const t = Math.min(1, Math.max(0, (values[i] - 0.18) / 0.64));
      const a = point ? Number(t > 0.5) : t * t * (3 - 2 * t);
      pixels.data[i * 4] = 255;
      pixels.data[i * 4 + 1] = 112;
      pixels.data[i * 4 + 2] = 78;
      pixels.data[i * 4 + 3] = Math.round(255 * a);
      if (a > 0.5) n++;
    }
    if (n < 10 || n > values.length * 0.995) throw Error("没有识别到清晰的轮廓");
    input.putImageData(pixels, 0, 0);
    // Include the thin antialiased fringe in the visible, editable selection.
    if (point) {
      const expanded = canvas2d(w, h);
      const pad = Math.max(2, Math.round(Math.max(w, h) / 95));
      expanded.drawImage(input.canvas, 0, 0);
      for (let j = 0; j < 24; j++) {
        const angle = (Math.PI * j) / 12;
        expanded.drawImage(input.canvas, Math.round(pad * Math.cos(angle)), Math.round(pad * Math.sin(angle)));
      }
      return expanded.canvas.transferToImageBitmap();
    }
    return input.canvas.transferToImageBitmap();
  } finally {
    result.close();
  }
}
