import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const fixture = JSON.parse(readFileSync(0, "utf8"));
const profile = join(fixture.dir, "chrome-profile");
const chrome = spawn(
  fixture.chrome,
  [
    "--headless=new",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--no-first-run",
    "--window-size=2560,1280",
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    "about:blank",
  ],
  { stdio: "ignore" },
);

async function until(label, operation, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await operation();
    if (value) return value;
    await delay(100);
  }
  throw new Error(`等待超时 ${label}`);
}

const outstanding = new Map();
const submissions = new Map();
const droppedResponses = new Map();
const requests = new Map();
const requestDurations = new Map();
const requestBytes = new Map();
const revisionSignals = new Map();
const collectCollaborationTrace = process.env.TEST_CANVAS_COLLABORATION_TRACE === "1";
const collectOperationDOM = process.env.TEST_CANVAS_MIXED_OPERATION_DOM === "1";
let revisionBytes = 0;
let nextCommand = 0;
let pendingDrag;
let socket;

function command(method, params = {}, sessionId) {
  const id = ++nextCommand;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      outstanding.delete(id);
      reject(new Error(`Chrome 指令超时 ${method}`));
    }, 15_000);
    outstanding.set(id, (reply) => {
      clearTimeout(timer);
      if (reply.error) reject(new Error(`${method}: ${reply.error.message}`));
      else resolve(reply.result);
    });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
}

async function connectBrowser() {
  const endpoint = await until("Chrome 调试端口", async () => {
    const contents = await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
    const [port, path] = contents.trim().split("\n");
    return path && `ws://127.0.0.1:${port}${path}`;
  });
  socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  socket.addEventListener("message", ({ data }) => {
    const reply = JSON.parse(data);
    if (reply.method === "Network.requestWillBeSent") {
      recordSubmission(reply.sessionId, reply.params);
      trackCanvasRequest(reply.sessionId, reply.params);
      return;
    }
    if (reply.method === "Network.loadingFinished" || reply.method === "Network.loadingFailed") {
      finishCanvasRequest(reply.sessionId, reply.method, reply.params);
      return;
    }
    if (reply.method === "Network.webSocketFrameReceived") {
      const payload = reply.params.response.payloadData;
      if (payload.includes('"type":"canvas.collaboration"')) {
        revisionSignals.set(reply.sessionId, (revisionSignals.get(reply.sessionId) ?? 0) + 1);
        revisionBytes += Buffer.byteLength(payload);
      }
      return;
    }
    if (reply.method === "Fetch.requestPaused") {
      void dropCommittedResponse(reply.sessionId, reply.params);
      return;
    }
    const respond = outstanding.get(reply.id);
    outstanding.delete(reply.id);
    respond?.(reply);
  });
}

function recordSubmission(sessionId, { request, wallTime }) {
  if (request.method !== "POST" || !request.url.endsWith("/collaboration/ops") || !request.postData)
    return;
  const batch = JSON.parse(request.postData);
  if (batch.opId?.startsWith("dom-sample-")) submissions.set(batch.opId, { time: wallTime * 1000 });
  if (
    pendingDrag?.sessionId === sessionId &&
    batch.changes?.some(
      (change) => change.kind === "node" && change.id === "node-4" && change.fields?.position,
    )
  ) {
    pendingDrag.submitted ??= wallTime * 1000;
  }
  for (const change of batch.changes ?? []) {
    const title = change.fields?.["data.label"];
    if (typeof title === "string" && title.startsWith("网页 ") && !submissions.has(title)) {
      submissions.set(title, { time: wallTime * 1000, opId: batch.opId });
    }
  }
}

function trackCanvasRequest(sessionId, { requestId, request, timestamp }) {
  const path = new URL(request.url).pathname;
  if (request.method === "GET" && !path.endsWith("/collaboration/events")) return;
  if (request.method === "POST" && !path.endsWith("/collaboration/ops")) return;
  if (request.method !== "GET" && request.method !== "POST") return;
  requests.set(`${sessionId}/${requestId}`, { method: request.method, timestamp });
}

