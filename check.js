"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

async function check() {
  let playwright;
  try {
    playwright = require("playwright");
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    console.log("skip: require('playwright') を読み込めません");
    return;
  }

  const browser = await playwright[process.env.PLAYWRIGHT_BROWSER || "chromium"].launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });
    const errors = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("pageerror", (error) => errors.push(error.message));

    const url = pathToFileURL(path.join(__dirname, "index.html"));
    url.searchParams.set("demo", "1");
    await page.goto(url.href);
    await page.getByRole("button", { name: "はじめる", exact: true }).click();
    await page.waitForTimeout(3000);
    assert.match(await page.locator("#key").innerText(), /^(C|F|Am|G)（/);
    assert.deepEqual(errors, []);

    const shutter = page.getByRole("button", { name: "シャッター", exact: true });
    await shutter.click();
    await shutter.click();
    const rows = page.locator("#parts li:visible");
    assert.equal(await rows.count(), 2);
    assert.deepEqual(errors, []);
    console.log("demo ok: コンソールエラー0件、パート2件");

    await shutter.click();
    await shutter.click();
    await shutter.click();
    assert.equal(await rows.count(), 4);
    assert.match(await rows.first().innerText(), /パート 2/);
    await page.locator("#up").click();
    assert.match(await page.locator("#parts [aria-current=true]").innerText(), /パート 4/);
    await page.locator("#remove").click();
    assert.equal(await rows.count(), 3);
    await page.locator("#down").click();
    assert.match(await page.locator("#parts [aria-current=true]").innerText(), /パート 2/);
    await page.locator("#pause").click();
    assert.equal(await page.locator("#pause-action").innerText(), "音を再開");
    await page.locator("#pause").click();
    await page.getByText("音を止める", { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log("controls ok: 4パート上限、選択、削除、停止と再開");
  } finally {
    await browser.close();
  }
}

check().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
