import * as ort from "../../assets/portrait/v1/ort.wasm.min.mjs";

// One session per photo. Terminating the worker on completion or cancellation
// releases the entire WASM heap, including its copy of the input tensor.
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL("../../assets/portrait/v1/", import.meta.url).href;

self.onmessage = async ({ data: { rgba, width, height } }) => {
  try {
    const model = new URL("../../assets/portrait/v1/modnet-fp16.onnx", import.meta.url);
    const session = await ort.InferenceSession.create(model.href, { executionProviders: ["wasm"] });
    self.postMessage({ ready: true });
    const n = width * height;
    const pixels = new Float32Array(3 * n);
    for (let p = 0; p < n; p++) {
      pixels[p] = rgba[4 * p] / 127.5 - 1;
      pixels[n + p] = rgba[4 * p + 1] / 127.5 - 1;
      pixels[2 * n + p] = rgba[4 * p + 2] / 127.5 - 1;
    }
    const input = new ort.Tensor("float32", pixels, [1, 3, height, width]);
    const outputs = await session.run({ [session.inputNames[0]]: input });
    const matte = outputs[session.outputNames[0]];
    if (matte.data.length !== n || matte.dims.at(-1) !== width) throw Error("Unexpected MODNet output shape");
    const alpha = new Uint8ClampedArray(n);
    for (let p = 0; p < n; p++) alpha[p] = matte.data[p] * 255;
    self.postMessage({ alpha }, [alpha.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