function finishCanvasRequest(sessionId, event, { requestId, timestamp, encodedDataLength }) {
  const key = `${sessionId}/${requestId}`;
  const start = requests.get(key);
  requests.delete(key);
  if (!start || event !== "Network.loadingFinished") return;
  if (!requestDurations.has(start.method)) requestDurations.set(start.method, []);
  requestDurations.get(start.method).push((timestamp - start.timestamp) * 1000);
  requestBytes.set(start.method, (requestBytes.get(start.method) ?? 0) + encodedDataLength);
}

async function evaluate(sessionId, expression) {
  const result = await command(
    "Runtime.evaluate",
    { expression, returnByValue: true, awaitPromise: true },
    sessionId,
  );
  if (result.exceptionDetails)
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}

const selector = (index) => `.react-flow__node[data-id="node-${index}"]`;

async function openCanvas(identity, index) {
  const { browserContextId } = await command("Target.createBrowserContext");
  const { targetId } = await command("Target.createTarget", {
    url: "about:blank",
    browserContextId,
  });
  const { sessionId } = await command("Target.attachToTarget", { targetId, flatten: true });
  await command(
    "Emulation.setDeviceMetricsOverride",
    { width: 2560, height: 1280, deviceScaleFactor: 1, mobile: false },
    sessionId,
  );
  await command("Page.enable", {}, sessionId);
  await command("Network.enable", {}, sessionId);
  await command(
    "Page.addScriptToEvaluateOnNewDocument",
    {
      source: `localStorage.setItem('video_design_token', ${JSON.stringify(identity.token)}); localStorage.setItem('video_design_role','user');
      ${collectCollaborationTrace ? "window.canvasMixedTrace = []; window.canvasCollaborationTrace = (event) => window.canvasMixedTrace.push(event);" : ""}`,
    },
    sessionId,
  );
  await command(
    "Page.navigate",
    { url: `${identity.base}/canvas/${fixture.code}/collaboration` },
    sessionId,
  );
  try {
    await until(
      `网页 ${index + 1} 的画布节点`,
      () => evaluate(sessionId, `!!document.querySelector(${JSON.stringify(selector(index))})`),
      15_000,
    );
  } catch (error) {
    const state = await evaluate(
      sessionId,
      `({path: location.pathname, text: document.body.innerText.slice(0,400), nodes: [...document.querySelectorAll('.react-flow__node')].slice(0,8).map(node=>node.dataset.id), xhr: performance.getEntriesByType('resource').filter(entry=>entry.name.includes('/api/')).slice(0,12).map(entry=>({path:new URL(entry.name).pathname,status:entry.responseStatus}))})`,
    );
    throw new Error(`${error.message} ${JSON.stringify(state)}`);
  }
  if (fixture.verifyMedia) {
    await until(`网页 ${index + 1} 解码受保护的画布素材`, () =>
      evaluate(
        sessionId,
        `Array.from(
      document.querySelectorAll('.react-flow__node img[src*="/canvas-media/"]'),
    ).some(image => image.complete && image.naturalWidth > 0)`,
      ),
    );
  }
  await evaluate(
    sessionId,
    `(() => {
    window.canvasMixedApplications = {};
    window.canvasMixedLocalFrames = {};
    window.canvasMixedLocalStarts = {};
    window.canvasMixedLocalEdit = null;
    const observer = new MutationObserver(() => {
      for (const index of [0, 1, 2, 3]) {
        const title = document.querySelector('.react-flow__node[data-id="node-' + index + '"] [title="双击重命名"]')?.textContent;
        if (title?.startsWith('网页 ')) window.canvasMixedApplications[title] ??= Date.now();
        const edit = window.canvasMixedLocalEdit;
        if (index === ${index} && edit && title === edit.title) {
          window.canvasMixedLocalEdit = null;
          requestAnimationFrame(() => {
            window.canvasMixedLocalFrames[edit.title] = performance.now() - edit.started;
          });
        }
      }
    });
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });
  })()`,
  );
  return { sessionId, index, edits: 0 };
}

