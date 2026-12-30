import { canvas2d, fitImageDimensions, release } from "./image-studio.js";

const root = new URL("../../assets/vision/", import.meta.url).href;

// A session owns the task and its WebGL resources. Load only after the tool is used.
export async function loadSegmenter(point, signal) {
  const { InteractiveSegmenter, ImageSegmenter } = await import("../../assets/vision/vision.js");
  const model = point ? "magic_touch" : "selfie_segmenter";
  const files = {
    wasmLoaderPath: root + "vision_wasm_internal.js",
    wasmBinaryPath: root + "vision_wasm_internal.wasm",
  };
  const modelAssetPath = root + model + ".tflite";
  signal.throwIfAborted();
  const task = await (point ? InteractiveSegmenter : ImageSegmenter).createFromOptions(files, {
    baseOptions: { modelAssetPath, delegate: "CPU" },
    outputConfidenceMasks: true,
    outputCategoryMask: false,
  });
  if (signal.aborted) {
    task.close();
    signal.throwIfAborted();
  }
  return task;
}

// Smooth only the uncertain boundary. Opaque hair, clothes and skin use the input pixels.
export function segment(task, source, point) {
  const { width: w, height: h } = fitImageDimensions(source.width, source.height, 1024);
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
      release(input.canvas);
      return expanded.canvas;
    }
    return input.canvas;
  } catch (error) {
    release(input.canvas);
    throw error;
  } finally {
    result.close();
  }
}
