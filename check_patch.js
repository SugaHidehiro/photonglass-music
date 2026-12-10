"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const playwright = require("playwright");

const chords = { C: [0, 4, 7], F: [0, 5, 9], Am: [0, 4, 9], G: [2, 7, 11] };
const modes = ["scan", "bits", "ca", "bytes", "arp"];
const presets = ["1", "2", "3", "4", "5", "7", "8", "9", "10", "11"];
const timbreOutputs = ["brightness", "hollow", "scene_wave", "scene_row", "fm", "fm_ratio", "attack",
  "release", "breath", "detune", "drive", "crush", "cutoff", "resonance"];
const rhythmOutputs = ["tempo", "density", "subdivision", "swing", "stutter", "legato"];
const pageOptions = { viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true };

function watchErrors(page, errors) {
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
}

async function watchOscillators(page) {
  await page.evaluate(() => {
    window.notes = [];
    const context = (window.AudioContext || window.webkitAudioContext).prototype;
    const waves = window.waves = new WeakMap();
    const tuning = window.oscillatorTuning = new WeakMap();
    const createWave = context.createPeriodicWave;
    let waveId = 0;
    context.createPeriodicWave = function (real, imaginary, ...options) {
      const wave = createWave.call(this, real, imaginary, ...options);
      waves.set(wave, { id: ++waveId, real: [...real], imaginary: [...imaginary] });
      return wave;
    };

    let nextOscillatorIsNote = false;
    const watchNote = (play) => (...args) => {
      nextOscillatorIsNote = true;
      try { return play(...args); }
      finally { nextOscillatorIsNote = false; }
    };
    tone = watchNote(tone);
    startDrone = watchNote(startDrone);
    const createOscillator = context.createOscillator;
    context.createOscillator = function () {
      const oscillator = createOscillator.call(this);
      const settings = {};
      tuning.set(oscillator, settings);
      for (const field of ["frequency", "detune"]) {
        const param = oscillator[field];
        const set = param.setValueAtTime.bind(param);
        param.setValueAtTime = (value, time) => {
          settings[field] = value;
          return set(value, time);
        };
      }
      if (!nextOscillatorIsNote) return oscillator;
      nextOscillatorIsNote = false;
      const setWave = oscillator.setPeriodicWave.bind(oscillator);
      const start = oscillator.start.bind(oscillator);
      let wave;
      oscillator.setPeriodicWave = (value) => {
        wave = waves.get(value);
        setWave(value);
      };
      oscillator.start = (time) => {
        start(time);
        const active = [...voices].filter((voice) => voice.time <= time && time < voice.end).length + Number(Boolean(drone)) + 1;
        window.notes.push({ hz: settings.frequency, time, chord: key?.name, mode: patch.mode, active, wave,
          light: inputs.light, brightness: effective.brightness });
      };
      return oscillator;
    };
  });
}

async function playFor(page, duration) {
  const start = await page.evaluate(() => ({ index: window.notes.length, time: audio.currentTime }));
  await page.waitForTimeout(duration);
  return page.evaluate(({ index, time }) =>
    window.notes.slice(index).filter((note) => note.time >= time && note.time <= audio.currentTime), start);
}

function checkNotes(notes, label) {
  assert.ok(notes.length > 0, label + "で発音がありません。");
  const simultaneous = new Map();
  for (const note of notes) {
    const pitch = 69 + 12 * Math.log2(note.hz / 440);
    const midi = Math.round(pitch);
    assert.ok(Math.abs(pitch - midi) < .001 && chords[note.chord]?.includes(midi % 12),
      label + "・" + note.chord + "の和音外の発音 " + pitch);
    assert.ok(note.active <= 12, label + "で同時発音が12音を超えました。");
    simultaneous.set(note.time, (simultaneous.get(note.time) ?? 0) + 1);
  }
  assert.ok(Math.max(...simultaneous.values()) <= 3, label + "で同時に4音以上が始まりました。");
}