async function renameNode(client) {
  const { sessionId, index } = client;
  const node = JSON.stringify(selector(index));
  await evaluate(
    sessionId,
    `document.querySelector(${node})?.querySelector('[title="双击重命名"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`,
  );
  const input = `${node}.concat(' input[aria-label="节点名称"]')`;
  const title = `网页 ${index + 1} 镜头 ${client.edits + 1}`;
  await until(`${title} 的名称输入`, () =>
    evaluate(sessionId, `!!document.querySelector(${input})`),
  );
  await evaluate(
    sessionId,
    `(() => {
    const input = document.querySelector(${input});
    input.focus();
    input.select();
  })()`,
  );
  await command("Input.insertText", { text: title }, sessionId);
  await evaluate(
    sessionId,
    `(() => {
    const input = document.querySelector(${input});
    if (!input || input !== document.activeElement || input.value !== ${JSON.stringify(title)}) {
      throw new Error(${JSON.stringify(title)} + ' 未进入当前名称输入框');
    }
    const started = performance.now();
    window.canvasMixedLocalEdit = { title: ${JSON.stringify(title)}, started };
    window.canvasMixedLocalStarts[${JSON.stringify(title)}] = performance.timeOrigin + started;
    input.blur();
  })()`,
  );
  try {
    await until(`${title} 显示在本地节点`, () =>
      evaluate(
        sessionId,
        `document.querySelector(${node})?.textContent.includes(${JSON.stringify(title)})`,
      ),
    );
  } catch (error) {
    const state = await evaluate(
      sessionId,
      `({
      title: document.querySelector(${node})?.querySelector('[title="双击重命名"]')?.textContent,
      input: document.querySelector(${input})?.value,
      focused: document.querySelector(${input}) === document.activeElement,
    })`,
    );
    throw new Error(
      `${error.message}，状态 ${JSON.stringify(state)}，已提交 ${submissions.has(title)}`,
      { cause: error },
    );
  }
  client.edits += 1;
  return title;
}

function observedTitles(client, labels) {
  const expression = `(() => {
    const content = (id) => document.querySelector('.react-flow__node[data-id="' + id + '"] [title="双击重命名"]')?.textContent;
    return Object.entries(${JSON.stringify(labels)}).every(([id, title]) => content(id) === title);
  })()`;
  return until(
    `网页 ${client.index + 1} 接收其他参与者的修改`,
    () => evaluate(client.sessionId, expression),
    20_000,
  );
}

function percentile(samples, fraction) {
  return Math.round(
    samples.toSorted((left, right) => left - right)[Math.ceil(samples.length * fraction) - 1],
  );
}

const operationKinds = ["prompt", "position", "edge", "batch"];

async function setupOperationDOM(clients) {
  const [writer, ...readers] = clients;
  const url = `/api/v1/canvas/${fixture.code}/collaboration`;
  const headers = {
    Authorization: `Bearer ${fixture.sessions[writer.index].token}`,
    "Content-Type": "application/json",
  };
  const state = await evaluate(
    writer.sessionId,
    `(async () => {
    const response = await fetch(${JSON.stringify(url + "?view=metadata")}, { headers: ${JSON.stringify(headers)} });
    const { data } = await response.json();
    return { epoch: data.epoch, revision: data.canvas.revision };
  })()`,
  );
  await Promise.all(
    readers.map(async ({ sessionId }) => {
      await evaluate(sessionId, `document.querySelector(${JSON.stringify(selector(4))}).click()`);
      await until("提示词接收端已打开节点", () =>
        evaluate(
          sessionId,
          `!!document.querySelector('[data-node-prompt][data-canvas-node="node-4"]')`,
        ),
      );
    }),
  );
  return {
    writer,
    readers,
    url,
    headers,
    ...state,
    rounds: 0,
    dragFrames: [],
    samples: new Map(operationKinds.map((kind) => [kind, []])),
  };
}

