#!/usr/bin/env node
// Native Pi API stand-in for the actual-host fixture, not the stock runtime.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, createReadStream, readFileSync, realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const arguments_ = process.argv.slice(2);
if (arguments_.includes("--version") || arguments_.includes("-v")) {
    console.log("1.9.0 (native API fixture)");
    process.exit(0);
}
const configuration = JSON.parse(readFileSync(new URL("../fixture.json", import.meta.url), "utf8"));
const expected = configuration.expected;
function record(kind, values = {})
{
    appendFileSync(configuration.log, JSON.stringify({ kind, fixture_id: configuration.fixture_id, ...values }) + "\n");
}
async function runtime_identity()
{
    const identity = { path: process.execPath, version: process.version };
    try {
        identity.resolved_path = realpathSync(process.execPath);
        const hash = createHash("sha256");
        for await (const chunk of createReadStream(identity.resolved_path)) {
            if (identity.header_hex === undefined) identity.header_hex = chunk.subarray(0, 4).toString("hex");
            hash.update(chunk);
        }
        identity.sha256 = hash.digest("hex");
    }
    catch (error) {
        identity.error = String(error);
    }
    return identity;
}
// A refused ordinary launch must retain evidence before the extension assertion.
record("startup", { pid: process.pid, entry: realpathSync(process.argv[1]), argv: arguments_,
    cwd: process.cwd(), node: await runtime_identity() });
const extension_index = arguments_.findIndex(value => value === "--extension" || value === "-e");
assert.ok(extension_index >= 0 && arguments_[extension_index + 1], "the actual package must supply its managed extension");
const extension = arguments_[extension_index + 1];
const native_extension = (await import(pathToFileURL(extension))).default;
record("launch", { pid: process.pid, argv: arguments_, cwd: process.cwd(), extension,
    extension_sha256: createHash("sha256").update(readFileSync(extension)).digest("hex") });
let session_id = randomUUID();
let handlers = new Map();
let history = [];
let serial = 0;
let queue = Promise.resolve();
let shutting_down = false;
const ctx = {
    hasUI: true, cwd: process.cwd(),
    model: { id: "native-fixture", provider: "fixture", api: "openai-completions" },
    getContextUsage() { return { tokens: 0, contextWindow: 100000, percent: 0 }; },
    sessionManager: {
        getSessionId: () => session_id,
        getSessionFile: () => undefined,
        getSessionName: () => "Pi native API fixture",
        getBranch: () => history,
    },
};
async function emit(name, event = {})
{
    for (const handler of handlers.get(name) ?? []) await handler(event, ctx);
}
async function message(value)
{
    await emit("message_start", { message: value });
    await emit("message_end", { message: value });
    history.push({ type: "message", id: "fixture-" + (++serial), message: value });
}
async function rich_turn(content)
{
    await emit("before_agent_start", { messageType: "user" });
    await emit("agent_start");
    await message({ role: "user", content });
    const assistant = { role: "assistant", content: [{ type: "text", text: expected.assistant_text.slice(0, 128) }],
        stopReason: "stop", api: "openai-completions", provider: "fixture", model: "native-fixture" };
    await emit("message_start", { message: assistant });
    await delay(500);
    assistant.content[0].text = expected.assistant_text.slice(0, 8192);
    await emit("message_update", { message: assistant });
    await delay(500);
    assistant.content[0].text = expected.assistant_text;
    await emit("message_update", { message: assistant });
    await emit("message_end", { message: assistant });
    const id = "fixture-" + (++serial);
    history.push({ type: "message", id, message: assistant });
    await emit("turn_end", { message: assistant, messageEntryId: id, toolResults: [], toolResultEntryIds: [] });
    await emit("agent_settled", { aborted: false });
    record("completed", { session_id });
}
const pi = {
    on(name, callback) { if (!handlers.has(name)) handlers.set(name, []); handlers.get(name).push(callback); },
    registerTool() {},
    getThinkingLevel: () => "off",
    sendUserMessage(content, options) {
        record("rich_input", { session_id, content, options });
        assert.deepEqual(content, [{ type: "text", text: expected.prompt }]);
        queue = queue.then(() => rich_turn(content));
        queue.catch(fail);
        // The supported native Pi method is void, so the package reports uncertainty.
    },
};
async function activate(reason)
{
    handlers = new Map();
    await native_extension(pi);
    await emit("session_start", { reason });
    record("activation", { session_id });
}
function fail(error)
{
    record("failure", { error: String(error.stack ?? error) });
    console.error(error);
    process.exitCode = 1;
    void shutdown();
}
async function shutdown()
{
    if (shutting_down) return;
    shutting_down = true;
    record("shutdown_started", { session_id });
    try { await emit("session_shutdown", { reason: "quit" }); }
    catch (error) { record("shutdown_detail", { error: String(error) }); }
    process.exit(process.exitCode ?? 0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGHUP", () => void shutdown());
process.on("SIGINT", () => void shutdown());
await activate("startup");
console.log("Pi native API fixture — actual package and original PTY; not stock Pi.");
const terminal = createInterface({ input: process.stdin, output: process.stdout, prompt: "Pi fixture> " });
terminal.prompt();
terminal.on("line", text => {
    queue = queue.then(async () => {
        if (text === expected.switch_input) {
            const original = session_id;
            await emit("session_shutdown", { reason: "new" });
            session_id = randomUUID();
            history = [];
            await activate("new");
            record("switch", { from: original, to: session_id });
        }
        else {
            assert.equal(text, expected.terminal_input);
            record("terminal_input", { session_id, text });
            await message({ role: "user", content: [{ type: "text", text }] });
        }
        terminal.prompt();
    });
    queue.catch(fail);
});
terminal.on("close", () => void shutdown());
