// dsh-science 「题外话」（Aside）单元测试 —— 宿主引擎 + 客户端 bundle/源码契约
//
// 覆盖：
//   1. 宿主：create → poll → list → ask → update → delete/clear，sidecar 落盘与损坏备份；
//      上限/校验错误、HTTP 路由来源校验（405/403/404）。
//   2. 客户端：bundle 可加载、_asideTest 纯函数；aside.js/aside-tree.js 注册三个 UI seat
//      （turnTail 便签 / shell.overlay 选区浮标 / composer.dock 入口）且无 DOM 时 apply 静默。
// 全部 headless、零依赖。用法：node test/aside.test.mjs

import { mkdtemp, rm, writeFile, mkdir, readdir, readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import vm from "node:vm";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.join(here, "..");

let passed = 0;
let failures = 0;
function ok(name, cond, extra = "") {
  if (cond) {
    passed += 1;
    console.log(`  ✔ ${name}${extra ? " — " + extra : ""}`);
  } else {
    failures += 1;
    console.error(`  ✗ ${name}${extra ? " — " + extra : ""}`);
  }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── 宿主引擎测试 ──────────────────────────────────────────────────────────

const { apply, _test, name, inject } = await import(path.join(pkg, "engines", "aside.mjs"));

function createCtx(llmStream) {
  const routes = [];
  const disposers = [];
  const ctx = {
    get(service) {
      if (service === "webServer") {
        return {
          register(definition) {
            routes.push(definition);
            return () => {};
          },
        };
      }
      if (service === "llm") return { stream: llmStream };
      if (service === "agentDefaultModel") {
        return { currentSelection: () => ({ provider: "test-provider", model: "test-model" }) };
      }
      return undefined;
    },
    on(event, fn) {
      if (event === "dispose") disposers.push(fn);
    },
  };
  return { ctx, routes, disposers };
}

function fakeStream(chunks = ["批次效应是不同批次引入的系统偏差。", "它会让不同批次的样本不能直接比较。"]) {
  return async function* stream() {
    for (const text of chunks) {
      yield { type: "text-delta", text };
      await sleep(3);
    }
    yield { type: "finish", kind: "stop" };
  };
}

async function waitDone(app, roundId) {
  let polled = { state: "thinking" };
  for (let i = 0; i < 300; i += 1) {
    polled = app.handlers.poll({ roundId });
    if (polled.state !== "thinking") return polled;
    await sleep(10);
  }
  return polled;
}

function callRoute(route, method, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = headers.__method || "POST";
    req.url = "/dsh-science/aside/" + method;
    req.headers = { host: "127.0.0.1:4321", ...headers };
    delete req.headers.__method;
    req.destroy = () => {};
    const res = {
      statusCode: 0,
      writeHead(code) {
        this.statusCode = code;
      },
      end(payload) {
        try {
          resolve({ status: this.statusCode, body: JSON.parse(payload) });
        } catch (error) {
          reject(error);
        }
      },
    };
    try {
      route.handler(req, res);
    } catch (error) {
      reject(error);
      return;
    }
    if (body !== undefined) req.emit("data", JSON.stringify(body));
    req.emit("end");
  });
}