function operationDOMCase(state, kind, opId) {
  const nodes = [4, 5, 6];
  const nodeField = (index, name, value) => ({
    kind: "node",
    id: `node-${index}`,
    fields: { [name]: value },
  });
  const value = `协同测量 ${opId}`;
  switch (kind) {
    case "prompt":
      return {
        changes: [nodeField(4, "data.prompt", value)],
        matches: `document.querySelector('[data-node-prompt][data-canvas-node="node-4"]')?.textContent === ${JSON.stringify(value)}`,
      };
    case "edge": {
      const id = `link-${opId}`;
      const previous = state.previousEdge;
      state.previousEdge = id;
      const changes = [
        { kind: "edge", id, action: "create", value: { source: "node-6", target: "node-4" } },
      ];
      if (previous) changes.unshift({ kind: "edge", id: previous, action: "delete" });
      const removed = previous
        ? ` && !document.querySelector('[data-testid="rf__edge-${previous}"]')`
        : "";
      return {
        changes,
        matches: `!!document.querySelector('[data-testid="rf__edge-${id}"] .react-flow__edge-path')${removed}`,
      };
    }
    case "batch":
      return {
        changes: nodes.map((index) => nodeField(index, "data.label", value)),
        matches: `${JSON.stringify(nodes.map(selector))}.every(node => document.querySelector(node + ' [title="双击重命名"]')?.textContent === ${JSON.stringify(value)})`,
      };
  }
  throw new Error(`未知 DOM 验收操作 ${kind}`);
}

function watchOperationDOM(readers, matches) {
  return Promise.all(
    readers.map(({ sessionId }) =>
      evaluate(
        sessionId,
        `(() => {
    window.canvasOperationDisplayedAt = null;
    window.canvasOperationObserver?.disconnect();
    const observer = new MutationObserver(() => {
      if (!(${matches})) return;
      window.canvasOperationDisplayedAt = Date.now();
      observer.disconnect();
    });
    window.canvasOperationObserver = observer;
    observer.observe(document.body, { attributes: true, childList: true, characterData: true, subtree: true });
  })()`,
      ),
    ),
  );
}

async function collectOperationDOMTimes(state, kind, submitted) {
  const times = await Promise.all(
    state.readers.map(({ sessionId }) =>
      until(`${kind} 接收端 DOM`, () => evaluate(sessionId, "window.canvasOperationDisplayedAt")),
    ),
  );
  for (const displayed of times) {
    if (displayed < submitted - 1) throw new Error(`${kind} 操作的 DOM 观测早于提交`);
    state.samples.get(kind).push(Math.max(0, displayed - submitted));
  }
}

