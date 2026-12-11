// カメラ画像を列ごとに読み、AIに通して音の断片を作る。
importScripts('engine.js');
const N = 32, CTX = 14, H = 128, W = 256, HOP = 256, SR = 22050, LO = -9.9, HI = -0.7;
let engine, stat, port, img, cols = [], phase = 0, sweep = 6, mode = 'inner', gain = 0, fadeIn = true, ready = false, want = false;

(async () => {
  try {
    const meta = await (await fetch('model.json')).json();
    const bin = await (await fetch('model.bin')).arrayBuffer();
    engine = await createEngine(meta, bin); stat = meta;
    engine.fromInner(new Float32Array(H * 60), 60);
    ready = true; postMessage({ type: 'ready' }); make();
  } catch (e) { postMessage({ type: 'error', message: String(e.message || e) }); }
})();

onmessage = ({ data: d }) => {
  if (d.type === 'frame') { setImage(d.g); make(); }
  else if (d.type === 'port') { port = d.port; port.onmessage = ({ data }) => { if (data === 'need') { want = true; make(); } }; }
  else if (d.type === 'sweep') sweep = d.value;
  else if (d.type === 'mode') { mode = d.value; fadeIn = true; }
  else if (d.type === 'reset') { cols = []; phase = 0; gain = 0; fadeIn = true; img = undefined; }
};

function setImage(g) {                       // 明るさを1〜99%の範囲で0〜1にし、平均と散らばりも取っておく
  const hist = new Uint32Array(256); for (const v of g) hist[v]++;
  let a = 0, b = 255, s = 0; const cut = g.length * .01;
  for (s = 0; a < 255 && (s += hist[a]) < cut; a++);
  for (s = 0; b > 0 && (s += hist[b]) < cut; b--);
  const span = Math.max(b - a, 12), v = new Float32Array(g.length); let m = 0, q = 0;
  for (let i = 0; i < g.length; i++) { const x = v[i] = Math.min(1, Math.max(0, (g[i] - a) / span)); m += x; q += x * x; }
  m /= g.length; img = { v, m, sd: Math.max(.05, Math.sqrt(Math.max(0, q / g.length - m * m))) };
}
function column() {                          // いまの位置の1列。いちど決めた列は変えないので音が途切れない
  const x = phase * W, i = Math.floor(x) % W, j = Math.min(i + 1, W - 1), f = x - Math.floor(x), v = new Float32Array(H);
  for (let r = 0; r < H; r++) { const y = (H - 1 - r) * W; v[r] = img.v[y + i] * (1 - f) + img.v[y + j] * f; }
  const c = { v, m: img.m, sd: img.sd, p: phase };
  phase += HOP / SR / sweep; phase -= Math.floor(phase); return c;
}
function make() {
  if (!ready || !img || !port || !want) return; want = false;
  const t0 = performance.now(), T = N + 2 * CTX;
  if (!cols.length) for (let i = 0; i < CTX; i++) { const p = phase; cols.push(column()); phase = p; }
  while (cols.length < T) cols.push(column());
  let y;
  if (mode === 'inner') {
    const x = new Float32Array(H * T);
    for (let t = 0; t < T; t++) { const c = cols[t]; for (let r = 0; r < H; r++) x[r * T + t] = (c.v[r] - c.m) / c.sd * stat.stat0_std[r] + stat.stat0_mean[r]; }
    y = engine.fromInner(x, T);
  } else {
    const x = new Float32Array(80 * T);
    for (let r = 0; r < 80; r++) { const q = r / 79 * (H - 1), i = Math.floor(q), j = Math.min(i + 1, H - 1), f = q - i;
      for (let t = 0; t < T; t++) { const v = cols[t].v; x[r * T + t] = LO + (HI - LO) * (v[i] * (1 - f) + v[j] * f); } }
    y = engine.fromMel(x, T);
  }
  const out = y.slice(CTX * HOP, (CTX + N) * HOP); let e = 0; for (const s of out) e += s * s;
  const target = Math.min(4, Math.max(.2, .1 / Math.sqrt(e / out.length + 1e-9))), from = gain || target;
  gain = from + (target - from) * .5;        // 景色で音量が極端に変わらないよう、ゆっくりそろえる
  for (let i = 0; i < out.length; i++) out[i] = Math.tanh(out[i] * (from + (gain - from) * i / out.length)) * (fadeIn && i < 600 ? i / 600 : 1);   // 急に大きくなっても1を超えない
  fadeIn = false;
  const p = cols.slice(CTX, CTX + N).map(c => c.p); cols.splice(0, N);
  port.postMessage({ out, p }, [out.buffer]);
  postMessage({ type: 'speed', value: N * HOP / SR * 1000 / (performance.now() - t0) });
}
