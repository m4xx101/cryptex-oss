from __future__ import annotations

import json
import subprocess
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parent.parent


def run_cli(*args: str, input_text: str | None = None, entrypoint: str = "cryptex-cli") -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["uv", "run", entrypoint, *args],
        cwd=PROJECT_ROOT,
        input=input_text,
        text=True,
        encoding="utf-8",
        capture_output=True,
        check=False,
    )


def parse_json_output(process: subprocess.CompletedProcess[str]):
    assert process.returncode == 0, process.stderr
    return json.loads(process.stdout)


def test_list_json_exposes_large_catalog() -> None:
    process = run_cli("list", "--json")
    payload = parse_json_output(process)
    keys = {item["key"] for item in payload}
    assert len(payload) >= 150
    assert "base64" in keys
    assert "caesar" in keys


def test_inspect_includes_transform_options() -> None:
    process = run_cli("inspect", "caesar", "--json")
    payload = parse_json_output(process)
    assert payload["key"] == "caesar"
    assert any(option["id"] == "shift" for option in payload["options"])


def test_encode_and_decode_round_trip() -> None:
    encoded = run_cli("encode", "--transform", "base64", "--text", "Hello World")
    assert encoded.returncode == 0, encoded.stderr
    assert encoded.stdout.strip() == "SGVsbG8gV29ybGQ="

    decoded = run_cli("decode", "--transform", "base64", "--text", encoded.stdout.strip())
    assert decoded.returncode == 0, decoded.stderr
    assert decoded.stdout.strip() == "Hello World"


def test_encode_supports_transform_options() -> None:
    process = run_cli(
        "encode",
        "--transform",
        "binary",
        "--text",
        "Hi",
        "--option",
        "byteSpacing=false",
    )
    assert process.returncode == 0, process.stderr
    assert process.stdout.strip() == "0100100001101001"


def test_auto_decode_uses_universal_decoder() -> None:
    process = run_cli("auto-decode", "--text", "SGVsbG8=", "--json")
    payload = parse_json_output(process)
    assert payload["text"] == "Hello"
    assert payload["method"] == "Base64"


def test_agent_can_route_simple_encode_request() -> None:
    process = run_cli("agent", "encode 'Hello' as base64")
    assert process.returncode == 0, process.stderr
    assert process.stdout.strip() == "SGVsbG8="


def test_agent_can_route_decode_request_with_options() -> None:
    process = run_cli("agent", "decode 'Fyyfhp fy ifbs' from caesar shift 5")
    assert process.returncode == 0, process.stderr
    assert process.stdout.strip() == "Attack at dawn"


def test_agent_can_chain_steps() -> None:
    process = run_cli("agent", "encode 'Hi' as base64 then decode from base64", "--json")
    payload = parse_json_output(process)
    assert payload["final_output"] == "Hi"
    assert len(payload["outputs"]) == 2


def test_slash_command_encodes_text() -> None:
    process = run_cli("/base64", "Hello")
    assert process.returncode == 0, process.stderr
    assert process.stdout.strip() == "SGVsbG8="


def test_slash_command_decodes_text() -> None:
    process = run_cli("/base64", "--decode", "SGVsbG8=")
    assert process.returncode == 0, process.stderr
    assert process.stdout.strip() == "Hello"


def test_slash_command_supports_transform_flags() -> None:
    process = run_cli("/caesar", "--shift", "5", "Attack", "at", "dawn")
    assert process.returncode == 0, process.stderr
    assert process.stdout.strip() == "Fyyfhp fy ifbs"


def test_slash_command_supports_inspect() -> None:
    process = run_cli("/inspect", "caesar", "--json")
    payload = parse_json_output(process)
    assert payload["key"] == "caesar"


def test_unicode_transform_round_trip() -> None:
    encoded = run_cli("encode", "--transform", "fullwidth", "--text", "Hello 123")
    assert encoded.returncode == 0, encoded.stderr
    assert encoded.stdout.strip() == "Ｈｅｌｌｏ\u3000１２３"

    decoded = run_cli("decode", "--transform", "fullwidth", "--text", encoded.stdout.strip())
    assert decoded.returncode == 0, decoded.stderr
    assert decoded.stdout.strip() == "Hello 123"


def test_emoji_speak_and_randomizer_run_without_legacy_missing_globals() -> None:
    emoji_proc = run_cli("encode", "--transform", "emoji_speak", "--text", "happy dog 7")
    assert emoji_proc.returncode == 0, emoji_proc.stderr
    assert emoji_proc.stderr.strip() == ""
    assert "7️⃣" in emoji_proc.stdout
    assert emoji_proc.stdout.strip() != "happy dog 7️⃣"

    random_proc = run_cli("encode", "--transform", "randomizer", "--text", "Attack at dawn")
    assert random_proc.returncode == 0, random_proc.stderr
    assert random_proc.stderr.strip() == ""
    assert len(random_proc.stdout.strip()) > 0


def test_cryptex_entrypoint_alias_remains_supported() -> None:
    process = run_cli("list", "--json", entrypoint="cryptex")
    payload = parse_json_output(process)
    assert len(payload) >= 150