async function checkTimbreEndpoints(page) {
  const settings = await page.evaluate((outputs) => {
    const original = patch;
    const result = {};
    const probes = window.probes = [];
    const createGain = audio.createGain.bind(audio);
    const makeProbe = (output, value) => {
      const probe = presetPatch("1");
      if (output === "scene_row") probe.base.scene_wave = 1;
      if (output === "hollow") probe.base.brightness = 1;
      if (output === "fm_ratio") probe.base.fm = 1;
      probe.base[output] = value;
      applyPatch(probe);
      const wave = toneWave();
      if (toneWave() !== wave) throw new Error("同じ条件で波形を再作成しました。");
      const gains = [];
      const ramps = [];
      audio.createGain = () => {
        const node = createGain();
        gains.push(node);
        const ramp = node.gain.exponentialRampToValueAtTime.bind(node.gain);
        node.gain.exponentialRampToValueAtTime = (value, time) => {
          ramps.push(time);
          return ramp(value, time);
        };
        return node;
      };
      const time = audio.currentTime + .1;
      try { tone(60, time, .072, .15, wave); }
      finally { delete audio.createGain; }
      const voice = [...voices].at(-1);
      const fmOscillator = voice.tuning.find(([node]) => node.type === "sine")?.[0];
      const fmHz = window.oscillatorTuning.get(fmOscillator)?.frequency;
      const shaper = voice.nodes.find((node) => node instanceof WaveShaperNode);
      const bandpass = voice.nodes.find((node) => node.type === "bandpass");
      const noise = voice.sources.find((node) => node instanceof AudioBufferSourceNode);
      const disconnected = new Set();
      for (const node of voice.nodes) {
        const disconnect = node.disconnect.bind(node);
        node.disconnect = (...args) => {
          disconnected.add(node);
          return disconnect(...args);
        };
      }
      probes.push({ voice, disconnected });
      voice.end = audio.currentTime;
      for (const source of voice.sources) source.stop(voice.end);
      const note = window.notes.pop();
      return { wave: note.wave, attack: ramps[0] - time, release: ramps[1] - ramps[0],
        fm: fmHz ? gains[1].gain.value / fmHz : 0, ratio: fmHz ? fmHz / note.hz : null,
        offsets: voice.tuning.map(([node]) => window.oscillatorTuning.get(node).detune), drive: shaper?.curve[1280],
        crush: shaper ? new Set(shaper.curve).size : null, breath: Boolean(noise?.buffer && bandpass) };
    };
    for (const output of outputs) result[output] = [makeProbe(output, 0), makeProbe(output, 1)];
    applyPatch(original);
    return result;
  }, timbreOutputs.slice(0, 12));

  const [dark, bright] = settings.brightness;
  assert.ok(Math.abs(dark.wave.imaginary[3]) < Math.abs(bright.wave.imaginary[3]));
  const [full, hollow] = settings.hollow;
  assert.ok(Math.abs(full.wave.imaginary[2]) > .1);
  assert.equal(hollow.wave.imaginary[2], 0);
  for (const output of ["scene_wave", "scene_row"]) {
    assert.notDeepEqual(settings[output][0].wave.real, settings[output][1].wave.real, output);
  }
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < .00001, actual + " ≠ " + expected);
  settings.fm.forEach(({ fm }, i) => near(fm, [0, 8][i]));
  settings.fm_ratio.forEach(({ ratio }, i) => near(ratio, [.5, 7][i]));
  settings.attack.forEach(({ attack }, i) => near(attack, [.002, .8][i]));
  settings.release.forEach(({ release }, i) => near(release, [.06, 3][i]));
  assert.deepEqual(settings.breath.map((setting) => setting.breath), [false, true]);
  assert.deepEqual(settings.detune.map((setting) => setting.offsets), [[0], [0, -25, 25]]);
  assert.equal(settings.drive[0].drive, undefined);
  assert.ok(settings.drive[1].drive > .95);
  assert.equal(settings.crush[0].crush, null);
  assert.equal(settings.crush[1].crush, 8);
  await page.waitForFunction(() => window.probes.every(({ voice, disconnected }) =>
    !voices.has(voice) && disconnected.size === voice.nodes.length));
  await page.evaluate(() => { delete window.probes; });
  console.log("音色の12出力: 基準値 0 と 1 で実際の音声設定が変化、同条件で波形を再利用、停止したノードを切断");
}

async function setRange(control, value) {
  await control.fill(String(value));
  assert.equal(Number(await control.inputValue()), value);
}

