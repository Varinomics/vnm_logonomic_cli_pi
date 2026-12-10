import { randomBytes } from "node:crypto";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { Native_chat_projection, start_native_chat_endpoint } from "./session_chat_native_endpoint.mjs";

const fresh = () => randomBytes(16).toString("hex");
const copy = value => JSON.parse(JSON.stringify(value));
const unavailable = reason => ({ disposition: "unavailable", reason });
const features = [
    ...["text", "markdown", "reasoning", "tools", "image", "resources", "input_text", "input_image"]
        .map(id => ({ id, available: true })),
    ...["approval", "choice", "form", "url", "widgets", "audio", "video", "file", "input_audio", "input_file"]
        .map(id => ({ id, available: false, reason: "pi_extension_native_route_unavailable" })),
];

function native_completion_state(message)
{
    return message.stopReason === "aborted" ? "cancelled" :
        message.stopReason === "error" || message.isError ? "failed" : "completed";
}

function native_records(owner, projection)
{
    const records = [];
    for (const row of owner.messages) {
        const message = row.message;
        const role = message.role === "toolResult" ? "tool" : message.role === "user" ? "user" :
            message.role === "assistant" ? "assistant" : "system";
        if (message.role === "custom" && message.display === false) {
            continue;
        }
        const content = typeof message.content === "string" ? [{ type: "text", text: message.content }] :
            Array.isArray(message.content) ? message.content :
            typeof message.summary === "string" ? [{ type: "text", text: message.summary }] :
            [{ type: "native_message", message }];
        for (let index = 0; index < content.length; ++index) {
            const part = content[index];
            const record = { id: `${row.id}:${index}`, message_id: row.id, turn_id: "", role, phase: "unknown",
                revision: 1, state: row.state, kind: "text", label: "", text: "", tool_call_id: "", data: {} };
            if (part.type === "text") {
                record.kind = message.role === "toolResult" ? "tool_result" : "markdown";
                record.text = part.text;
                record.tool_call_id = message.toolCallId ?? "";
                if (message.role === "toolResult") {
                    record.label = message.toolName ?? "";
                    projection.data(record, { is_error: message.isError === true, details: message.details ?? {} });
                }
            }
            else
            if (part.type === "thinking") {
                record.kind = "reasoning";
                record.text = part.thinking ?? "";
            }
            else
            if (part.type === "toolCall") {
                record.kind = "tool_call";
                record.label = part.name;
                record.tool_call_id = part.id;
                projection.data(record, { arguments: part.arguments });
            }
            else
            if (part.type === "image") {
                record.kind = "image";
                const encoded = part.data;
                if (typeof encoded === "string" && encoded.length % 4 === 0 &&
                    /^[a-zA-Z0-9+/]*={0,2}$/.test(encoded) && Buffer.from(encoded, "base64").toString("base64") === encoded)
                {
                    record.resource = projection.resource(Buffer.from(encoded, "base64"), part.mimeType);
                }
                else {
                    record.data = { unavailable_reason: "pi_native_media_bytes_unavailable" };
                }
            }
            else {
                record.kind = "tool_result";
                projection.data(record, { native_content: part });
            }
            records.push(record);
        }
        if (typeof message.errorMessage === "string" && message.errorMessage) {
            records.push({ id: `${row.id}:error`, message_id: row.id, turn_id: "", role, phase: "unknown",
                revision: 1, state: row.state, kind: "text", label: "", text: message.errorMessage, tool_call_id: "", data: {} });
        }
    }
    return records;
}

async function native_inputs(inputs)
{
    const content = [];
    let remaining = 8 * 1024 * 1024;
    for (const input of inputs) {
        if (input.kind === "text") {
            content.push({ type: "text", text: input.text });
            continue;
        }
        if (input.kind !== "image" || !isAbsolute(input.path) || !/^image\/[a-zA-Z0-9.+-]+$/.test(input.mime_type)) {
            throw new Error("pi_native_input_unavailable");
        }
        const file = await open(input.path, "r");
        try {
            const stat = await file.stat();
            if (!stat.isFile() || stat.size > remaining) {
                throw new Error("pi_native_input_capacity");
            }
            const chunks = [];
            for (;;) {
                const chunk = Buffer.alloc(Math.min(65536, remaining + 1));
                const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
                if (!bytesRead) {
                    break;
                }
                remaining -= bytesRead;
                if (remaining < 0) {
                    throw new Error("pi_native_input_capacity");
                }
                chunks.push(chunk.subarray(0, bytesRead));
            }
            content.push({ type: "image", mimeType: input.mime_type, data: Buffer.concat(chunks).toString("base64") });
        }
        finally {
            await file.close();
        }
    }
    return content;
}

/** Uses the original extension's in-memory branch once per native activation.
 * Subsequent message events carry complete native content, including deltas. */
