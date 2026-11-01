import process from "node:process";
import console from "node:console";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import assert from "node:assert/strict";

// Run with the same pinned Playwright CLI installed by Visual Smoke. No second framework.
const cli = execFileSync("which", ["playwright"], { encoding: "utf8" }).trim();
const require = createRequire(resolve(dirname(cli), "../mac-smoke.cjs"));
const { chromium } = require("playwright");
const base = process.argv[2] ?? "http://127.0.0.1:4173";
const output = process.env.VISUAL_OUTPUT_DIR ?? "artifacts/visual-smoke";
await mkdir(output, { recursive: true });
let browser;
try {
  for (const [width, height] of [[1920,1080], [1440,900], [1366,768], [768,1024], [430,932], [390,844]]) {
    for (const theme of ["light", "dark"]) {
      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, hasTouch: width <= 430, isMobile: width <= 430, reducedMotion: "reduce" });
      let page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      async function activate(locator) {
        if (width <= 430) await locator.tap(); else await locator.click();
      }
      async function nextPage(route) {
        await page.close();
        page = await context.newPage();
        page.on("pageerror", (error) => errors.push(error.message));
        await page.goto(`${base}${route}`);
      }
      async function capture(name) {
        assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth), true, `${name}: horizontal overflow at ${width}`);
        const dialog = page.getByRole("dialog");
        await dialog.waitFor();
        // Dialogs are fixed to the viewport. Full-page capture of the long profile
        // editor changes Chromium's device metrics and drops touch emulation.
        // Keep the viewport, finish entry animations, then measure real hit areas.
        await page.screenshot({ path: `${output}/${name}-${width}x${height}-${theme}.png`, fullPage: false, animations: "disabled" });
        // All actual dialog controls must remain usable on coarse pointer devices.
        if (width <= 430) {
          for (const control of await dialog.locator("button, input, select").all()) {
            const box = await control.boundingBox();
            const diagnostic = await control.evaluate((element) => ({ coarse: globalThis.matchMedia("(hover: none) and (pointer: coarse)").matches, minHeight: globalThis.getComputedStyle(element).minHeight }));
            assert.ok(diagnostic.coarse && box && box.width >= 44 && box.height >= 44, `${name}: ${await control.textContent()} touch target ${JSON.stringify({ box, diagnostic })} below 44px`);
          }
        }
        assert.deepEqual(errors, []);
      }
      await page.goto(`${base}/gateway-devices`);
      await activate(page.getByRole("button", { name: "编辑 Test Device" }).filter({ visible: true }));
      await page.getByRole("combobox", { name: "接管设置" }).selectOption("true");
      await activate(page.getByRole("button", { name: "保存更改" }));
      await capture("gateway-confirm");
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await nextPage("/configuration");
      await page.getByRole("combobox", { name: "目标配置" }).selectOption("Backup.conf");
      await activate(page.getByRole("button", { name: "切换配置", exact: true }));
      await capture("profile-confirm");
      await nextPage("/");
      await activate(page.getByRole("button", { name: "关闭系统代理" }));
      await capture("mac-disable-confirm");
      await context.close();
      await browser.close();
      browser = undefined;
      console.log(`[mac-visual-smoke] ${width}x${height} ${theme}: three confirmation states passed`);
    }
  }
} finally { await browser?.close(); }