async function checkRouting(page) {
  await page.getByRole("button", { name: "＋つなぐ", exact: true }).click();
  const route = page.locator("#routes .route").last();
  await route.locator('[data-field="input"]').selectOption("light");
  await route.locator('[data-field="output"]').selectOption("cutoff");
  const amount = route.locator('[data-field="amount"]');
  const base = page.locator("#base-cutoff");
  const sample = () => page.evaluate(() => [inputs.light, effective.cutoff]);
  const checkDirection = async (direction) => {
    const old = await sample();
    await page.waitForFunction((oldLight) => Math.abs(inputs.light - oldLight) > .025, old[0], { timeout: 15000 });
    const next = await sample();
    for (const [light, cutoff] of [old, next]) {
      assert.ok(Math.abs(cutoff - (direction > 0 ? light : 1 - light)) < .001,
        "明るさからフィルターへの計算が一致しません。");
    }
    assert.ok(direction * (next[0] - old[0]) * (next[1] - old[1]) > 0);
  };

  await page.locator("#outputs summary").click();
  await setRange(base, 0);
  await setRange(amount, 1);
  await checkDirection(1);
  // −1 の寄与が下限で飽和しないよう、基準値を上端へ移す。
  await setRange(base, 1);
  await setRange(amount, -1);
  await checkDirection(-1);
  console.log("明るさ→フィルター: 量 +1 と −1 の両方向で実効値が変化");
}

