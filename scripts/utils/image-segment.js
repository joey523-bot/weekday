import { fitImageDimensions } from "./image-studio.js";

// One outstanding selection per editor. Keep the interactive model for further taps.
export function createSegmenter() {
  let worker;
  function close() {
    worker?.terminate();
    worker = null;
  }
  function select(source, point, signal, onReady) {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const stop = () => fail(signal.reason);
      const timeout = setTimeout(() => fail(Error("识别超时")), 15000);
      function finish() {
        clearTimeout(timeout);
        signal.removeEventListener("abort", stop);
        if (worker) worker.onmessage = worker.onerror = null;
      }
      function fail(error) {
        finish();
        close();
        reject(error);
      }
      signal.addEventListener("abort", stop, { once: true });
      try {
        worker ||= new Worker(new URL("./segment-worker.js", import.meta.url));
        worker.onerror = () => fail(Error("无法启动本机识别"));
        worker.onmessage = ({ data }) => {
          if (data.phase === "ready") return onReady();
          if (!data.mask) return fail(Error(data.error === "load" ? "识别组件未加载" : "未识别到清晰轮廓"));
          finish();
          if (!point) close();
          resolve(data.mask);
        };
        const { width, height } = fitImageDimensions(source.width, source.height, 1024);
        const preview = new OffscreenCanvas(width, height);
        preview.getContext("2d").drawImage(source, 0, 0, width, height);
        const image = preview.transferToImageBitmap();
        worker.postMessage({ image, point }, [image]);
      } catch {
        fail(Error("当前设备无法启动识别"));
      }
    });
  }
  return { select, close };
}
