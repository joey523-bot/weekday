import { localInpaintPixels } from "./local-inpaint.js";
self.onmessage = ({ data: { pixels, mask, width, height } }) => {
  const result = localInpaintPixels(pixels, mask, width, height);
  self.postMessage(result, result ? [result.buffer] : []);
};
