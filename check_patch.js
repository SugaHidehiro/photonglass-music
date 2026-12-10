"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const playwright = require("playwright");

const chords = { C: [0, 4, 7], F: [0, 5, 9], Am: [0, 4, 9], G: [2, 7, 11] };
const modes = ["scan", "bits", "ca", "bytes", "arp"];
const presets = ["1", "2", "3", "4", "5", "7", "8", "9", "10"];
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
    const createOscillator = context.createOscillator;
    context.createOscillator = function () {
      const oscillator = createOscillator.call(this);
      const frequency = oscillator.frequency;
      const setFrequency = frequency.setValueAtTime.bind(frequency);
      const start = oscillator.start.bind(oscillator);
      let hz;
      frequency.setValueAtTime = (value, time) => {
        hz = value;
        return setFrequency(value, time);
      };
      oscillator.start = (time) => {
        start(time);
        window.notes.push({ hz, time, chord: key?.name, mode: patch.mode });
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
    simultaneous.set(note.time, (simultaneous.get(note.time) ?? 0) + 1);
  }
  assert.ok(Math.max(...simultaneous.values()) <= 3, label + "で同時に4音以上が始まりました。");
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
  } finally {
    await restored.close();
  }
  console.log("共有URL: つなぎ・基準値・楽譜の作り方が別ページで復元");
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
      console.log("プリセット " + id + ": " + notes.length + "音、和音内、エラー0件");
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
      const notes = (await playFor(page, 1400)).filter((note) => note.mode === mode);
      checkNotes(notes, mode);
    }
    await checkControls(page);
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