async function measurePointerDrag(state) {
  const { sessionId } = state.writer;
  const node = JSON.stringify(selector(4));
  const delta = state.rounds % 8 === 2 ? 48 : -48;
  if (fixture.verifyMedia) {
    await until("待拖动节点的素材已解码", () =>
      evaluate(
        sessionId,
        `Array.from(document.querySelectorAll(${node} + ' img')).some(image =>
        image.complete && image.naturalWidth > 0)`,
      ),
    );
  }
  const point = await evaluate(
    sessionId,
    `(() => {
    const target = document.querySelector(${node});
    const bounds = target.getBoundingClientRect();
    const points = [0.5, 0.3, 0.7, 0.15, 0.85, 0.05].flatMap(horizontal => [0.5, 0.25, 0.75].map(vertical => ({
      x: Math.round(bounds.left + bounds.width * horizontal),
      y: Math.round(bounds.top + bounds.height * vertical),
    })));
    const point = points.find(({ x, y }) => {
      const hit = document.elementFromPoint(x, y);
      return hit && target.contains(hit) && !hit.closest('.nodrag, .react-flow__handle')
        && (!${fixture.verifyMedia} || (hit instanceof HTMLImageElement && hit.complete && hit.naturalWidth > 0));
    });
    if (!point) throw new Error('拖动节点必须在可交互视口内 ' + JSON.stringify(bounds));
    window.canvasDragFrame = null;
    const controller = new AbortController();
    const events = [];
    const transforms = [];
    const describe = (element) => ({
      tag: element?.localName,
      node: element?.closest?.('.react-flow__node')?.dataset.id,
      className: element?.getAttribute?.('class')?.slice(0, 160),
    });
    const diagnostics = { events, transforms, point, delta: ${delta} };
    const observer = new MutationObserver(() => {
      if (transforms.length < 12) transforms.push(target.style.transform);
    });
    observer.observe(target, { attributes: true, attributeFilter: ['style'] });
    for (const type of ['mousedown', 'pointercancel', 'mousemove', 'mouseup', 'dragstart']) {
      window.addEventListener(type, (event) => {
        if (events.length === 12) return;
        events.push({ type, x: event.clientX, y: event.clientY, buttons: event.buttons, time: performance.now(),
          target: describe(event.target), transform: target.style.transform });
      }, { capture: true, signal: controller.signal });
    }
    window.canvasDragDiagnostics = () => ({ ...diagnostics,
      collaboration: window.canvasMixedTrace?.slice(-16),
      connected: target.isConnected, sameElement: target === document.querySelector(${node}),
      className: target.className, transform: target.style.transform,
      hit: describe(document.elementFromPoint(point.x, point.y)),
      visibility: document.visibilityState,
    });
    window.canvasDragCleanup = () => {
      controller.abort();
      observer.disconnect();
      delete window.canvasDragDiagnostics;
      delete window.canvasDragCleanup;
    };
    const onMove = (event) => {
      if (event.clientX !== point.x + ${delta}) return;
      window.removeEventListener('mousemove', onMove, true);
      const started = performance.now();
      const original = target.style.transform;
      const frameObserver = new MutationObserver(() => {
        if (target.style.transform === original) return;
        frameObserver.disconnect();
        requestAnimationFrame(() => {
          const { m41, m42 } = new DOMMatrixReadOnly(target.style.transform);
          window.canvasDragFrame = { x: m41, y: m42, duration: performance.now() - started };
        });
      });
      frameObserver.observe(target, { attributes: true, attributeFilter: ['style'] });
      controller.signal.addEventListener('abort', () => frameObserver.disconnect(), { once: true });
    };
    window.addEventListener('mousemove', onMove, { capture: true, signal: controller.signal });
    return point;
  })()`,
  );
  const moved = { ...point, x: point.x + delta };
  const drag = { sessionId };
  pendingDrag = drag;
  try {
    await command(
      "Input.dispatchMouseEvent",
      { ...point, type: "mousePressed", button: "left", buttons: 1, clickCount: 1 },
      sessionId,
    );
    await command(
      "Input.dispatchMouseEvent",
      {
        ...point,
        x: point.x + Math.sign(delta) * 8,
        type: "mouseMoved",
        button: "left",
        buttons: 1,
      },
      sessionId,
    );
    await until("节点进入拖动态", () =>
      evaluate(sessionId, `document.querySelector(${node})?.classList.contains('dragging')`),
    );
    await command(
      "Input.dispatchMouseEvent",
      { ...moved, type: "mouseMoved", button: "left", buttons: 1 },
      sessionId,
    );
    const local = await until("鼠标按下期间节点移动至下一帧", () =>
      evaluate(sessionId, "window.canvasDragFrame"),
    );
    await watchOperationDOM(
      state.readers,
      `(() => {
      const { m41, m42 } = new DOMMatrixReadOnly(document.querySelector(${node})?.style.transform || '');
      return Math.abs(m41 - ${local.x}) < 0.01 && Math.abs(m42 - ${local.y}) < 0.01;
    })()`,
    );
    if (drag.submitted !== undefined) throw new Error("鼠标松开前提前提交了节点坐标");
    await command(
      "Input.dispatchMouseEvent",
      { ...moved, type: "mouseReleased", button: "left", buttons: 0, clickCount: 1 },
      sessionId,
    );
    const submitted = await until("鼠标松开后提交节点坐标", () => drag.submitted);
    await collectOperationDOMTimes(state, "position", submitted);
    state.dragFrames.push(local.duration);
  } catch (error) {
    const diagnostics = await evaluate(sessionId, "window.canvasDragDiagnostics()").catch(
      () => null,
    );
    throw new Error(
      `${error.message}，轮次 ${state.rounds}，已提交 ${drag.submitted !== undefined}，状态 ${JSON.stringify(diagnostics)}`,
      { cause: error },
    );
  } finally {
    pendingDrag = undefined;
    await evaluate(sessionId, "window.canvasDragCleanup()").catch(() => {});
  }
}

