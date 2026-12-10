#!/usr/bin/env python3
"""Pi native extension API fixture for the real Logonomic host and package.

This is deliberately not the stock Pi runtime. The separately qualified stock
package smoke owns that proof; this peer owns independent native API assertions.
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import shutil
import sys


def file_identity(path):
    if path is None:
        return {"found": False}
    try:
        resolved = Path(path).resolve(strict=True)
        with resolved.open("rb") as stream:
            header = stream.read(4).hex()
            stream.seek(0)
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        return {"found": True, "path": str(path), "resolved_path": str(resolved),
                "header_hex": header, "sha256": digest, "executable": os.access(resolved, os.X_OK)}
    except OSError as error:
        return {"found": False, "path": str(path), "error": str(error)}


def selected_node():
    executable = os.environ.get("LOGONOMIC_PROVIDER_CHAT_NODE_EXECUTABLE")
    source = "explicit_fixture_selection" if executable is not None else "peer_environment"
    if executable is not None and not Path(executable).is_absolute():
        raise ValueError("Explicit provider fixture Node executable must be an absolute path")
    identity = file_identity(executable if executable is not None else shutil.which("node"))
    if (not identity.get("found") or not identity.get("executable") or
            identity.get("header_hex") != "7f454c46" or Path(identity["resolved_path"]).name != "node"):
        raise ValueError("Pi Linux host fixture requires an existing native Node executable: " + json.dumps(identity))
    return Path(identity["resolved_path"]), {"source": source, **identity}


def main():
    support_index = sys.argv.index("--support-directory")
    sys.path.insert(0, sys.argv[support_index + 1])
    from provider_chat_peer import assistant_text, parse_arguments, read_records, run_peer

    options = parse_arguments("pi")
    directory = options.directory
    fixture_id = options.fixture_id
    node, node_identity = selected_node()
    native = directory / "native-package"
    workspace = directory / "workspace"
    profile = directory / "profile"
    for path in (native, workspace, profile):
        path.mkdir(mode=0o700)
    entry = native / "cli.mjs"
    shutil.copyfile(Path(__file__).with_name("pi_host_native_fixture.mjs"), entry)
    entry.chmod(0o755)
    (native / "package.json").write_text(json.dumps({"name": "@earendil-works/pi-coding-agent", "version": "1.9.0",
        "type": "module", "bin": {"pi": "cli.mjs"}, "description": "Native API fixture, not stock Pi"}) + "\n")
    expected = {"prompt": "LOGONOMIC_PROVIDER_CHAT_INPUT_" + fixture_id,
                "assistant_text": assistant_text(fixture_id),
                "terminal_input": "LOGONOMIC_PROVIDER_CHAT_TERMINAL_" + fixture_id,
                "switch_input": "/new", "selection_after_switch": "retire", "discovery_after_switch": "replacement"}
    configuration = directory / "fixture.json"
    log = directory / "native-events.jsonl"
    configuration.write_text(json.dumps({"fixture_id": fixture_id, "log": str(log), "expected": expected}) + "\n")
    native_arguments = ["--offline", "--model", "native-fixture", "--thinking", "off"]
    arguments = [str(node), str(entry), *native_arguments]
    launcher = " ".join('"' + value.replace('"', '"""') + '"' for value in arguments)
    ready = {"launcher": {"script_body": launcher, "runner_key": "direct",
                          "environment": {"PI_CODING_AGENT_DIR": str(profile)}},
             "working_directory": str(workspace), "expected": expected,
             "native_lookup": {"node": node_identity, "entry": file_identity(entry)}}

    def rows(kind):
        return [row for row in read_records(log) if row.get("kind") == kind]

    def assert_scenario(request):
        startups = rows("startup")
        launches, activations = rows("launch"), rows("activation")
        rich, terminal, switches = rows("rich_input"), rows("terminal_input"), rows("switch")
        if len(startups) != 1 or len(launches) != 1 or len(activations) != 2 or len(rich) != 1 or len(terminal) != 1 or len(switches) != 1:
            raise ValueError("Pi fixture did not witness exactly one original launch, input pair and activation replacement")
        startup = startups[0]
        runtime = startup["node"]
        if (runtime.get("resolved_path") != node_identity["resolved_path"] or
                runtime.get("sha256") != node_identity["sha256"] or runtime.get("header_hex") != "7f454c46" or
                startup["entry"] != str(entry.resolve()) or startup["cwd"] != str(workspace) or
                startup["pid"] != launches[0]["pid"] or startup["argv"] != launches[0]["argv"] or
                startup["argv"] != ["--extension", launches[0]["extension"], *native_arguments]):
            raise ValueError("Original Pi fixture changed the selected runtime, entry, workspace or native arguments")
        original = activations[0]["session_id"]
        if (rich[0]["session_id"] != original or rich[0]["content"] != [{"type": "text", "text": expected["prompt"]}] or
                rich[0]["options"] != {"deliverAs": "followUp", "expandPromptTemplates": False} or
                terminal[0]["session_id"] != original or terminal[0]["text"] != expected["terminal_input"] or
                switches[0]["from"] != original or switches[0]["to"] != activations[1]["session_id"] or
                original == activations[1]["session_id"]):
            raise ValueError("Pi native API input or lifecycle identity changed")
        asset = options.package_directory / "assets/logonomic-pi.mjs"
        if launches[0]["extension_sha256"] != hashlib.sha256(asset.read_bytes()).hexdigest():
            raise ValueError("Original Pi fixture did not load the actual packaged managed extension")
        return {"native_pid": launches[0]["pid"], "original_native_session": original,
                "replacement_native_session": activations[1]["session_id"], "rich_inputs": rich,
                "terminal_inputs": terminal, "switches": switches, "startup": startup, "launch": launches[0]}

    def finish(request):
        launches = rows("launch")
        if len(launches) != 1 or not rows("shutdown_started"):
            raise ValueError("Pi fixture did not witness native shutdown")
        pid = launches[0]["pid"]
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return {"native_pid": pid, "native_process_gone": True, "shutdown": rows("shutdown_started")}
        raise ValueError("Original Pi fixture process survived application quit")

    return run_peer("pi", options, ready, assert_scenario, finish, lambda: None)


if __name__ == "__main__":
    raise SystemExit(main())
