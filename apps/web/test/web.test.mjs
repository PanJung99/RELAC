import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import { createServer as createViteServer } from "vite";

const require = createRequire(
  new URL("../../server/package.json", import.meta.url),
);
require("reflect-metadata");
const { Test } = require("@nestjs/testing");
const { configureApp } = require("./dist/configure-app");
const { AppModule } = require("./dist/app.module");
const { DATABASE_DIRECTORY } = require("./dist/database/database-directory");

test('built backend serves its bundled Web files without Vite', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'relac-bundle-'));
  let app;
  try {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE_DIRECTORY).useValue(directory).compile();
    app = module.createNestApplication({ logger: false });
    configureApp(app, { development: false });
    await app.listen(0, '127.0.0.1');
    const address = await app.getUrl();
    const response = await fetch(`${address}/web/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.ok(!html.includes('@vite/client'));
    const script = html.match(/src="([^"]+\.js)"/)[1];
    assert.equal((await fetch(`${address}${script}`)).status, 200);
    assert.equal((await fetch(`${address}/api/health`)).status, 200);
  } finally {
    if (app) await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test(
  "browser settings, character creation, microphone recording, voice reply and persistent history",
  { timeout: 60000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "relac-web-"));
    const wav = Buffer.alloc(44 + 32000 * 15);
    wav.write("RIFF");
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(16000, 24);
    wav.writeUInt32LE(32000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(wav.length - 44, 40);
    let inputSize = 0;
    let spoken;
    const reply = 'Nice to **“hear”** from [you](https://example.com)!';
    const provider = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      if (req.url === "/v1/audio/transcriptions") {
        inputSize = Buffer.concat(chunks).length;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ text: "He don't like coffee." }));
      } else if (req.url === "/v1/chat/completions") {
        res.setHeader("Content-Type", "text/event-stream");
        const part = (delta, finish_reason = null) => ({
          id: "test",
          object: "chat.completion.chunk",
          created: 1,
          model: "test",
          choices: [{ index: 0, delta, finish_reason }],
        });
        const coach = JSON.parse(Buffer.concat(chunks).toString()).messages[0].content.includes('"categories"');
        const answer = coach ? JSON.stringify({ issues: [{
          type: "grammar", category: "subject_verb_agreement", original: "He don't", replacement: "He doesn't",
          correctedSentence: "He doesn't like coffee.", explanation: "第三人称单数用 doesn't。"
        }] }) : reply;
        res.write(
          `data: ${JSON.stringify(part({ role: "assistant", content: answer.slice(0, 9) }))}\n\n`,
        );
        res.write(`data: ${JSON.stringify(part({ content: answer.slice(9) }))}\n\n`);
        res.write(`data: ${JSON.stringify(part({}, "stop"))}\n\n`);
        res.end("data: [DONE]\n\n");
      } else if (req.url === "/v1/audio/speech") {
        spoken = JSON.parse(Buffer.concat(chunks).toString()).input;
        res.setHeader("Content-Type", "audio/wav");
        res.end(wav);
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    let app, browser, vite;
    try {
      provider.listen(0, "127.0.0.1");
      await once(provider, "listening");
      vite = await createViteServer({
        server: {
          host: "127.0.0.1",
          port: 0,
          open: false,
          fs: { allow: [join(process.cwd(), '../..'), directory] },
        },
      });
      await vite.listen();
      const module = await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(DATABASE_DIRECTORY)
        .useValue(directory)
        .compile();
      app = module.createNestApplication({ logger: false });
      configureApp(app, {
        development: true,
        webDevUrl: `http://127.0.0.1:${vite.httpServer.address().port}`,
      });
      await app.listen(0, "127.0.0.1");
      const address = await app.getUrl();
      browser = await chromium.launch({
        channel: "chrome",
        headless: true,
        args: [
          "--use-fake-device-for-media-stream",
          "--use-fake-ui-for-media-stream",
        ],
      });
      const context = await browser.newContext({
        permissions: ["microphone"],
        viewport: { width: 1365, height: 900 },
      });
      const page = await context.newPage();
      const errors = [];
      const sockets = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("websocket", socket => sockets.push(socket.url()));
      await page.goto(`${address}/web/`);
      await page.getByRole("button", { name: "创建第一个角色" }).click();
      await page.getByLabel("角色名字").fill("Ada");
      await page
        .getByLabel("角色提示词")
        .fill("You are Ada, a warm conversation partner.");
      await page.getByRole("button", { name: "保存角色" }).click();
      await expect(
        page.getByRole("heading", { name: "和 Ada 聊一会儿" }),
      ).toBeVisible();
      const difficulty = page.getByLabel("对话难度");
      await expect(difficulty).toHaveValue("");
      await difficulty.selectOption("A2");
      await expect(difficulty).toHaveValue("A2");
      await page.getByRole("button", { name: "设置", exact: true }).click();
      for (const label of ["对话模型", "语音识别", "语音合成"]) {
        await page.getByRole("tab", { name: label }).click();
        await page
          .getByLabel("API 地址")
          .fill(`http://127.0.0.1:${provider.address().port}/v1`);
        await page.getByLabel("模型名称").fill("test");
        const windowInput = page.getByLabel("上下文窗口");
        if (label === "对话模型") {
          await expect(windowInput).toHaveValue("32768");
          await windowInput.fill("16384");
        } else await expect(windowInput).toHaveCount(0);
        await page.getByLabel("API Key").fill("test-secret");
        if (label === "语音合成")
          await page.getByLabel("声音名称").fill("test");
        await page.getByRole("button", { name: "保存设置" }).click();
        await expect(page.getByRole("status")).toHaveText("已保存");
      }
      await page.getByRole("tab", { name: "对话模型" }).click();
      await expect(page.getByLabel("上下文窗口")).toHaveValue("16384");
      await page.getByRole("button", { name: "关闭", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "点击开始说话" }),
      ).toBeEnabled();
      await mkdir("test-results", { recursive: true });
      await page.screenshot({
        path: "test-results/desktop.png",
        fullPage: true,
      });
      await page.getByRole("button", { name: "点击开始说话" }).click();
      await expect(
        page.getByRole("button", { name: "说完了，发送" }),
      ).toBeVisible();
      await page.waitForTimeout(800);
      await page.getByRole("button", { name: "说完了，发送" }).click();
      await expect(
        page.getByText("He don't like coffee.", { exact: true }),
      ).toBeVisible();
      await expect(page.locator(".message-bubble strong")).toHaveText("“hear”");
      await expect(page.getByRole("link", { name: "you", exact: true })).toHaveAttribute("href", "https://example.com");
      const playback = page.getByRole("button", { name: "播放角色回复" });
      if (await playback.isVisible()) await playback.click();
      await page.getByRole("button", { name: "停止播放", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "点击开始说话" }),
      ).toBeEnabled({ timeout: 10000 });
      assert.ok(inputSize > 300, "MediaRecorder audio reaches ASR");
      let history = await (
        await fetch(`${address}/api/conversations/1/messages`)
      ).json();
      assert.equal(history.at(-1).playbackStatus, "completed");
      assert.equal(history.at(-1).content, reply);
      assert.equal(spoken, 'Nice to “hear” from you!');
      await page.getByRole("button", { name: /口语教练.*1/ }).click();
      const panel = page.getByRole("complementary", { name: "口语建议" });
      await expect(panel).toContainText("语法纠错 · 主谓一致");
      await expect(panel).toContainText("He doesn't like coffee.");
      await page.keyboard.press("Escape");
      await expect(panel).not.toBeVisible();
      await page.reload();
      await expect(difficulty).toHaveValue("A2");
      await difficulty.selectOption("");
      await expect(difficulty).toHaveValue("");
      await expect(page.getByRole("button", { name: /口语教练.*1/ })).toBeVisible();
      await expect(page.locator(".message-bubble strong")).toHaveText("“hear”");
      await page.getByRole("button", { name: "切换到按住说话" }).click();
      const hold = page.locator(".hold-button");
      await page.keyboard.down("Space");
      await expect(hold).toHaveText("松开发送");
      await page.waitForTimeout(500);
      await page.keyboard.up("Space");
      await expect(page.locator(".message-bubble strong")).toHaveCount(2);
      await expect(page.locator(".voice-status")).toContainText("正在说话");
      await hold.hover();
      const box = await hold.boundingBox();
      await page.mouse.down();
      await expect(hold).toHaveText("松开发送");
      await page.mouse.move(box.x + 10, box.y - 90);
      await expect(hold).toHaveText("松开取消");
      await page.mouse.up();
      await expect(hold).toHaveText("按住说话");
      history = await (await fetch(`${address}/api/conversations/1/messages`)).json();
      assert.equal(history.length, 4);
      assert.equal(history.at(-1).playbackStatus, "completed");
      const conversations = await (
        await fetch(`${address}/api/conversations`)
      ).json();
      assert.equal(conversations.length, 1);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: /口语教练.*2/ }).click();
      await expect(panel).toBeInViewport();
      await expect(panel.locator("article")).toHaveCount(2);
      await panel.getByRole("button", { name: "收起口语建议" }).click();
      await page.screenshot({
        path: "test-results/mobile.png",
        fullPage: true,
      });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth,
        ),
        false,
      );
      const probe = join(directory, 'hmr-probe.js');
      const probeSource = value => `export const value = ${JSON.stringify(value)};
        window.relacHmrProbe = value;
        if (import.meta.hot) import.meta.hot.accept(mod => { window.relacHmrProbe = mod.value; });`;
      await writeFile(probe, probeSource('before'));
      await page.evaluate(async path => { await import(path); },
        `/web/@fs/${probe.replaceAll('\\', '/')}`);
      await expect.poll(() => page.evaluate(() => window.relacHmrProbe)).toBe('before');
      await writeFile(probe, probeSource('after'));
      await expect.poll(() => page.evaluate(() => window.relacHmrProbe)).toBe('after');
      assert.ok(sockets.some(url => new URL(url).pathname === '/web/hmr'));
      assert.ok(sockets.every(url => new URL(url).host === new URL(address).host),
        'All browser WebSocket connections use the backend origin');
      await page.goto('about:blank');
      await vite.close();
      vite = undefined;
      const unavailable = await fetch(`${address}/web/`);
      assert.ok(unavailable.status >= 500, 'Development never falls back to a stale build');
      assert.equal((await fetch(`${address}/api/health`)).status, 200);
      assert.deepEqual(errors, []);
    } finally {
      if (browser) await browser.close();
      if (vite) await vite.close();
      if (app) await app.close();
      await new Promise((resolve) => provider.close(resolve));
      await rm(directory, { recursive: true, force: true });
    }
  },
);