export function install_native_chat(pi, registration_file = process.env.LOGONOMIC_PI_CHAT_REGISTRATION)
{
    if (!registration_file) {
        return;
    }
    let owner;
    let endpoint;
    let starting;

    function current(ctx)
    {
        return owner && owner.ctx.sessionManager.getSessionId() === owner.session_id &&
            ctx.sessionManager.getSessionId() === owner.session_id ? owner : undefined;
    }

    function state(selected)
    {
        return { features, history_complete: true, history_coverage: "retained_window",
            input_available: !selected.attention,
            ...selected.attention ? { input_reason: "pi_native_dialog_pending" } : {} };
    }

    function publish(selected)
    {
        if (selected.messages.length > 4096 || Buffer.byteLength(JSON.stringify(selected.messages)) > 8 * 1024 * 1024) {
            retire("pi_native_history_capacity");
            return;
        }
        for (const projection of selected.views) {
            try {
                projection.publish(native_records(selected, projection), [], state(selected));
            }
            catch {
                projection.fail("pi_native_projection_unavailable");
            }
        }
    }

    function retire(reason)
    {
        if (owner) {
            for (const view of owner.views) {
                view.fail(reason);
            }
            owner.views.clear();
            owner = undefined;
        }
    }

    async function activate(_event, ctx)
    {
        retire("pi_native_conversation_unloaded");
        if (!ctx.hasUI || typeof ctx.sessionManager.getBranch !== "function" || typeof pi.sendUserMessage !== "function") {
            return;
        }
        const session_id = ctx.sessionManager.getSessionId();
        const branch = ctx.sessionManager.getBranch();
        owner = { ctx, session_id, conversation_id: `${session_id}:${fresh()}`, attention: false, views: new Set(),
            active: new Map(), serial: 0, messages: branch.filter(entry => entry.type === "message" ||
                entry.type === "custom_message").map(entry => ({ id: entry.id,
                message: copy(entry.type === "message" ? entry.message : { ...entry, role: "custom" }),
                state: native_completion_state(entry.type === "message" ? entry.message : entry) })) };
        publish(owner);
        if (endpoint || starting) {
            return;
        }
        starting = start_native_chat_endpoint({ registration_file,
            list(payload, authority) {
                if (!owner || (authority.provider_session_id && authority.provider_session_id !== owner.session_id)) {
                    return { available: false, reason: "pi_native_conversation_unavailable" };
                }
                return { available: true, candidates: payload.cursor ? [] :
                    [{ id: owner.conversation_id, title: owner.ctx.sessionManager.getSessionName?.() || "Pi" }], cursor: "", more: false };
            },
            open(payload, authority, emit) {
                const selected = owner;
                if (!selected || payload.conversation_id !== selected.conversation_id || !current(selected.ctx) ||
                    (authority.provider_session_id && authority.provider_session_id !== selected.session_id)) {
                    return { result: { available: false, reason: "pi_native_conversation_unavailable" } };
                }
                const projection = new Native_chat_projection(emit);
                selected.views.add(projection);
                const readiness = state(selected);
                const result = { available: true, stream_id: payload.stream_id, conversation_id: selected.conversation_id,
                    title: selected.ctx.sessionManager.getSessionName?.() || "Pi", features,
                    input_available: readiness.input_available,
                    ...readiness.input_reason ? { input_reason: readiness.input_reason } : {} };
                publish(selected);
                return { result,
                    close() { selected.views.delete(projection); projection.close(); },
                    read_resource: request => projection.read_resource(request),
                    async submit(request, operation) {
                        const content = await native_inputs(request.inputs);
                        if (selected !== owner || projection.closed || !current(selected.ctx) || selected.attention) {
                            return unavailable("pi_native_conversation_unavailable");
                        }
                        operation.dispatched();
                        // Pi's public extension API is void and catches the
                        // asynchronous prompt rejection internally. No ACK exists.
                        pi.sendUserMessage(content, { deliverAs: "followUp", expandPromptTemplates: false });
                        return { disposition: "uncertain", reason: "pi_native_admission_unacknowledged" };
                    },
                };
            },
        }).then(value => { endpoint = value; }, () => {}).finally(() => { starting = undefined; });
        await starting;
    }

    pi.on("session_start", activate);
    pi.on("session_tree", activate);
    for (const name of ["message_start", "message_update", "message_end"]) {
        pi.on(name, (event, ctx) => {
            const selected = current(ctx);
            if (!selected) {
                return;
            }
            const message = event.message;
            const key = message.role === "toolResult" ? `tool:${message.toolCallId}` : message.role;
            let row = selected.active.get(key);
            if (name === "message_start") {
                if (row) {
                    retire("pi_native_message_order_lost");
                    return;
                }
                row = { id: `live:${selected.conversation_id}:${++selected.serial}`, message: copy(message), state: "in_progress" };
                selected.active.set(key, row);
                selected.messages.push(row);
            }
            else {
                if (!row) {
                    retire("pi_native_message_order_lost");
                    return;
                }
                // Later native message_end hooks may replace this object in
                // place. The settled event publishes that committed content.
                row.message = message;
            }
            if (name === "message_end") {
                row.state = native_completion_state(message);
                selected.active.delete(key);
            }
            publish(selected);
        });
    }
    pi.on("turn_end", (event, ctx) => {
        const selected = current(ctx);
        if (!selected) {
            return;
        }
        const assistant = selected.messages.find(row => row.message === event.message);
        if (assistant) {
            assistant.message = event.message;
        }
        for (const result of event.toolResults ?? []) {
            const row = selected.messages.find(item => item.message === result);
            if (row) {
                row.message = result;
            }
        }
        publish(selected);
    });
    pi.on("agent_settled", (_event, ctx) => {
        const selected = current(ctx);
        if (selected) {
            publish(selected);
        }
    });
    pi.on("ui_prompt_start", (_event, ctx) => {
        const selected = current(ctx);
        if (selected) {
            selected.attention = true;
            publish(selected);
        }
    });
    pi.on("ui_prompt_end", (_event, ctx) => {
        const selected = current(ctx);
        if (selected) {
            selected.attention = false;
            publish(selected);
        }
    });
    pi.on("session_shutdown", async () => {
        retire("pi_native_conversation_unloaded");
        await starting;
        await endpoint?.close();
        endpoint = undefined;
    });
}
