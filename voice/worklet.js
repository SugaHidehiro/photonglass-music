// 22050Hz の断片を順につなぎ、端末の周波数で鳴らす。
// 在庫を約1.2秒ぶん先に作らせ、尽きたら START ぶんたまるまで待ってから鳴らし直す（ぷつぷつ途切れを防ぐ）。
const WANT = 26000, START = 18000;
registerProcessor('player', class extends AudioWorkletProcessor {
  constructor() {
    super(); this.q = []; this.left = 0; this.pos = 0; this.last = 0; this.asked = false; this.tick = 0; this.env = 0; this.playing = false; this.gaps = 0;
    this.port.onmessage = ({ data }) => { if (data.port) { this.src = data.port; this.src.onmessage = ({ data: c }) => { this.q.push(c); this.left += c.out.length; this.asked = false; }; }
      if (data.clear) { this.q = []; this.left = 0; this.pos = 0; this.asked = false; this.playing = false; } };
  }
  process(_, [[o]]) {
    const step = 22050 / sampleRate;
    if (!this.playing && this.left >= START) this.playing = true;
    for (let i = 0; i < o.length; i++) {
      const c = this.playing ? this.q[0] : undefined; let v = 0;
      if (c) {
        const k = Math.floor(this.pos), f = this.pos - k, a = c.out[k], b = k + 1 < c.out.length ? c.out[k + 1] : this.q[1] ? this.q[1].out[0] : a;
        v = a + (b - a) * f; this.last = v; this.pos += step; this.left -= step; this.env = Math.min(1, this.env + .002);
        if (this.pos >= c.out.length) { this.pos -= c.out.length; this.q.shift(); if (!this.q.length) { this.pos = 0; this.left = 0; this.playing = false; this.gaps++; } }
      } else { this.env = Math.max(0, this.env - .002); v = this.last; }   // 間に合わないときは短く消す
      o[i] = v * this.env;
    }
    if (this.src && !this.asked && this.left < WANT) { this.asked = true; this.src.postMessage('need'); }
    if (++this.tick % 12 === 0) { const c = this.q[0]; this.port.postMessage({ p: c ? c.p[Math.min(c.p.length - 1, Math.floor(this.pos / 256))] : -1, gaps: this.gaps, buf: this.left / 22050 }); }
    return true;
  }
});
