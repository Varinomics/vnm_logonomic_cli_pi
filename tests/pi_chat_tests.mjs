import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Packaged provider + actual adapter/host protocol, with native extension events
// supplied by a fixture. Stock Pi loader/runtime qualification is separate.
const [package_directory, support_file, driver, platform] = process.argv.slice(2);
const { nonce, package_host, chat_target, chat_view } = await import(pathToFileURL(resolve(support_file)).href);
const { install_native_chat } = await import(pathToFileURL(join(resolve(package_directory), "assets/native_chat.mjs")).href);
const directory = await mkdtemp(join(tmpdir(), "pi-chat-contract-"));
const registration_file = join(directory, "native.json");
const handlers = new Map();
const sent = [];
let reads = 0;
let session_id = "pi-native-a";
const history_outcomes = [
    { id: "native-assistant-error", state: "failed", message: { role: "assistant", content: [],
        stopReason: "error", errorMessage: "Native model request failed" } },
    { id: "native-assistant-aborted", state: "cancelled", message: { role: "assistant",
        content: [{ type: "text", text: "Native interrupted partial response" }],
        stopReason: "aborted", errorMessage: "Native operator interrupted" } },
    { id: "native-tool-error", state: "failed", message: { role: "toolResult", toolCallId: "failed-native-tool",
        toolName: "bash", content: [{ type: "text", text: "Native tool failed" }], isError: true } },
];
const image_bytes = Buffer.from([0, 255, 17, 128]);
const branch = [{ id: "native-entry", type: "message", message: { role: "user", content: [
    { type: "text", text: "Native history" }, { type: "image", mimeType: "image/png", data: image_bytes.toString("base64") }] } }];
branch.push(...history_outcomes.map(({ id, message }) => ({ id, type: "message", message })));
const ctx = { hasUI: true, sessionManager: {
    getSessionId: () => session_id, getSessionName: () => "Native Pi", getBranch() { ++reads; return branch; },
} };
install_native_chat({ on(name, callback) { handlers.set(name, callback); },
    sendUserMessage(content, options) { sent.push({ content, options }); } }, registration_file);