async function checkShare(browser, page, errors) {
  await page.getByRole("button", { name: "URLをコピー", exact: true }).click();
  const url = await page.locator("#share-url").inputValue();
  assert.match(new URL(url).hash, /^#p=[A-Za-z0-9_-]+$/);
  const expected = await page.evaluate(() => patch);
  const payload = Buffer.from(new URL(url).hash.slice(3), "base64url").toString("utf8");
  assert.deepEqual(JSON.parse(payload), expected);

  const restored = await browser.newPage(pageOptions);
  watchErrors(restored, errors);
  try {
    await restored.goto(url);
    assert.deepEqual(await restored.evaluate(() => patch), expected);
    const route = restored.locator("#routes .route").last();
    assert.equal(await route.locator('[data-field="input"]').inputValue(), "light");
    assert.equal(await route.locator('[data-field="output"]').inputValue(), "cutoff");
    assert.equal(Number(await route.locator('[data-field="amount"]').inputValue()), -1);
    const legacy = new URL(url);
    legacy.hash = "p=" + Buffer.from(JSON.stringify({ v: 1, mode: "scan", base: { timbre: 1, note_length: .4 },
      links: [{ input: "hue", output: "timbre", amount: -.5, curve: "linear" }] })).toString("base64url");
    await restored.goto(legacy.href);
    const old = await restored.evaluate(() => patch);
    assert.equal(old.base.scene_wave, 1);
    assert.equal(old.base.note_length, .4);
    assert.equal(old.links[0].output, "timbre");
  } finally {
    await restored.close();
  }
  console.log("共有URL: つなぎ・基準値・楽譜の作り方が別ページで復元、旧形式も読み込み");
}

async function checkMuted(page, label) {
  const count = await page.evaluate(() => window.notes.length);
  await page.waitForTimeout(700);
  assert.deepEqual(await page.evaluate(() => [window.notes.length, master.gain.value]), [count, 0], label);
}

async function checkSave(page) {
  const name = page.getByRole("textbox", { name: "保存名", exact: true });
  const expected = await page.evaluate(() => patch);
  await name.fill("歩きながら");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  assert.equal(await page.locator("#saved").inputValue(), "歩きながら");
  await page.locator("#preset").selectOption("1");
  await page.getByRole("button", { name: "開く", exact: true }).click();
  assert.deepEqual(await page.evaluate(() => patch), expected);
  console.log("名前を付けて保存し、別の設定から開き直せる");
}

async function checkControls(page) {
  const shutter = page.getByRole("button", { name: "シャッター", exact: true });
  await shutter.tap();
  assert.match(await page.locator("#score-source").innerText(), /^固定/);
  const box = await shutter.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForFunction(() => live);
  await page.mouse.up();
  assert.match(await page.locator("#score-source").innerText(), /^ライブ/);

  const main = page.getByRole("button", { name: "メイン", exact: true });
  await main.tap();
  await page.waitForTimeout(480);
  await main.tap();
  assert.ok(await page.evaluate(() => inputs.tap_tempo > .3 && inputs.tap_tempo < .75));
  await main.focus();
  await page.keyboard.down("Space");
  await page.waitForFunction(() => inputs.main_hold > .8);
  await page.keyboard.up("Space");
  await page.waitForFunction(() => inputs.main_hold < .1);
  console.log("シャッターの固定とライブ、メインのタップテンポと長押し");
}

async function checkTimbreRouting(page) {
  await page.locator("#preset").selectOption("1");
  await page.locator("#mode").selectOption("arp");
  await page.getByRole("button", { name: "＋つなぐ", exact: true }).click();
  const route = page.locator("#routes .route").last();
  await route.locator('[data-field="input"]').selectOption("light");
  await route.locator('[data-field="output"]').selectOption("brightness");
  await setRange(route.locator('[data-field="amount"]'), 1);
  await setRange(page.locator("#base-brightness"), 0);
  const start = await page.evaluate(() => window.notes.length);
  const changed = await page.waitForFunction((index) => {
    const first = window.notes[index];
    if (!first?.wave) return false;
    const next = window.notes.slice(index + 1).find((note) =>
      Math.abs(note.light - first.light) > .025 && note.wave.id !== first.wave.id);
    return next && [first, next];
  }, start, { timeout: 15000 });
  const [first, next] = await changed.jsonValue();
  for (const note of [first, next]) assert.ok(Math.abs(note.light - note.brightness) < .001);
  assert.ok((next.brightness - first.brightness) *
    (Math.abs(next.wave.imaginary[3]) - Math.abs(first.wave.imaginary[3])) > 0);
  console.log("明るさ→倍音の明るさ: デモ映像に応じて実効値と倍音係数が変化");
}

async function checkSceneWave(page) {
  await page.locator("#preset").selectOption("1");
  await page.locator("#mode").selectOption("arp");
  await setRange(page.locator("#base-scene_wave"), 1);
  const shutter = page.getByRole("button", { name: "シャッター", exact: true });
  await shutter.tap();
  assert.match(await page.locator("#score-source").innerText(), /^固定/);
  await setRange(page.locator("#base-scene_row"), 0);
  const top = (await playFor(page, 450)).at(-1);
  assert.ok(top?.wave);
  await page.evaluate(() => { window.fixedPhoto = photo; });
  await setRange(page.locator("#base-scene_row"), 1);
  const bottom = (await playFor(page, 450)).at(-1);
  assert.ok(bottom?.wave && bottom.wave.id !== top.wave.id);
  assert.ok(await page.evaluate(() => photo === window.fixedPhoto));
  assert.notDeepEqual(bottom.wave.real, top.wave.real);

  const box = await shutter.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  try { await page.waitForFunction(() => live); }
  finally { await page.mouse.up(); }
  const start = await page.evaluate(() => window.notes.length);
  const changed = await page.waitForFunction((index) => {
    const first = window.notes[index];
    if (!first?.wave) return false;
    const next = window.notes.slice(index + 1).find((note) =>
      note.wave.real.some((value, i) => Math.abs(value - first.wave.real[i]) > .005));
    return next && next.wave.id !== first.wave.id;
  }, start, { timeout: 10000 });
  await changed.dispose();
  console.log("景色の波形: 固定中は選んだ行に追従、ライブ復帰後はデモ映像に応じて係数が更新");
}

async function checkRandomPatches(page) {
  const dice = page.getByRole("button", { name: "おまかせ", exact: true });
  for (let i = 0; i < 20; i++) {
    await dice.click();
    const { links, mode, start } = await page.evaluate(() => ({ ...patch, start: window.notes.length }));
    const routes = links.filter(({ output }) => timbreOutputs.includes(output));
    assert.ok(routes.length >= 2, "おまかせ " + (i + 1) + " の音色へのつなぎが2本未満です。");
    const firstNewNote = await page.waitForFunction(({ index, mode }) =>
      window.notes.slice(index).find((note) => note.mode === mode && note.time <= audio.currentTime),
      { index: start, mode }, { timeout: 7000 });
    checkNotes([await firstNewNote.jsonValue()], "おまかせ " + (i + 1));
    await firstNewNote.dispose();
  }
  console.log("おまかせ20回: 毎回音色へのつなぎが2本以上、発音あり");
}

const routeKey = ({ input, output }) => input + ">" + output;

function checkRuleLinks(links, rules, label) {
  assert.equal(new Set(links.map(({ output }) => output)).size, links.length, label + "の出力が重複");
  return links.map((route) => {
    const rule = rules.get(routeKey(route));
    assert.ok(rule && Math.sign(route.amount) === rule.sign, label + "にルール外か逆向きのつなぎ " + routeKey(route));
    const amount = Math.abs(route.amount);
    const [min, max] = route.output === "silence" ? [.5, .8] : [.6, 1];
    assert.ok(amount >= min && amount <= max, label + "の量が範囲外 " + routeKey(route));
    return rule;
  });
}

async function checkRulePatches(page, errors) {
  const table = await page.evaluate(() => connectionRules);
  const rules = new Map(table.map((rule) => [routeKey(rule), rule]));
  assert.equal(rules.size, 31);
  const dice = page.getByRole("button", { name: "ルールでおまかせ", exact: true });
  assert.match(await dice.getAttribute("class"), /\bprimary\b/);
  for (let i = 0; i < 30; i++) {
    const label = "ルールでおまかせ " + (i + 1);
    await dice.click();
    const { links, mode, index } = await page.evaluate(() => ({ ...patch, index: window.notes.length }));
    const selected = checkRuleLinks(links, rules, label);
    assert.ok(links.length >= 4 && links.length <= 6, label + "の本数が範囲外");
    assert.ok(selected.some(({ basis }) => basis === "体の動作"), label + "に体の動作なし");
    assert.ok(links.some(({ output }) => timbreOutputs.includes(output)), label + "に音色なし");
    assert.ok(links.some(({ output }) => rhythmOutputs.includes(output)), label + "にリズムなし");
    const note = await page.waitForFunction(({ index, mode }) =>
      window.notes.slice(index).find((note) => note.mode === mode && note.time <= audio.currentTime),
      { index, mode }, { timeout: 7000 });
    checkNotes([await note.jsonValue()], label);
    await note.dispose();
    assert.deepEqual(errors, []);
  }
  console.log("ルールでおまかせ30回: 毎回4〜6本、符号一致、出力重複なし、体の動作・音色・リズムあり、発音あり、エラー0件");

  const mutate = page.getByRole("button", { name: "少し変える", exact: true });
  let previous = await page.evaluate(() => patch);
  for (let i = 0; i < 10; i++) {
    await mutate.click();
    const current = await page.evaluate(() => patch);
    const label = "少し変える " + (i + 1);
    checkRuleLinks(current.links, rules, label);
    const removed = previous.links.filter((route) => !current.links.some((next) => routeKey(next) === routeKey(route)));
    const added = current.links.filter((route) => !previous.links.some((prior) => routeKey(prior) === routeKey(route)));
    assert.ok(removed.length <= 1 && added.length <= 1 && removed.length + added.length > 0, label + "で1本の変更になっていません");
    assert.deepEqual(current.links.filter((route) => !added.includes(route)),
      previous.links.filter((route) => !removed.includes(route)));
    assert.deepEqual(current.base, previous.base);
    assert.equal(current.mode, previous.mode);
    previous = current;
  }
  console.log("少し変える10回: 毎回ルール内で1本を差し替え・追加・削除");

  await page.locator("#preset").selectOption({ label: "感覚の対応" });
  const { links } = await page.evaluate(() => patch);
  const expected = new Map();
  for (const rule of table) {
    if (["感覚の対応", "体の動作"].includes(rule.basis) && !expected.has(rule.output)) expected.set(rule.output, rule);
  }
  assert.deepEqual(checkRuleLinks(links, rules, "感覚の対応"), [...expected.values()]);
  checkNotes(await playFor(page, 3000), "感覚の対応");
  console.log("プリセット 感覚の対応: 表の順で採用、出力重複なし、発音あり");

  const first = page.locator("#routes .route").first();
  const reason = first.locator(".route-reason");
  assert.equal(await reason.textContent(), "明るいほど高い（感覚の対応）");
  await mutate.click();
  // 説明行には、差し替え・追加・削除のあとに残ったルールすべての理由が出る。
  const description = await page.locator("#preset-description").textContent();
  for (const route of await page.evaluate(() => patch.links)) {
    assert.ok(description.includes("（" + rules.get(routeKey(route)).reason + "）"));
  }
  await page.locator("#preset").selectOption({ label: "感覚の対応" });
  await setRange(first.locator('[data-field="amount"]'), -.8);
  assert.equal(await reason.textContent(), "ルールと逆向き");
  await first.locator('[data-field="output"]').selectOption("volume");
  assert.equal(await reason.textContent(), "ルール外");
  assert.deepEqual(errors, []);
  console.log("根拠の表示: 理由と根拠、説明行の理由、逆向き、ルール外を確認");
}

async function checkRuleDirections(browser, url, errors) {
  const page = await browser.newPage(pageOptions);
  try {
    watchErrors(page, errors);
    await page.goto(url.href);
    const { light, top, bottom } = await page.evaluate(() => {
      const probe = (...pairs) => {
        const links = pairs.map(([input, output]) => randomRuleLink(findRule({ input, output })));
        applyPatch({ v: 1, mode: "scan", base: setRuleBases({ ...defaults }, links), links });
      };
      startedAt = 0;
      probe(["light", "register"]);
      const light = Array.from({ length: 19 }, (_, i) => {
        analyze(i * 500, .5);
        recalculate();
        return { luminance: 1 - inputs.dark, input: inputs.light, register: effective.register };
      });
      probe(["sky", "register"], ["center_y", "scene_row"]);
      const sampleBand = (row) => {
        drawDemo = () => {
          ctx.fillStyle = "#222";
          ctx.fillRect(0, 0, width, height);
          ctx.fillStyle = "#fff";
          ctx.fillRect(0, row, width, height / 4);
        };
        analyze((100 + row) * 100, .5);
        recalculate();
        return { sky: inputs.sky, center: inputs.center_y, register: effective.register, row: effective.scene_row };
      };
      return { light, top: sampleBand(0), bottom: sampleBand(height * 3 / 4) };
    });
    const covariance = (field) => {
      const mean = light.reduce((sum, sample) => sum + sample[field], 0) / light.length;
      return light.reduce((sum, sample) => sum + (sample[field] - mean) * sample.register, 0) / light.length;
    };
    assert.ok(covariance("luminance") > 0 && covariance("input") > 0, "明るさと実効音域の相関が正ではありません");
    assert.ok(top.sky > .5 && bottom.sky < .5 && top.register > bottom.register, "上が明るい映像で音域が上がりません");
    assert.ok(top.center < .5 && bottom.center > .5 && top.row < bottom.row, "波形を取る行が明るさの重心と逆向きです");
    assert.deepEqual([top.row, bottom.row], [top.center, bottom.center]);
    assert.deepEqual(errors, []);
    console.log("ルールの向き: デモ映像の明るさと音域は正相関、上が明るいと音域上昇、波形を取る行は明るさの重心と一致");
  } finally {
    await page.close();
  }
}

async function check() {
  const browser = await playwright[process.env.PLAYWRIGHT_BROWSER || "webkit"].launch();
  try {
    const page = await browser.newPage(pageOptions);
    const errors = [];
    watchErrors(page, errors);
    const url = pathToFileURL(path.join(__dirname, "patch.html"));
    url.searchParams.set("demo", "1");
    await page.goto(url.href);
    await watchOscillators(page);
    await page.getByRole("button", { name: "はじめる", exact: true }).tap();
    await page.waitForFunction(() => audio?.state === "running" && window.notes.length > 0);

    for (const id of presets) {
      await page.locator("#preset").selectOption(id);
      const notes = await playFor(page, 3000);
      checkNotes(notes, "プリセット " + id);
      assert.deepEqual(errors, []);
      console.log("プリセット " + (id === "11" ? "景色の音色" : id) + ": " + notes.length + "音、和音内、エラー0件");
    }

    await checkRouting(page);
    await checkShare(browser, page, errors);
    await checkSave(page);
    await setRange(page.locator("#base-drone"), .5);
    await setRange(page.locator("#base-delay"), .5);
    await page.waitForFunction(() => Boolean(drone));
    await setRange(page.locator("#base-silence"), 1);
    await checkMuted(page, "silence=1");
    await setRange(page.locator("#base-silence"), 0);
    await page.waitForFunction(() => master.gain.value > .1);
    await page.getByRole("button", { name: "サブ", exact: true }).tap();
    await checkMuted(page, "サブで停止中");
    assert.equal(await page.locator(".cell.playhead").count(), 0);
    await page.getByRole("button", { name: "サブ", exact: true }).tap();
    console.log("沈黙最大・サブ停止: 発音0、出力ゲイン0");

    await page.locator("#preset").selectOption("1");
    for (const mode of modes) {
      await page.locator("#mode").selectOption(mode);
      const notes = (await playFor(page, 3000)).filter((note) => note.mode === mode);
      checkNotes(notes, mode);
    }
    await checkControls(page);
    await checkTimbreEndpoints(page);
    await checkTimbreRouting(page);
    await checkSceneWave(page);
    await checkRandomPatches(page);
    await checkRulePatches(page, errors);
    await checkRuleDirections(browser, url, errors);
    assert.deepEqual(errors, []);
    console.log("楽譜の5方式: 全方式で発音、コンソールエラー0件");
  } finally {
    await browser.close();
  }
}

check().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
