# Live native chat

`session-chat@2` attaches to the Pi process already running in the terminal.
Launch preparation keeps the selected native program, profile, model, tools,
working directory and arguments, adds the existing Logonomic extension, and
reserves a private native endpoint only when the host offers chat and all
companion managed assets are available. Exact native resume uses the same
extension path and a fresh endpoint. No second Pi model session is started.

The managed `native_chat.mjs` module imports the SDK-owned
`session_chat_native_endpoint.mjs`. The C++ adapter uses the SDK's
`Session_chat_native_bridge`; provider-specific events, content and native
commands stay in this package.

## Selection, events and lifecycle

At native activation, the extension reads `sessionManager.getBranch()` once
from the original in-memory session. It then uses native message events. A rich
view does not poll transcript files, terminal text, native history or a model
service. Listing returns only the native conversation currently loaded by that
extension. Opening requires its explicit conversation ID and the captured host
session identity. Closing rich chat only detaches that view.

Every activation has a fresh conversation generation, including a tree change
that preserves Pi's native session UUID. Unload, native replacement, shutdown,
invalid event order or endpoint loss retires old views. New input on those views
is unavailable; selecting a new native conversation requires another list/open.
Original session entry IDs identify the initial snapshot. Native event rows get
stable IDs for that activation because the public streaming events have no
persisted entry ID yet. Later persistence does not rename a visible row.
Initial history and live message completion use the same native outcome mapping:
assistant errors and errored tool results remain failed, while interrupted
assistant messages remain cancelled. Error text and partial content remain visible.

Pi lets later `message_end` hooks rewrite the final message in place. The
projection keeps that native object and republishes committed content on
`turn_end` and `agent_settled`; intermediate text remains incremental. Unknown
native content is preserved as structured native data rather than converted to
invented prose. Full Markdown, including Mermaid fences, passes through intact.

## Available features and honest input outcomes

| Surface | Native behavior |
| --- | --- |
| Text, Markdown, reasoning | Native message content, revisions and completion/failure/cancellation state |
| Tool calls and results | Native tool call identity, arguments, result text, error state and details |
| Images and large structured data | Captured native bytes or JSON through immutable, versioned opaque resources |
| Human text and image input | `pi.sendUserMessage` in the same native process, with `deliverAs:"followUp"` and prompt-template expansion disabled |
| Approval, choice, form, URL and app/widget responses | Unavailable: Pi's public extension interface does not expose a matching pending-request answer operation |
| Audio, video and file media; audio/file input | Unavailable on this qualified public extension route |

Pi's public `sendUserMessage` returns `void` and its runtime catches asynchronous
prompt errors. The add-on therefore returns **uncertain**, never accepted merely
because that function was called. The native user message and subsequent model
output still arrive through the real event stream. Identical operation retries
replay the recorded outcome and do not send another native message.

Native UI-prompt start/end events control composer availability while Pi is
waiting for its own dialog. Those events do not expose enough native request
identity or answer authority to manufacture rich controls. Unsupported features
carry explicit unavailable reasons.

Input image files are opened and captured once before dispatch, with an 8 MiB
combined byte limit and a final native-selection check. Resource reads never
follow the original file path. The provider retains at most 4,096 message rows
and 8 MiB of native source state; exceeding a bound retires the selected view
explicitly. Initial history is labeled `retained_window`, separately from its
completed delivery. The SDK additionally bounds transport, public pages,
resource custody and operation receipts.

## Source and validation boundary

The native API baseline is Pi **1.9.0**, upstream
[`b097416cc66f5690f33d573d4ffd4f6f7ef9816c`](https://github.com/earendil-works/pi/tree/b097416cc66f5690f33d573d4ffd4f6f7ef9816c).
The public
[`extension types`](https://github.com/earendil-works/pi/blob/b097416cc66f5690f33d573d4ffd4f6f7ef9816c/packages/coding-agent/src/core/extensions/types.ts),
[`session manager`](https://github.com/earendil-works/pi/blob/b097416cc66f5690f33d573d4ffd4f6f7ef9816c/packages/coding-agent/src/core/session-manager.ts)
and
[`agent session`](https://github.com/earendil-works/pi/blob/b097416cc66f5690f33d573d4ffd4f6f7ef9816c/packages/coding-agent/src/core/agent-session.ts)
define the acquisition, native dispatch and final-message semantics.

`pi_native_chat_contract` uses packaged native assets, the compiled package
adapter and the SDK host simulator. Its native extension API is an explicit
fixture: it checks selection, persisted failures/cancellations against live
outcomes, large text/resources, native event ordering,
uncertain receipt replay, prompt readiness, detach and replacement. The
provider-prefixed `pi_native_chat_endpoint_contract` also tests the packaged
shared endpoint. These tests do not by themselves establish stock Pi loader
behavior or actual desktop rendering. Stock native TUI qualification uses a
local deterministic model service and records that evidence separately.

### Actual Logonomic host fixture

`tests/session_chat_host_fixture.py` is a native API fixture for the separate
Linux actual-host gate. It uses the real admitted package, normal launcher
recognition and preparation, original PTY, and shared chat renderer. Its npm
package and native extension API are deterministic stand-ins; a passing host
scenario does not replace the separately recorded stock Pi runtime evidence.

The peer uses the existing absolute executable selected by
`LOGONOMIC_PROVIDER_CHAT_NODE_EXECUTABLE`. The host workflow captures that
executable from its existing setup-node step before SDK wrappers alter PATH
priority and passes the selector only to the peer. An invalid explicit selection
fails without fallback. For manual invocation without the selector, the peer
resolves `node` on its existing PATH. Either selection must resolve to an
executable ELF file named `node`; an SDK shell wrapper is not a supported native
Node prefix for Pi's npm-entry launcher recognition.

The authored direct launcher is the selected native Node followed by the
fixture's declared npm bin entry and `--offline --model native-fixture --thinking
off`. It retains the fixture's working directory and `PI_CODING_AGENT_DIR`
profile. It does not alter product PATH or supply the managed extension itself.
The installed provider must recognize this supported shape and insert its own
packaged extension through ordinary launch preparation.

The peer records the selected executable and entry identities. The original
process independently records its native Node path, version and SHA256, entry,
argv and working directory before the managed-extension assertion. The scenario
requires matching runtime path/hash, the same entry and workspace, and the
exact original options with only the prepared extension added. Existing native
input, session replacement, packaged extension hash and shutdown assertions
remain part of the same host scenario.
