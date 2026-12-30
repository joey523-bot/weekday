import { STUDIO_TOOLS, BACKGROUNDS } from "../utils/image-studio.js";

const paths = {
  spark: "M10 4q0 8-8 9 8 1 8 9 1-8 9-9-8-1-9-9M19 2v6m-3-3h6",
  portrait: "M6 3h12q2 0 2 2v14q0 2-2 2H6q-2 0-2-2V5q0-2 2-2 M12 6a3 3 0 100 6 3 3 0 000-6 M7 18q1-7 10 0",
  sliders: "M4 6h4m4 0h8M4 12h10m4 0h2M4 18h2m4 0h10M8 4v4h4V4zM14 10v4h4v-4zM6 16v4h4v-4z",
  close: "M6 6l12 12M6 18L18 6",
  back: "M15 5l-7 7 7 7",
  pic: "M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2 M4 17l5-5 4 4 3-3 5 5 M15 7a1.5 1.5 0 1 0 .01 0",
  save: "M12 3v12m-5-5 5 5 5-5 M4 15v5h16v-5",
  pen: "M4 20l1-5L17 3q2-2 4 2L9 18z M14 6l4 4 M12 21h9",
  box: "M8 4h2m4 0h2m4 0v3m0 4v2m0 4v3h-3m-4 0h-2m-4 0H4v-3m0-4v-2m0-4V4h1",
  eraser: "M9 20l-6-6L14 3l7 7-10 10H9 M7 10l7 7m-3 3h10",
  undo: "M9 4L3 10l6 6M4 10h10a6 6 0 010 12",
  redo: "M15 4l6 6-6 6m5-6H10a6 6 0 000 12",
  compare: "M9 4H4v16h5M15 4h5v16h-5M12 2v20",
  point: "M12 2v4m10 6h-4m-6 10v-4M2 12h4M12 4a8 8 0 1 0 .01 0 M12 10a2 2 0 1 0 .01 0",
  hand: "M6 12V6a1.5 1.5 0 013 0v5-7a1.5 1.5 0 013 0v7-6a1.5 1.5 0 013 0v6-3a1.5 1.5 0 013 0v7q0 6-6 6-4 0-6-4l-3-5q-.5-3 3 0",
};
export const icon = (name) => '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + paths[name] + '"/></svg>';
function btn(action, label, symbol, attr = "") {
  return `<button type="button" data-act="${action}" ${attr}>${symbol ? icon(symbol) : ""}${label}</button>`;
}
function slider(name, label, min, max, value) {
  return `<label class="st-range">${label}<input type="range" data-field="${name}" min="${min}" max="${max}" value="${value}"><output>${value}</output></label>`;
}
export function shell() {
  return `
 <header class="st-head">
  ${btn("back", "", "back", 'aria-label="返回工具" hidden')}
  <h2 id="imageStudioTitle">图片处理</h2>
  ${btn("pick", "换照片", "pic", "hidden")}${btn("save", "保存", "save", "hidden")}
  <button type="button" data-close-dialog aria-label="关闭图片处理">${icon("close")}</button>
 </header>
 <input type="file" data-field="file" accept="image/*" hidden>
 <section class="st-home">
  <div class="st-start">
    <div class="st-mark">${icon("pic")}</div>
    <h3>想怎么修这张图？</h3><p>选择工具后打开照片，关闭后清除本次编辑。</p>
    ${btn("forget", "清空照片", null, "hidden")}
  </div>
  <div class="st-grid">${STUDIO_TOOLS.map((t) => `<button type="button" data-tool="${t.id}">${icon(t.icon)}<strong>${t.title}</strong><small>${t.intro}</small></button>`).join("")}</div>
  <p class="st-note">本地处理不会上传照片。云端功能会在使用前提示。</p>
 </section>
 <section class="st-work" hidden>
  <div class="st-studio">
   <div class="st-stage">
    <div class="st-frame"><canvas data-layer="view"></canvas><canvas data-layer="mask" aria-label="图片选区"></canvas></div>
    <span class="st-tag"></span>
    <div class="st-recognition" hidden><span role="status"></span>${btn("manual", "手动涂抹", null, "hidden")}${btn("stop-recognition", "取消")}</div>
    <div class="st-busy" hidden><span></span>${btn("stop", "取消")}</div>
   </div>
   <footer class="st-footer">
   ${btn("zoom", "1×", null, 'aria-label="切换缩放"')}${btn("pan", "", "hand", 'aria-label="移动画面"')}
   <i></i>${btn("undo", "", "undo", 'aria-label="撤销"')}${btn("redo", "", "redo", 'aria-label="重做"')}<i></i>
   ${btn("compare", "按住对比", "compare")}
   </footer>
  </div>
  <aside class="st-controls">
   <div class="st-caption"><h3></h3><small></small></div>
   <div class="st-fields">
    <div class="st-switch" data-group="id">
      ${btn("bg", "换底与尺寸")}${btn("retouch", "去小瑕疵")}
    </div>
    <div data-group="portrait">
      <div class="st-palette">
       ${Object.entries({ keep: "原底", blue: "蓝底", white: "白底", red: "红底" })
         .map(
           ([k, v]) =>
             `<button type="button" data-bg="${k}">${BACKGROUNDS[k] ? `<i style="background:${BACKGROUNDS[k]}"></i>` : ""}${v}</button>`,
         )
         .join("")}
       <label aria-label="自定义底色"><input type="color" data-field="color" value="#6699cc"></label>
      </div>
      <select data-field="size" aria-label="证件照尺寸"><option value="original">原图尺寸</option><option value="one">一寸 · 295 × 413</option><option value="two">二寸 · 413 × 579</option></select>
      <div data-group="crop">${slider("scale", "人物大小", 100, 200, 100)}${slider("x", "左右位置", 0, 100, 50)}${slider("y", "上下位置", 0, 100, 50)}</div>
    </div>
    <div class="st-switch" data-group="scope">${btn("local", "局部")}${btn("all", "全图")}</div>
    <div class="st-modes" data-group="modes">
      ${btn("point", "点选", "point")}${btn("pen", "涂抹", "pen")}${btn("box", "框选", "box")}${btn("subtract", "擦除", "eraser")}
    </div>
    <div data-group="brush">${slider("radius", "笔刷大小", 4, 100, 26)}</div>
    <div data-group="engine" class="st-switch">${btn("device", "本地修补")}${btn("cloud", "云端精修")}</div>
    ${btn("detect", "云端识别水印", "spark")}
    <div data-group="custom">
      <div class="st-switch">${btn("light", "本地调光")}${btn("prompt", "文字修图")}</div>
      <div data-group="light">${slider("brightness", "亮度", -80, 80, 0)}${slider("contrast", "对比度", -70, 70, 0)}</div>
      <textarea data-field="instruction" placeholder="例如，去掉眼镜反光，保持原来的光线" rows="2" maxlength="500" hidden></textarea>
    </div>
   </div>
   <div class="st-bottom">
     <p class="st-hint"></p>
     <div class="st-actions">${btn("clear", "清空选区")}${btn("apply", "消除选区")}</div>
   </div>
   <div class="st-result" hidden>
    <p>按住对比查看修改前的照片。继续编辑会把当前效果作为新的底图。</p>
    <div class="st-actions">${btn("adjust", "重新调整")}${btn("continue", "继续修图")}</div>
   </div>
  </aside>
 </section>
 <div class="st-message" role="status" hidden></div>
 <div class="st-permission" hidden><article><h3>使用云端处理？</h3><p></p><div class="st-actions">${btn("cancel", "取消")}${btn("confirm", "确认上传")}</div></article></div>`;
}