async function measureOperationDOM(state) {
  const kind = operationKinds[state.rounds % operationKinds.length];
  const opId = `dom-sample-${++state.rounds}`;
  if (kind === "position") return measurePointerDrag(state);
  const { changes, matches } = operationDOMCase(state, kind, opId);
  await watchOperationDOM(state.readers, matches);
  const batch = { opId, epoch: state.epoch, baseRevision: state.revision, changes };
  const options = { method: "POST", headers: state.headers, body: JSON.stringify(batch) };
  const result = await evaluate(
    state.writer.sessionId,
    `(async () => {
    const response = await fetch(${JSON.stringify(state.url + "/ops")}, ${JSON.stringify(options)});
    return { status: response.status, data: (await response.json()).data };
  })()`,
  );
  if (
    result.status !== 200 ||
    result.data?.opId !== opId ||
    result.data.changes?.length !== changes.length
  ) {
    throw new Error(`${kind} 操作未完整确认 ${JSON.stringify(result)}`);
  }
  state.revision = result.data.revision;
  const submitted = submissions.get(opId)?.time;
  submissions.delete(opId);
  if (submitted === undefined) throw new Error(`${kind} 操作没有观测到提交请求`);
  await collectOperationDOMTimes(state, kind, submitted);
}

function reportOperationDOM(state, longRun) {
  const dragFrames = state.dragFrames;
  console.log(
    `鼠标移动 → 本地下一帧 n=${dragFrames.length} P50=${percentile(dragFrames, 0.5)} P95=${percentile(dragFrames, 0.95)} P99=${percentile(dragFrames, 0.99)} max=${percentile(dragFrames, 1)} ms`,
  );
  for (const [kind, values] of state.samples) {
    console.log(
      `按操作提交 → 远端 DOM ${kind} n=${values.length} P50=${percentile(values, 0.5)} P95=${percentile(values, 0.95)} P99=${percentile(values, 0.99)} max=${percentile(values, 1)} ms`,
    );
  }
  for (const [kind, values] of state.samples) {
    if (values.length < (longRun ? 100 : 3))
      throw new Error(`${kind} 远端 DOM 样本不足 ${values.length}`);
    if (longRun && percentile(values, 0.95) > 300)
      throw new Error(`${kind} 远端 DOM P95 超过 300 ms`);
  }
  if (longRun && percentile(dragFrames, 0.95) > 50)
    throw new Error("鼠标移动到本地下一帧 P95 超过 50 ms");
}

async function logCollaborationTrace(clients, operations) {
  const samples = new Map();
  const sample = (stage, end, start) => {
    if (!Number.isFinite(end) || !Number.isFinite(start) || end < start) return;
    if (!samples.has(stage)) samples.set(stage, []);
    samples.get(stage).push(end - start);
  };
  const traces = await Promise.all(
    clients.map((client) =>
      evaluate(
        client.sessionId,
        "({ origin: performance.timeOrigin, events: window.canvasMixedTrace })",
      ),
    ),
  );
  const receipts = new Map();
  for (const { origin, events } of traces) {
    for (const { revision, stage, time, opId } of events) {
      if (stage === "write-receipt" && operations.has(opId)) {
        receipts.set(revision, { opId, time: origin + time });
      }
    }
  }
  for (const [index, { origin, events }] of traces.entries()) {
    const notices = new Map();
    const byRevision = new Map();
    let replayStart;
    let replayResponse;
    for (const { revision, stage, time, opId } of events) {
      if (stage === "notice" && !notices.has(revision)) notices.set(revision, time);
      if (stage === "replay-start") replayStart = time;
      if (stage === "replay-response") replayResponse = time;
      if (stage === "apply" && !byRevision.has(revision)) {
        byRevision.set(revision, { applied: time, replayStart, replayResponse, opId });
      }
      const match = byRevision.get(revision);
      if (!match) continue;
      if (stage === "publish") match.published ??= time;
      if (stage === "view-commit") match.committed ??= time;
      if (stage === "view-frame") match.frame ??= time;
    }
    for (const [revision, match] of byRevision) {
      if (match.committed === undefined) continue;
      sample("notice → replay start", match.replayStart, notices.get(revision));
      sample("replay start → response", match.replayResponse, match.replayStart);
      sample("replay response → apply", match.applied, match.replayResponse);
      sample("apply → publish", match.published, match.applied);
      sample("publish → React commit", match.committed, match.published);
      sample("React commit → next frame", match.frame, match.committed);
      const receipt = receipts.get(revision);
      const operation = operations.get(receipt?.opId ?? match.opId)?.get(clients[index].index);
      if (!operation) continue;
      sample("matched POST → receipt", receipt?.time, operation.submitted);
      const notice = notices.get(revision);
      if (notice !== undefined) {
        sample("matched POST → notice", origin + notice, operation.submitted);
        sample("matched notice → DOM", operation.displayed, origin + notice);
      }
    }
  }
  for (const [stage, values] of samples) {
    console.log(
      `同步分段 ${stage} n=${values.length} P50=${percentile(values, 0.5)} P95=${percentile(values, 0.95)} P99=${percentile(values, 0.99)} max=${percentile(values, 1)} ms`,
    );
  }
}