async function main() {
  const home = await mkdtemp(path.join(os.tmpdir(), "dsh-aside-test-"));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    console.log("\n== 1. 宿主契约与配置 ==");
    ok("name = science-aside", name === "science-aside");
    ok("inject 含 webServer", Array.isArray(inject) && inject.includes("webServer"));
    const defaults = _test.resolveConfig({});
    ok("默认配置：50 线程 / 10 轮 / 8000 tokens", defaults.maxThreads === 50 && defaults.maxRounds === 10 && defaults.maxAnswerTokens === 8000);
    ok("默认 sidecar 目录在 $DSH_HOME/dsh-science/aside", defaults.stateDir === path.join(home, "dsh-science", "aside"), defaults.stateDir);

    const { ctx, routes } = createCtx(fakeStream());
    const app = apply(ctx, { maxThreadsPerSession: 1, maxRoundsPerThread: 2, timeoutMs: 5000 });
    ok("注册前缀路由 /dsh-science/aside", routes.length === 1 && routes[0].kind === "prefix" && routes[0].path === "/dsh-science/aside");

    const sessionA = "session-aside-a";
    console.log("\n== 2. 创建 → 轮询 → 落盘 ==");
    const created = await app.handlers.create({
      sessionId: sessionA,
      keep: true,
      anchor: { turn: "4", turnPreview: "batch effect 是什么？" },
      quote: { text: "batch effect", context: "……批次效应……" },
      question: "batch effect 是什么？",
    });
    ok("create 返回 thread + roundId", Boolean(created.thread?.id) && Boolean(created.roundId));
    ok("首轮初始为 thinking", created.thread.rounds[0].state === "thinking");
    let polled;
    for (let i = 0; i < 200; i += 1) {
      polled = app.handlers.poll({ roundId: created.roundId });
      if (polled.state !== "thinking") break;
      await sleep(10);
    }
    ok("poll 最终 done 且带答案", polled.state === "done" && polled.text.includes("批次效应"), polled.state + " / " + String(polled.text).slice(0, 20));
    const listed = await app.handlers.list({ sessionId: sessionA });
    ok("list 返回 1 条线程、答案已落盘", listed.threads.length === 1 && listed.threads[0].rounds[0].state === "done" && listed.threads[0].rounds[0].answer.length > 0);
    const file = path.join(home, "dsh-science", "aside", encodeURIComponent(sessionA) + ".json");
    ok("sidecar 文件存在且为 schema 1", existsSync(file));
    const rawDoc = JSON.parse(readFileSync(file, "utf8"));
    ok("sidecar schema = 1 且含线程", rawDoc.schema === 1 && rawDoc.threads.length === 1);

    console.log("\n== 3. 追问 / 锚点回填 / 上限 ==");
    const asked = await app.handlers.ask({ sessionId: sessionA, threadId: created.thread.id, question: "那 ComBat 怎么选参数？" });
    let askedPoll;
    for (let i = 0; i < 200; i += 1) {
      askedPoll = app.handlers.poll({ roundId: asked.roundId });
      if (askedPoll.state !== "thinking") break;
      await sleep(10);
    }
    ok("追问轮完成", askedPoll.state === "done" && askedPoll.text.length > 0);
    const afterAsk = await app.handlers.list({ sessionId: sessionA });
    ok("线程共 2 轮", afterAsk.threads[0].rounds.length === 2);

    // 追问轮必须给历史 assistant 消息补 source：dsh-llm 的 LlmRuntime.forAdapter()
    // 对 assistant 消息直接读 message.source.replayState（不做空值保护），裸
    // {role:"assistant", content} 会抛 TypeError 并被包成「模型调用失败（UNKNOWN）」。
    // 首轮没有历史 assistant，所以只有追问轮会坏 —— 这里按 forAdapter 的读法回放一遍。
    const seenRequests = [];
    const recCtx = createCtx(async function* recording(options) {
      seenRequests.push(options);
      yield { type: "text-delta", text: "回放" };
      yield { type: "finish", kind: "stop" };
    });
    const recApp = apply(recCtx.ctx, {});
    const recSession = "session-aside-source";
    const recCreated = await recApp.handlers.create({
      sessionId: recSession,
      anchor: { turn: "1" },
      quote: { text: "PPO" },
      question: "什么是 PPO",
    });
    await waitDone(recApp, recCreated.roundId);
    const recAsked = await recApp.handlers.ask({ sessionId: recSession, threadId: recCreated.thread.id, question: "RLHF 又是什么概念" });
    await waitDone(recApp, recAsked.roundId);
    const askMessages = (seenRequests[1] || {}).messages || [];
    const assistantMessages = askMessages.filter((m) => m.role === "assistant");
    let sourceCrash = null;
    try {
      for (const message of assistantMessages) if (message.source.replayState === undefined) continue;
    } catch (error) {
      sourceCrash = error;
    }
    ok(
      "追问轮 assistant 消息带 source（forAdapter 读 source.replayState 不崩）",
      assistantMessages.length === 1 && !sourceCrash,
      sourceCrash ? String(sourceCrash) : `${assistantMessages.length} 条 assistant`,
    );
    ok(
      "assistant.source 为 model + provider/model",
      assistantMessages.length === 1 &&
        assistantMessages[0].source?.kind === "model" &&
        assistantMessages[0].source.provider === "test-provider" &&
        assistantMessages[0].source.model === "test-model",
      JSON.stringify(assistantMessages[0]?.source),
    );
    ok("assistant 不伪造 replayState（走纯文本投影）", assistantMessages.every((m) => m.source && !("replayState" in m.source)));
    const updated = await app.handlers.update({ sessionId: sessionA, threadId: created.thread.id, anchorSeq: 128 });
    ok("update 回填 anchorSeq", updated.thread.anchor.seq === 128);
    let limitError = null;
    try {
      await app.handlers.create({
        sessionId: sessionA,
        anchor: { turn: "5" },
        quote: { text: "x" },
        question: "再来一条",
      });
    } catch (error) {
      limitError = error;
    }
    ok("线程数上限生效", limitError && String(limitError.code).includes("aside/limit"), limitError ? limitError.code : "no error");
    let roundLimit = null;
    try {
      await app.handlers.ask({ sessionId: sessionA, threadId: created.thread.id, question: "第三轮" });
    } catch (error) {
      roundLimit = error;
    }
    ok("轮次上限生效", roundLimit && String(roundLimit.code).includes("aside/limit"), roundLimit ? roundLimit.code : "no error");

    console.log("\n== 4. summary / 删除 / clear / 校验 ==");
    const summary = await app.handlers.summary();
    ok("summary 返回有线程的会话", summary.some((row) => row.sessionId === sessionA && row.threads === 1));
    await app.handlers.delete({ sessionId: sessionA, threadId: created.thread.id });
    ok("delete 后 list 为空", (await app.handlers.list({ sessionId: sessionA })).threads.length === 0);
    await app.handlers.ask({ sessionId: "session-aside-b", threadId: "missing", question: "x" }).catch(() => {});
    const sessionB = "session-aside-b";
    const createdB = await app.handlers.create({
      sessionId: sessionB,
      anchor: { turn: "1" },
      quote: { text: "SNP" },
      question: "SNP 是什么？",
    });
    await app.handlers.clear({ sessionId: sessionB });
    ok("clear 后文件删除且 list 为空", (await app.handlers.list({ sessionId: sessionB })).threads.length === 0);
    ok("clear 后 summary 不含该会话", !(await app.handlers.summary()).some((row) => row.sessionId === sessionB));
    let badQuote = null;
    try {
      await app.handlers.create({ sessionId: sessionB, anchor: { turn: "1" }, quote: { text: "x".repeat(5000) }, question: "q" });
    } catch (error) {
      badQuote = error;
    }
    ok("超长问题/引用被拒绝", badQuote && String(badQuote.code).startsWith("aside/"), badQuote ? badQuote.code : "no error");
    void createdB;

    console.log("\n== 5. 生命周期：默认临时 / keep 落盘 ==");
    const tempSession = "session-aside-temp";
    const temp = await app.handlers.create({
      sessionId: tempSession,
      anchor: { turn: "1" },
      quote: { text: "临时" },
      question: "临时题外话",
    });
    const tempFile = path.join(home, "dsh-science", "aside", encodeURIComponent(tempSession) + ".json");
    ok("默认 create 为 ephemeral", temp.thread.lifecycle === "ephemeral");
    ok("ephemeral 不写 sidecar", !existsSync(tempFile));
    ok("ephemeral 仍在 list/summary 中", (await app.handlers.list({ sessionId: tempSession })).threads.length === 1 && (await app.handlers.summary()).some((row) => row.sessionId === tempSession));
    await app.handlers.keep({ sessionId: tempSession, threadId: temp.thread.id });
    ok("keep 后变为 kept 并落盘", existsSync(tempFile));
    const keptDoc = JSON.parse(readFileSync(tempFile, "utf8"));
    ok("sidecar 只包含 kept 线程", keptDoc.threads.length === 1 && keptDoc.threads[0].lifecycle === "kept");

    console.log("\n== 6. 损坏文件备份 ==");
    const corruptSession = "session-aside-corrupt";
    const corruptFile = path.join(home, "dsh-science", "aside", encodeURIComponent(corruptSession) + ".json");
    await mkdir(path.dirname(corruptFile), { recursive: true });
    await writeFile(corruptFile, "{ not json", "utf8");
    const corrupted = await app.handlers.list({ sessionId: corruptSession });
    ok("损坏 sidecar 读为空而非抛错", Array.isArray(corrupted.threads) && corrupted.threads.length === 0);
    const entries = await readdir(path.dirname(corruptFile));
    ok("损坏文件被重命名为 .corrupt-*.json", entries.some((entry) => entry.includes(".corrupt-")), entries.join(","));

    console.log("\n== 7. HTTP 路由围栏 ==");
    const route = routes[0];
    const getResponse = await callRoute(route, "list", undefined, { __method: "GET" });
    ok("GET → 405", getResponse.status === 405);
    const crossSite = await callRoute(route, "list", { sessionId: sessionA }, { "sec-fetch-site": "cross-site" });
    ok("跨站来源 → 403", crossSite.status === 403);
    const unknown = await callRoute(route, "nope", {});
    ok("未知方法 → 404", unknown.status === 404 && unknown.body.ok === false);
    const okRoute = await callRoute(route, "config", undefined);
    ok("config → 200 + 有效模型/上限", okRoute.status === 200 && okRoute.body.ok === true && okRoute.body.value.model?.provider === "test-provider");

    console.log("\n== 8. dispose 中止在途生成 ==");
    let streamAborted = false;
    const slowCtx = createCtx(async function* slow(options) {
      try {
        yield { type: "text-delta", text: "slow" };
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 500);
          options?.signal?.addEventListener?.(
            "abort",
            () => {
              clearTimeout(timer);
              reject(new Error("aborted"));
            },
            { once: true },
          );
        });
        yield { type: "text-delta", text: " done" };
      } finally {
        if (options?.signal?.aborted) streamAborted = true;
      }
    });
    const slowApp = apply(slowCtx.ctx, {});
    const slow = await slowApp.handlers.create({
      sessionId: "session-aside-slow",
      anchor: { turn: "1" },
      quote: { text: "x" },
      question: "慢一点",
    });
    await sleep(30);
    slowApp.dispose();
    await sleep(30);
    ok("dispose 后 inflight 被中止（后续 poll 不返回 thinking）", streamAborted || slowApp.handlers.poll({ roundId: slow.roundId }).state !== "thinking");

    console.log("\n== 8b. 旁路调用：网关会话头 + finish 失败可见 ==");
    // 1) 每轮都带 sessionId：pi-ai 只在 options.sessionId 存在时写 x-opencode-session，
    //    opencode-go 缺这个头会直接 HTTP 400 MissingSessionID（题外话曾因此全部空回答）。
    const seenSessionIds = [];
    const headedCtx = createCtx(async function* headed(options) {
      seenSessionIds.push(options?.sessionId);
      yield { type: "text-delta", text: "ok" };
      yield { type: "finish", reason: { kind: "stop" } };
    });
    const headedApp = apply(headedCtx.ctx, {});
    const headedThread = await headedApp.handlers.create({
      sessionId: "session-aside-headed",
      anchor: { turn: "1" },
      quote: { text: "argmax" },
      question: "argmax 口径是什么？",
    });
    await waitDone(headedApp, headedThread.roundId);
    const headedAsk = await headedApp.handlers.ask({
      sessionId: "session-aside-headed",
      threadId: headedThread.thread.id,
      question: "再解释一下",
    });
    await waitDone(headedApp, headedAsk.roundId);
    ok(
      "llm.stream 每轮都带非空 sessionId",
      seenSessionIds.length === 2 && seenSessionIds.every((id) => typeof id === "string" && id.length > 0),
      JSON.stringify(seenSessionIds),
    );
    ok("同一线程的追问复用同一伪 sessionId", seenSessionIds[0] === seenSessionIds[1]);
    ok("伪 sessionId 不冒用主对话 sessionId", seenSessionIds[0] !== "session-aside-headed");

    // 2) finish.reason.kind = "error" 必须把 provider 的真实原因透出，而不是「模型没有返回内容」。
    const failingCtx = createCtx(async function* failing() {
      yield {
        type: "finish",
        reason: {
          kind: "error",
          failure: { code: "PROVIDER_HTTP_400", message: "MissingSessionID: request is missing x-opencode-session" },
        },
      };
    });
    const failingApp = apply(failingCtx.ctx, {});
    const failingThread = await failingApp.handlers.create({
      sessionId: "session-aside-failure",
      anchor: { turn: "1" },
      quote: { text: "x" },
      question: "q",
    });
    const failedPoll = await waitDone(failingApp, failingThread.roundId);
    ok(
      "finish error → state=error 且带真实原因",
      failedPoll.state === "error" && failedPoll.error.includes("PROVIDER_HTTP_400") && failedPoll.error.includes("MissingSessionID"),
      String(failedPoll.error),
    );
    ok("不再显示误导性的「模型没有返回内容」", !failedPoll.error.includes("模型没有返回内容"));

    // 3) 只有思考、被 max-tokens 截断时要提示 token 预算，而不是笼统空回答。
    const truncCtx = createCtx(async function* truncating() {
      yield { type: "reasoning-delta", text: "思考".repeat(20) };
      yield { type: "finish", reason: { kind: "max-tokens" } };
    });
    const truncApp = apply(truncCtx.ctx, { maxAnswerTokens: 256 });
    const truncThread = await truncApp.handlers.create({
      sessionId: "session-aside-trunc",
      anchor: { turn: "1" },
      quote: { text: "x" },
      question: "q",
    });
    const truncPoll = await waitDone(truncApp, truncThread.roundId);
    ok(
      "max-tokens 截断 → 提示 maxAnswerTokens 预算",
      truncPoll.state === "error" && truncPoll.error.includes("maxTokens=256") && truncPoll.error.includes("思考已占满"),
      String(truncPoll.error),
    );

    // 4) 选择器里的推理等级只在目标模型声明支持时才转发（否则宿主 UNSUPPORTED_REASONING_EFFORT 硬失败）。
    const effortCtx = createCtx(async function* effort(options) {
      yield { type: "text-delta", text: `effort=${options?.reasoningEffort ?? "none"}` };
      yield { type: "finish", reason: { kind: "stop" } };
    });
    const plainLlm = effortCtx.ctx.get("llm");
    effortCtx.ctx.get = (service) => (service === "llm" ? plainLlm : service === "agentDefaultModel" ? { currentSelection: () => ({ provider: "p", model: "m", reasoningEffort: "high" }) } : service === "webServer" ? undefined : undefined);
    const unsupportedApp = apply(effortCtx.ctx, { model: { provider: "p", model: "m", reasoningEffort: "high" } });
    const unsupportedThread = await unsupportedApp.handlers.create({
      sessionId: "session-aside-effort-a",
      anchor: { turn: "1" },
      quote: { text: "x" },
      question: "q",
    });
    const unsupportedPoll = await waitDone(unsupportedApp, unsupportedThread.roundId);
    ok("模型未声明支持 → 丢弃 reasoningEffort", unsupportedPoll.state === "done" && unsupportedPoll.text === "effort=none", String(unsupportedPoll.text));

    const supportingCtx = createCtx(async function* supporting(options) {
      yield { type: "text-delta", text: `effort=${options?.reasoningEffort ?? "none"}` };
      yield { type: "finish", reason: { kind: "stop" } };
    });
    const supportingLlm = {
      stream: supportingCtx.ctx.get("llm").stream,
      resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: "low" }, { id: "high" }] } }),
    };
    supportingCtx.ctx.get = (service) => (service === "llm" ? supportingLlm : service === "webServer" ? undefined : undefined);
    const supportedApp = apply(supportingCtx.ctx, { model: { provider: "p", model: "m", reasoningEffort: "high" } });
    const supportedThread = await supportedApp.handlers.create({
      sessionId: "session-aside-effort-b",
      anchor: { turn: "1" },
      quote: { text: "x" },
      question: "q",
    });
    const supportedPoll = await waitDone(supportedApp, supportedThread.roundId);
    ok("模型声明支持 → 原样转发 reasoningEffort", supportedPoll.state === "done" && supportedPoll.text === "effort=high", String(supportedPoll.text));

  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }

  // ── 客户端 bundle + 源码注册测试 ──────────────────────────────────────

  console.log("\n== 9. client bundle 契约 ==");
  const bundlePath = path.join(pkg, "client", "remote-hosts-ui", "lib", "client.js");
  const bundle = readFileSync(bundlePath, "utf8");
  let loaded = null;
  const sandbox = {
    window: { __ModuleLoader__: { load: (mod) => { loaded = mod; } } },
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    fetch: async () => ({ status: 200, json: async () => ({ ok: true }) }),
    navigator: { platform: "darwin" },
  };
  vm.createContext(sandbox);
  let loadError = null;
  try {
    vm.runInContext(bundle, sandbox, { filename: "dsh-science-client.js" });
  } catch (error) {
    loadError = error;
  }
  ok("bundle 可执行", loadError === null && loaded && typeof loaded.factory === "function", loadError ? String(loadError) : "");
  const reactStub = {
    createElement: () => ({}),
    useState: (init) => [typeof init === "function" ? init() : init, () => {}],
    useEffect: () => {},
    useMemo: (factory) => factory(),
    useCallback: (fn) => fn,
    useRef: (value) => ({ current: value }),
    useSyncExternalStore: () => 0,
  };
  const plugin = loaded.factory((name) => (name === "react" ? reactStub : undefined));
  ok("plugin 暴露 _asideTest", plugin?._asideTest && typeof plugin._asideTest.asGroupByTurn === "function");
  const t = plugin._asideTest;
  ok("asPreview 折叠空白并截断", t.asPreview("  a\n\n b  ", 10) === "a b");
  ok("asEscapeHtml 转义 < > & \" '", t.asEscapeHtml(`<a>&"'`) === "&lt;a&gt;&amp;&quot;&#39;");
  ok("asClamp 夹取", t.asClamp(120, 10, 100) === 100 && t.asClamp("bad", 10, 100) === 10);
  ok("asTurnId 兼容 TurnLocation 对象与标量", t.asTurnId({ turn: 4, steps: [] }) === "4" && t.asTurnId("9") === "9");
  const grouped = t.asGroupByTurn([
    { id: "t2", anchor: { turn: "9" }, rounds: [] },
    { id: "t1", anchor: { turn: "4" }, rounds: [] },
    { id: "t3", anchor: { turn: "4" }, rounds: [] },
  ]);
  ok("asGroupByTurn 按 turn 升序分组", grouped.length === 2 && grouped[0].turn === "4" && grouped[0].threads.length === 2 && grouped[1].turn === "9");
  const normalized = t.asNormalizeThread({ id: "x", anchor: { turn: 3, seq: 7 }, rounds: [{ id: "r", question: "q", state: "done", answer: "a" }] });
  ok("asNormalizeThread 归一化 anchor/rounds", normalized.anchor.turn === "3" && normalized.anchor.seq === 7 && normalized.rounds[0].state === "done");

  console.log("\n== 10. 便签归属（TurnLocation 回归）==");
  const threads = [
    { id: "a", anchor: { turn: "4" }, rounds: [] },
    { id: "b", anchor: { turn: 9 }, rounds: [] },
    { id: "c", anchor: { turn: "4" }, rounds: [] },
  ];
  const turnObj = { turn: 4, steps: [], status: "closed" };
  const matched = t.asThreadsForTurn(threads, turnObj);
  ok("TurnLocation 对象按 turn.turn 命中便签", matched.length === 2 && matched.map((x) => x.id).join(",") === "a,c", matched.map((x) => x.id).join(","));
  ok("标量 turn 同样命中", t.asThreadsForTurn(threads, "4").length === 2);
  ok("无匹配返回空、空输入安全", t.asThreadsForTurn(threads, { turn: 7 }).length === 0 && t.asThreadsForTurn(undefined, turnObj).length === 0);
  ok("asTurnId 兼容对象/标量/缺省", t.asTurnId({ turn: 4 }) === "4" && t.asTurnId(9) === "9" && t.asTurnId(undefined) === "");

  console.log("\n== 11. 源码注册四个 UI seat（DOM stub）==");
  const asideSrc = readFileSync(path.join(pkg, "client", "remote-hosts-ui", "src", "aside.js"), "utf8");
  const treeSrc = readFileSync(path.join(pkg, "client", "remote-hosts-ui", "src", "aside-tree.js"), "utf8");
  const panelSrc = readFileSync(path.join(pkg, "client", "remote-hosts-ui", "src", "aside-panel.js"), "utf8");
  const registered = [];
  const effects = [];
  const fakeSlots = {
    inject(name, callback) {
      const disposer = callback();
      if (typeof disposer === "function") registered.push({ name, disposer });
    },
    register(definition) {
      registered.push(definition);
      return () => {};
    },
  };
  const styleNode = () => ({
    dataset: {},
    setAttribute() {},
    appendChild() {},
    addEventListener() {},
    classList: { add() {}, remove() {} },
    style: {},
    textContent: "",
  });
  const documentStub = {
    head: { appendChild() {} },
    body: {},
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => styleNode(),
    addEventListener() {},
    removeEventListener() {},
  };
  const clientSandbox = {
    React: reactStub,
    h: () => ({}),
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    fetch: async () => ({ json: async () => ({ ok: true, value: { sessions: [], threads: [] } }) }),
    navigator: { clipboard: { writeText: async () => {} } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: documentStub,
    window: { getSelection: () => null, innerWidth: 1200, innerHeight: 800, setTimeout, addEventListener() {} },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (fn) => { fn(); return 0; },
    CSS: { escape: (value) => String(value) },
  };
  clientSandbox.globalThis = clientSandbox;
  vm.createContext(clientSandbox);
  const source = `${asideSrc}\n${treeSrc}\n${panelSrc}\n;globalThis.__applyAside = applyAside; globalThis.__applyAsideTree = applyAsideTree; globalThis.__applyAsidePanel = applyAsidePanel; globalThis.__asTest = asTest;\n`;
  let sourceError = null;
  try {
    vm.runInContext(source, clientSandbox, { filename: "aside-src.js" });
  } catch (error) {
    sourceError = error;
  }
  ok("aside 源码可在 DOM stub 下执行", sourceError === null, sourceError ? String(sourceError) : "");
  const ctx = {
    get(service) {
      if (service === "slots") return fakeSlots;
      if (service === "sessions") return { binding: () => undefined };
      if (service === "uiWorkspace") return {};
      return undefined;
    },
    effect(fn) {
      const disposer = fn();
      effects.push(disposer);
    },
  };
  if (sourceError === null) {
    clientSandbox.__applyAside(ctx);
    clientSandbox.__applyAsideTree(ctx);
    clientSandbox.__applyAsidePanel(ctx);
  }
  // summary 端点两种形状（数组 / {sessions}）都要吃
  const asT = clientSandbox.__asTest;
  ok("asSummaryRows 接受数组", asT.asSummaryRows([{ sessionId: "s1", threads: 2 }]).length === 1);
  ok("asSummaryRows 接受 {sessions}", asT.asSummaryRows({ sessions: [{ sessionId: "s2", threads: 1 }] })[0].sessionId === "s2");
  ok("asSummaryRows 拒绝非法输入", asT.asSummaryRows(null).length === 0 && asT.asSummaryRows({}).length === 0);

  // 左栏行收集：可见的置顶/最近/原生行都成为挂树点；不可见行跳过
  const fakeRow = (attrs, classes, visible) => ({
    getAttribute: (name) => (attrs[name] === undefined ? null : attrs[name]),
    classList: { contains: (name) => classes.includes(name) },
    getClientRects: () => (visible ? [{}] : []),
  });
  const nativeHidden = fakeRow({ "data-row-key": "session:s1" }, [], false);
  const nativeVisible = fakeRow({ "data-row-key": "session:s3" }, [], true);
  const pinnedS1 = fakeRow({ "data-dshsci-session": "s1" }, ["dshsci-pinned-session"], true);
  const recentS1 = fakeRow({ "data-dshsci-session": "s1" }, ["dshsci-recent-row"], true);
  const recentS2 = fakeRow({ "data-dshsci-session": "s2" }, ["dshsci-recent-row"], true);
  const originalQuery = clientSandbox.document.querySelectorAll;
  clientSandbox.document.querySelectorAll = (selector) =>
    String(selector).includes("data-row-key")
      ? [nativeHidden, nativeVisible]
      : [pinnedS1, recentS1, recentS2];
  const occurrences = asT.asSessionOccurrences();
  clientSandbox.document.querySelectorAll = originalQuery;
  const s1Rows = occurrences.filter((item) => item.sessionId === "s1");
  ok(
    "侧栏树：置顶与最近行都成为挂树点，且跳过不可见原生行",
    s1Rows.length === 2 && s1Rows.some((item) => item.row === pinnedS1) && s1Rows.some((item) => item.row === recentS1),
  );
  ok(
    "侧栏树：可见原生行与仅最近行都能收集",
    occurrences.some((item) => item.row === nativeVisible) && occurrences.some((item) => item.row === recentS2),
  );

  const ids = registered.map((entry) => entry.id).filter(Boolean);
  ok("注册 turnTail 便签 seat", ids.includes("science-aside-turn-note"));
  ok("注册 shell.overlay 选区浮标", ids.includes("science-aside-overlay"));
  ok("注册回合操作行入口（与「在新对话中分支」同排）", ids.includes("science-aside-turn-action"));
  const turnDef = registered.find((entry) => entry.id === "science-aside-turn-note");
  ok("turnTail 使用 order 30 且带 inject", turnDef?.name === "conversation.chat.turnTail" && turnDef?.order === 30 && typeof turnDef?.inject === "function");
  const actionDef = registered.find((entry) => entry.id === "science-aside-turn-action");
  ok(
    "assistant-actions 使用 order 100 且带 inject",
    actionDef?.name === "conversation.chat.assistant-actions" && actionDef?.order === 100 && typeof actionDef?.inject === "function",
  );
  const appCtx = { get: () => undefined, effect: undefined, on: () => {} };
  let applyFailure = null;
  try {
    plugin.apply(appCtx);
  } catch (error) {
    applyFailure = error;
  }
  const rowToggle = registered.find((entry) => entry.id === "science-aside-row-toggle");
  ok(
    "注册 Session 行 leading caret（题外话展开开关）",
    rowToggle?.name === "sidebar.session.row.leading" && rowToggle?.order === 20,
  );
  const panelBody = registered.find((entry) => entry.name === "sidebar.right.pane.tab" && entry.key === "science-aside-panel");
  ok("注册右侧栏题外话面板 body", Boolean(panelBody));
  ok("注册会话行菜单「题外话 / 旁支」", registered.some((entry) => entry.id === "science-aside-menu"));
  ok("无 DOM / 无 slots 时 plugin.apply 静默返回", applyFailure === null, applyFailure ? String(applyFailure) : "");
}

main()
  .then(() => {
    console.log(`\n通过 ${passed}，失败 ${failures}`);
    if (failures > 0) process.exit(1);
  })
  .catch((error) => {
    console.error("测试异常：", error);
    process.exit(1);
  });
