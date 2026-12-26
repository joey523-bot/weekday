export const STUDIO_TOOLS = [
  {
    id: "watermark",
    title: "去水印",
    subtitle: "自动去角标与压字水印",
    autoRun: true,
    allowPins: false
  },
  {
    id: "erase",
    title: "消路人 / 杂物",
    subtitle: "轻点要删的人或杂物",
    autoRun: false,
    allowPins: true
  },
  {
    id: "idphoto",
    title: "证件照处理",
    subtitle: "换底色、自然去小瑕疵",
    autoRun: false,
    allowPins: true
  },
  {
    id: "custom",
    title: "自由修图",
    subtitle: "一句话轻松改图",
    autoRun: false,
    allowPins: false
  }
];

export const IDPHOTO_BG_OPTIONS = [
  { id: "keep", label: "原底", swatch: "" },
  { id: "blue", label: "蓝底", swatch: "#1698e8" },
  { id: "white", label: "白底", swatch: "#ffffff" },
  { id: "red", label: "红底", swatch: "#d92b2b" }
];

export const CUSTOM_QUICK_IDEAS = ["去反光", "光线更通透", "背景虚化", "皮肤更自然"];

export function fitImageDimensions(width, height, maxEdge = 2048) {
  const w = Math.max(1, Math.round(Number(width) || 1));
  const h = Math.max(1, Math.round(Number(height) || 1));
  const longest = Math.max(w, h);
  if (longest <= maxEdge) return { width: w, height: h };
  const ratio = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(w * ratio)),
    height: Math.max(1, Math.round(h * ratio))
  };
}

/**
 * Draw crisp numbered red marker pins onto a copy of the image solely for the
 * server-side Vision recognition pass (never sent to the image generator itself).
 */
export async function renderGuideImageBlob(img, width, height, pins) {
  if (!pins || pins.length === 0) return null;
  const { width: gw, height: gh } = fitImageDimensions(width, height, 1280);
  const canvas = document.createElement("canvas");
  canvas.width = gw;
  canvas.height = gh;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, gw, gh);

  const radius = Math.max(14, Math.round(Math.min(gw, gh) * 0.028));
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `700 ${Math.round(radius * 1.15)}px -apple-system, BlinkMacSystemFont, sans-serif`;

  pins.forEach((pin, idx) => {
    const cx = pin.x * gw;
    const cy = pin.y * gh;
    // Outer soft halo
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 1.35, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255, 59, 48, 0.28)";
    ctx.fill();

    // Solid bright red dot with white ring
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = "#ff2d20";
    ctx.fill();
    ctx.lineWidth = Math.max(2.5, radius * 0.16);
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();

    // Number label
    ctx.fillStyle = "#ffffff";
    ctx.fillText(String(idx + 1), cx, cy + 0.5);
  });

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
  canvas.width = 1;
  canvas.height = 1;
  return blob;
}
