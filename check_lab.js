"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const playwright = require("playwright");

const pitchClasses = { C: [0, 4, 7], F: [0, 5, 9], Am: [0, 4, 9], G: [2, 7, 11] };
const modes = [
  { name: "走査線", values: ["しきい値 128", "しきい値 144"], first: "up", second: "down" },
  { name: "ビットプレーン", values: ["ビット 7", "ビット 6"], first: "down", second: "up" },
  { name: "セル・オートマトン", values: ["ルール 30", "ルール 90"], first: "up", second: "down" }
];

async function prepare(page) {
  const url = pathToFileURL(path.join(__dirname, "lab.html"));
  url.searchParams.set("demo", "1");
  await page.goto(url.href);
  await page.evaluate(() => {
    window.notes = [];
    window.periodicWaves = 0;
    const setPeriodicWave = OscillatorNode.prototype.setPeriodicWave;
    OscillatorNode.prototype.setPeriodicWave = function (wave) {
      setPeriodicWave.call(this, wave);
      window.periodicWaves++;
    };
    const playTone = tone;
    tone = (midi, time, length, level, wave) => {
      window.notes.push({
        midi, time, length, chord: key.name, position: cues.at(-1).position,
        stutter: Boolean(stutterInput), mode, wave: Boolean(wave),
        beat: 60 / scene.bpm, gaze: scene.gaze
      });
      playTone(midi, time, length, level, wave);
    };
  });
  await page.getByRole("button", { name: "はじめる", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll("#score .playhead").length === 8);
}

async function checkStutter(page) {
  const bounds = await page.getByRole("button", { name: "メイン", exact: true }).boundingBox();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.waitForFunction(() => {
    const start = window.notes.findLast((note) => note.position === displayedStep && note.mode === mode && !note.stutter);
    return score[displayedStep]?.length && start && audio.currentTime - start.time < 0.06;
  });
  await page.mouse.down();
  await page.waitForFunction(() => window.notes.find((note) => note.stutter && note.mode === mode));
  await page.waitForTimeout(420);
  await page.mouse.up();

  const held = await page.evaluate(() => window.notes.filter((note) => note.stutter && note.mode === mode));
  const times = [...new Set(held.map((note) => note.time))];
  assert.ok(times.length >= 4, `スタッターの発音回数: ${times.length}`);
  assert.equal(new Set(held.map((note) => note.position)).size, 1);
  const first = held[0];
  const interval = times[1] - times[0];
  assert.ok(Math.abs(interval - first.beat / 8) < 0.02, `32分音符の間隔: ${interval}`);
  assert.equal(await page.locator("#stutter").getAttribute("aria-pressed"), "false");
}

async function checkMode(page, choice) {
  await page.getByRole("tab", { name: choice.name, exact: true }).click();
  await page.getByRole("button", { name: "シャッター", exact: true }).tap();
  assert.equal(await page.locator("#score-source").innerText(), "固定した楽譜");
  assert.equal(await page.locator("#score .cell").count(), 128);
  assert.ok(await page.locator("#score .cell.active:visible").count() > 0);

  const knob = page.locator("#knob");
  assert.equal(await knob.innerText(), choice.values[0]);
  await page.locator(`#${choice.first}`).click();
  assert.equal(await knob.innerText(), choice.values[1]);
  if (choice.first === "down") {
    assert.equal(await page.locator(".bit-ticks .selected").innerText(), "6");
    const rawScoreMatches = await page.evaluate(() =>
      cells.every((cell, i) => cell.classList.contains("active") === Boolean((photo.raw[i] >> 6) & 1))
    );
    assert.ok(rawScoreMatches);
  }
  await page.locator(`#${choice.second}`).click();
  assert.equal(await knob.innerText(), choice.values[0]);

  await checkStutter(page);
  await page.getByRole("button", { name: "サブ", exact: true }).click();
  assert.equal(await page.locator("#pause-action").innerText(), "再生");
  const stopped = await page.evaluate(() => window.notes.length);
  await page.waitForTimeout(450);
  const silence = await page.evaluate(() => ({ count: window.notes.length, gain: master.gain.value }));
  assert.deepEqual(silence, { count: stopped, gain: 0 });
  assert.equal(await page.locator("#score .playhead").count(), 0);

  const notes = await page.evaluate(() => window.notes.filter((note) => note.mode === mode));
  assert.ok(notes.some((note) => !note.stutter));
  const simultaneous = new Map();
  for (const note of notes) {
    assert.ok(pitchClasses[note.chord].includes(note.midi % 12), `${choice.name}: ${note.chord} に MIDI ${note.midi}`);
    simultaneous.set(note.time, (simultaneous.get(note.time) || 0) + 1);
  }
  assert.ok(Math.max(...simultaneous.values()) <= 3);
  const history = choice.name === "セル・オートマトン" ? await page.evaluate(() =>
    generations.map((row) => [...row])) : null;
  await page.getByRole("button", { name: "サブ", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("#pause-action").textContent === "停止");
  if (history) {
    await page.waitForFunction(() => displayedStep === 0);
    const next = await page.evaluate(() => generations.map((row) => [...row]));
    const previous = history.at(-1);
    const evolved = previous.map((cell, i) => {
      const index = 4 * previous[(i + 15) % 16] + 2 * cell + previous[(i + 1) % 16];
      return Number([1, 2, 3, 4].includes(index)); // Rule 30
    });
    assert.deepEqual(next, [...history, evolved].slice(-8));
  }
  console.log(`${choice.name}: 点灯、和音内の音高、同時3音以下、上・下、32分スタッター、停止中の発音0`);
}

async function check() {
  const browser = await playwright[process.env.PLAYWRIGHT_BROWSER || "webkit"].launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });
    const errors = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("pageerror", (error) => errors.push(error.message));

    await prepare(page);
    assert.equal(await page.locator("#tempo").innerText(), "90 BPM");
    await page.waitForFunction(() => Math.abs(parseInt(document.querySelector("#tempo").textContent, 10) - 60 / 0.55) < 6,
      undefined, { timeout: 8000 });
    const walkingTempo = parseInt(await page.locator("#tempo").innerText(), 10);
    assert.ok(walkingTempo >= 70 && walkingTempo <= 140);

    await page.getByRole("checkbox", { name: "景色の音色" }).check();
    await page.waitForFunction(() => window.periodicWaves > 0 && window.notes.some((note) => note.wave));
    await page.getByRole("checkbox", { name: "景色の音色" }).uncheck();
    const toggledAt = await page.evaluate(() => window.notes.length);
    await page.waitForFunction((index) => window.notes.slice(index).some((note) => !note.wave), toggledAt);
    console.log(`合成映像: 歩調 90 → ${walkingTempo} BPM、景色の音色で PeriodicWave を使用`);

    for (const choice of modes) await checkMode(page, choice);

    const shutter = await page.getByRole("button", { name: "シャッター", exact: true }).boundingBox();
    await page.mouse.move(shutter.x + shutter.width / 2, shutter.y + shutter.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(650);
    await page.mouse.up();
    assert.equal(await page.locator("#score-source").innerText(), "ライブ");
    await page.waitForFunction(() => document.querySelector("#gaze").textContent === "注視中", undefined, { timeout: 16000 });
    await page.waitForFunction(() => window.notes.some((note) => note.gaze && !note.stutter && note.length > note.beat / 4));
    await page.waitForFunction(() => document.querySelector("#tempo").textContent === "90 BPM", undefined, { timeout: 10000 });
    assert.deepEqual(errors, []);
    console.log("長押しでライブ、静止時に注視と90 BPMへの復帰、コンソールエラー0件");
  } finally {
    await browser.close();
  }
}

check().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