const emit = (name, event = {}) => handlers.get(name)?.(event, ctx);
let host;
try {
    await emit("session_start");
    host = await package_host(driver, package_directory, platform);
    const target = chat_target(registration_file, platform, directory, ["pi"]);
    target.session.provider_session_id = session_id;
    const list = () => host.invoke("session-chat", 2, "list", { ...target, cursor: "", limit: 32 });
    const candidates = await list();
    assert.equal(candidates.available, true);
    const selected = candidates.candidates[0].id;
    const stream_id = nonce();
    assert.equal((await host.invoke("session-chat", 2, "open", { ...target,
        subscription_id: nonce(), conversation_id: "not-selected" })).available, false);
    const opened = await host.invoke("session-chat", 2, "open", { ...target,
        subscription_id: stream_id, conversation_id: selected });
    assert.equal(opened.available, true);
    assert.equal(opened.features.find(feature => feature.id === "approval").available, false);
    const view = chat_view(host, stream_id);
    assert.equal((await view.observe()).history_complete, true);
    assert.equal(reads, 1, "opening observes the native activation snapshot without rereading history");
    for (const expected of history_outcomes) {
        const initial = [...view.records.values()].filter(record => record.message_id === expected.id);
        assert.ok(initial.length > 0, "persisted native failure/cancellation remains visible");
        assert.ok(initial.every(record => record.state === expected.state), "history retains native completion state");
        await emit("message_start", { message: expected.message });
        await emit("message_end", { message: expected.message });
        await view.observe();
        for (const record of initial) {
            const live = [...view.records.values()].find(candidate => candidate.message_id.startsWith("live:") &&
                candidate.text === record.text && candidate.kind === record.kind);
            assert.equal(live?.state, record.state, "history and live delivery agree on native outcome");
        }
    }
    const image_record = [...view.records.values()].find(record => record.kind === "image");
    const resource = await host.invoke("session-chat", 2, "read_resource", { stream_id,
        resource_id: image_record.resource.id, version: image_record.resource.version, offset: 0, max_bytes: 32768 });
    assert.deepEqual(Buffer.from(resource.bytes_base64, "base64"), image_bytes);
    assert.equal(resource.eof, true);
    const message = { role: "assistant", content: [{ type: "thinking", thinking: "Native reasoning" },
        { type: "text", text: "First" }], stopReason: "stop" };
    await emit("message_start", { message });
    await view.observe();
    const text_id = [...view.records.values()].find(record => record.text === "First").id;
    message.content[1].text = "First\n```mermaid\nflowchart TD\nA-->B\n```\n" + "λ".repeat(22000);
    await emit("message_update", { message });
    await emit("message_end", { message });
    await view.observe();
    assert.equal(view.records.get(text_id).text, message.content[1].text, "native text survives bounded public pages intact");
    assert.equal(view.records.get(text_id).state, "completed");
    message.content[1].text = "Final native hook rewrite";
    await emit("turn_end", { message, messageEntryId: "persisted-native-id", toolResults: [], toolResultEntryIds: [] });
    await emit("agent_settled");
    await view.observe();
    assert.equal(view.records.get(text_id).text, "Final native hook rewrite", "settled content retains the stream's stable identity");
    const image_path = join(directory, "selected.png");
    await writeFile(image_path, image_bytes);
    const submission = { stream_id, operation_id: nonce(), inputs: [{ kind: "text", text: "Rich human input" },
        { kind: "image", path: image_path, mime_type: "image/png" }] };
    assert.equal((await host.invoke("session-chat", 2, "submit", submission)).disposition, "uncertain");
    await host.invoke("session-chat", 2, "submit", submission);
    assert.equal(sent.length, 1, "retry does not submit a second native message");
    assert.deepEqual(sent[0], { content: [{ type: "text", text: "Rich human input" },
        { type: "image", mimeType: "image/png", data: image_bytes.toString("base64") }],
    options: { deliverAs: "followUp", expandPromptTemplates: false } });
    await emit("ui_prompt_start");
    assert.equal((await view.observe()).input_available, false);
    assert.equal((await host.invoke("session-chat", 2, "submit", { ...submission, operation_id: nonce() })).disposition, "unavailable");
    await emit("ui_prompt_end");
    assert.equal((await view.observe()).input_available, true);
    await host.invoke("session-chat", 2, "close", { stream_id });
    const terminal = { role: "user", content: [{ type: "text", text: "Terminal still alive" }] };
    await emit("message_start", { message: terminal });
    await emit("message_end", { message: terminal });
    assert.equal((await list()).candidates[0].id, selected, "closing a rich view does not change the native conversation");
    const second_stream = nonce();
    await host.invoke("session-chat", 2, "open", { ...target, subscription_id: second_stream, conversation_id: selected });
    const second_view = chat_view(host, second_stream);
    await second_view.observe();
    assert.ok([...second_view.records.values()].some(record => record.text === "Terminal still alive"));
    session_id = "pi-native-b";
    await emit("session_tree");
    assert.equal((await list()).available, false, "old host session authority cannot list a replacement conversation");
    target.session.provider_session_id = session_id;
    target.correlation.transition_nonce = nonce();
    assert.notEqual((await list()).candidates[0].id, selected);
    assert.equal((await host.invoke("session-chat", 2, "submit", { ...submission,
        stream_id: second_stream, operation_id: nonce() })).disposition, "unavailable");
    assert.equal(sent.length, 1, "native replacement cannot retarget old view input");
    assert.equal(reads, 2, "only activation/replacement acquires a native snapshot");
    await emit("session_shutdown");
    await host.close();
    host = undefined;
    console.log("PASS Pi packaged native-event fixture and actual adapter protocol");
}
finally {
    await emit("session_shutdown");
    host?.kill();
    await rm(directory, { recursive: true, force: true });
}