async function setOffline(client, offline) {
  await command(
    "Network.emulateNetworkConditions",
    {
      offline,
      latency: 80,
      downloadThroughput: -1,
      uploadThroughput: -1,
    },
    client.sessionId,
  );
}

async function armResponseLoss(client) {
  const response = { complete: false };
  droppedResponses.set(client.sessionId, response);
  await command(
    "Fetch.enable",
    {
      patterns: [{ urlPattern: "*/collaboration/ops", requestStage: "Response" }],
    },
    client.sessionId,
  );
  return response;
}

async function dropCommittedResponse(sessionId, { requestId, request, responseStatusCode }) {
  const response = droppedResponses.get(sessionId);
  try {
    if (!response || response.complete || request.method !== "POST" || responseStatusCode !== 200) {
      await command("Fetch.continueRequest", { requestId }, sessionId);
      return;
    }
    response.complete = true;
    await command("Fetch.failRequest", { requestId, errorReason: "ConnectionReset" }, sessionId);
    await command("Fetch.disable", {}, sessionId);
  } catch (error) {
    if (response) response.error = error;
  }
}

try {
  await connectBrowser();
  const clients = await Promise.all(fixture.sessions.map(openCanvas));
  await Promise.all(clients.map((client) => setOffline(client, false)));
  const operationDOM = collectOperationDOM ? await setupOperationDOM(clients) : null;
  await writeFile(join(fixture.dir, "ready"), "", { mode: 0o600 });
  const started = Date.now();
  let recovered = false;
  let responseLoss;
  let titles;
  const propagation = [];
  const remoteApplications = [];
  const localFrames = [];
  const beforePost = [];
  const observedOperations = new Map();
  while (Date.now() - started < fixture.durationMs) {
    const elapsed = Date.now() - started;
    const offlineWindow = !recovered && elapsed > fixture.durationMs / 3;
    const droppedResponseWindow = !responseLoss && elapsed > (fixture.durationMs * 2) / 3;
    if (offlineWindow) await setOffline(clients[3], true);
    if (droppedResponseWindow) responseLoss = await armResponseLoss(clients[2]);
    const begin = Date.now();
    titles = await Promise.all(clients.map(renameNode));
    if (offlineWindow) {
      await delay(1750);
      await setOffline(clients[3], false);
      recovered = true;
    }
    const labels = Object.fromEntries(titles.map((title, index) => [`node-${index}`, title]));
    await Promise.all(
      clients.map(async (client) => {
        await observedTitles(client, labels);
        if (offlineWindow || droppedResponseWindow) return;
        propagation.push(Date.now() - begin);
        const applied = await evaluate(
          client.sessionId,
          `(${JSON.stringify(titles)}).map(title => window.canvasMixedApplications[title] ?? null)`,
        );
        const localFrame = await until(`网页 ${client.index + 1} 的改名绘制帧`, () =>
          evaluate(
            client.sessionId,
            `window.canvasMixedLocalFrames[${JSON.stringify(titles[client.index])}] ?? null`,
          ),
        );
        localFrames.push(localFrame);
        const localStart = await evaluate(
          client.sessionId,
          `window.canvasMixedLocalStarts[${JSON.stringify(titles[client.index])}]`,
        );
        const localSubmission = submissions.get(titles[client.index]);
        if (typeof localStart === "number" && localSubmission?.time >= localStart) {
          beforePost.push(localSubmission.time - localStart);
        }
        applied.forEach((timestamp, index) => {
          const submitted = submissions.get(titles[index]);
          if (index !== client.index && submitted !== undefined && timestamp >= submitted.time) {
            remoteApplications.push(timestamp - submitted.time);
            if (!collectCollaborationTrace || !submitted.opId) return;
            if (!observedOperations.has(submitted.opId))
              observedOperations.set(submitted.opId, new Map());
            observedOperations
              .get(submitted.opId)
              .set(client.index, { submitted: submitted.time, displayed: timestamp });
          }
        });
      }),
    );
    for (const title of titles) submissions.delete(title);
    if (operationDOM && !offlineWindow && !droppedResponseWindow)
      await measureOperationDOM(operationDOM);
    await delay(Math.max(0, 3000 - (Date.now() - begin)));
  }
  if (!recovered || !titles) throw new Error("未完成断网恢复");
  if (!responseLoss?.complete || responseLoss.error)
    throw new Error("未验证已提交操作的响应丢失", { cause: responseLoss?.error });
  await writeFile(join(fixture.dir, "editing-done"), "", { mode: 0o600 });
  const finalLabels = await until(
    "服务端确认最终状态",
    async () => {
      const contents = await readFile(join(fixture.dir, "final.json"), "utf8").catch((error) => {
        if (error.code !== "ENOENT") throw error;
        return "";
      });
      return contents && JSON.parse(contents);
    },
    60_000,
  );
  titles.forEach((title, index) => {
    if (finalLabels[`node-${index}`] !== title)
      throw new Error(`网页 ${index + 1} 的最终改名未持久化`);
  });
  await Promise.all(clients.map((client) => observedTitles(client, finalLabels)));
  const p95 = (samples) =>
    Math.round(samples.sort((left, right) => left - right)[Math.ceil(samples.length * 0.95) - 1]);
  if (remoteApplications.length < (fixture.durationMs > 60_000 ? 100 : 12))
    throw new Error(`提交到接收端的延迟样本不足 ${remoteApplications.length}`);
  const remoteP95 = p95(remoteApplications);
  const localP95 = p95(localFrames);
  console.log(
    `4 个真实 Chrome 页面各提交 ${clients.map((client) => client.edits).join("/")} 次改名并收敛，断网和已提交响应丢失后恢复`,
  );
  console.log(
    `本地改名提交到确认 DOM 更新后的下一帧 ${localFrames.length} 个样本，P95 ${localP95} ms`,
  );
  console.log(
    `改名操作组的网页收敛 ${propagation.length} 个样本，P95 ${p95(propagation)} ms。提交到远端网页渲染 ${remoteApplications.length} 个样本，P95 ${remoteP95} ms`,
  );
  for (const [stage, values] of [
    ["改名失焦 → POST", beforePost],
    ["POST → 远端 DOM", remoteApplications],
    ["改名失焦 → 本地下一帧", localFrames],
  ]) {
    console.log(
      `${stage} n=${values.length} P50=${percentile(values, 0.5)} P95=${percentile(values, 0.95)} P99=${percentile(values, 0.99)} max=${percentile(values, 1)} ms`,
    );
  }
  for (const [method, samples] of requestDurations) {
    console.log(
      `网页 ${method} 协作请求 ${samples.length} 个样本，P95 ${p95(samples)} ms，接收 ${requestBytes.get(method)} B`,
    );
  }
  console.log(
    `各网页收到的版本通知 ${clients.map(({ sessionId }) => revisionSignals.get(sessionId) ?? 0).join("/")}，通知载荷合计 ${revisionBytes} B`,
  );
  if (collectCollaborationTrace) await logCollaborationTrace(clients, observedOperations);
  if (operationDOM) reportOperationDOM(operationDOM, fixture.durationMs >= 30 * 60_000);
  if (fixture.durationMs >= 30 * 60_000 && remoteP95 > 300) {
    throw new Error(`混合负载中提交到远端网页渲染 P95 ${remoteP95} ms，超过 300 ms 发布门槛`);
  }
  if (fixture.durationMs >= 30 * 60_000 && localP95 > 50) {
    throw new Error(`混合负载中本地输入到下一帧 P95 ${localP95} ms，超过 50 ms 发布门槛`);
  }
} finally {
  socket?.close();
  if (chrome.exitCode === null && chrome.signalCode === null) {
    const exited = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill();
    await exited;
  }
}
