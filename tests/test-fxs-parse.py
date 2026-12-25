#!/usr/bin/env python3
"""Regression test for ucode FXS status regexes in root/usr/share/rpcd/ucode/luci.onu."""
import pathlib
import re
import sys

SAMPLE = (
    "state=IDLE (3) fw_loaded=1 linefeed=STANDBY (1) hook=on-hook fault=NONE (0)\n"
    "prod_id=0x0000 hw_rev=0x0001 fw_ver=0x02010300\n"
    "io_mode_en=0x000050d0 sds_cfg=0x0000000c\n"
    "rx_overruns=2 tx_underruns=1 dma_errors=0\n"
)

UCODE_PATH = pathlib.Path(__file__).resolve().parent.parent / "root/usr/share/rpcd/ucode/luci.onu"
src = UCODE_PATH.read_text(encoding="utf-8")

# Must not contain non-POSIX \s inside regexp() strings
assert "regexp(`${key}=([^\\\\s]+)`)" not in src, "old greedy regexp() bug still present"

# Extract every /.../ pattern from parse_fxs_status() and verify exact matches against SAMPLE
fn_m = re.search(r"function parse_fxs_status\(raw\)\s*\{.*?\n\}", src, re.S)
assert fn_m, "parse_fxs_status() not found"
fn_body = fn_m.group(0)

# Map ucode field -> extracted regex literal
fields = {}
for m in re.finditer(r"(\w+):\s*match_(?:str|int)\(txt,\s*/(.+?)/\)", fn_body):
    fields[m.group(1)] = m.group(2)

expected = {
    "state": "IDLE (3)",
    "fw_loaded": "1",
    "linefeed": "STANDBY (1)",
    "hook": "on-hook",
    "fault": "NONE (0)",
    "prod_id": "0x0000",
    "hw_rev": "0x0001",
    "fw_ver": "0x02010300",
    "io_mode_en": "0x000050d0",
    "sds_cfg": "0x0000000c",
    "rx_overruns": "2",
    "tx_underruns": "1",
    "dma_errors": "0",
}

for k, exp in expected.items():
    assert k in fields, f"missing field {k} in parse_fxs_status()"
    rx = fields[k]
    assert "\\s" not in rx, f"POSIX-unsafe \\s in regex for {k}: {rx}"
    mm = re.search(rx, SAMPLE)
    assert mm, f"regex for {k} failed to match: {rx}"
    got = mm.group(1).strip()
    assert "\n" not in got and got == exp, f"{k}: got {got!r}, expected {exp!r}"

# Also verify off-hook / fault single-token edge case
alt = "state=OFFHOOK (4) fw_loaded=0 linefeed=ACTIVE (2) hook=off-hook fault=CAL_TIMEOUT (1)\nfw_ver=0x00000000\nrx_overruns=0 tx_underruns=0 dma_errors=0\n"
assert re.search(fields["state"], alt).group(1) == "OFFHOOK (4)"
assert re.search(fields["hook"], alt).group(1) == "off-hook"
assert re.search(fields["fault"], alt).group(1) == "CAL_TIMEOUT (1)"
assert re.search(fields["fw_loaded"], alt).group(1) == "0"

# CRLF and empty/missing input edge cases must not bleed across lines or crash
crlf = "state=IDLE (3)\r\nhook=on-hook\r\nfault=NONE (0)\r\n"
assert re.search(fields["state"], crlf).group(1) == "IDLE (3)"
assert re.search(fields["hook"], crlf).group(1) == "on-hook"
assert re.search(fields["fault"], crlf).group(1) == "NONE (0)"
for k, rx in fields.items():
    assert re.search(rx, "") is None, f"{k} unexpectedly matched empty input"

# Also validate parse_dxs_debugfs() fallback regexes (POSIX-safe, normal + faulted)
dxs_m = re.search(r"function parse_dxs_debugfs\(raw\)\s*\{.*?\n\}", src, re.S)
assert dxs_m, "parse_dxs_debugfs() not found"
dxs_body = dxs_m.group(0)
dxs_patterns = re.findall(r"match_(?:str|int)\(txt,\s*/(.+?)/\)", dxs_body)
assert len(dxs_patterns) == 6, f"expected 6 regexes in parse_dxs_debugfs(), got {len(dxs_patterns)}"
for rx in dxs_patterns:
    assert "\\s" not in rx, f"POSIX-unsafe \\s in parse_dxs_debugfs regex: {rx}"
dxs_sample = "cal_done=1 fault_latched=0 linefeed=STANDBY fw_size=4096 fw_ver=0x02010300 io_mode_en=0x000050d0\n"
dxs_expected = ["1", "0", "STANDBY", "4096", "0x02010300", "0x000050d0"]
for rx, exp in zip(dxs_patterns, dxs_expected):
    mm = re.search(rx, dxs_sample)
    assert mm and mm.group(1) == exp, f"dxs regex {rx!r}: expected {exp!r}, got {mm and mm.group(1)!r}"
dxs_fault = "cal_done=0 fault_latched=1 linefeed=DISABLED fw_size=0\n"
assert re.search(dxs_patterns[0], dxs_fault).group(1) == "0"
assert re.search(dxs_patterns[1], dxs_fault).group(1) == "1"
assert re.search(dxs_patterns[2], dxs_fault).group(1) == "DISABLED"
assert re.search(dxs_patterns[3], dxs_fault).group(1) == "0"
assert re.search(dxs_patterns[4], dxs_fault) is None

# Verify balanced braces/parens in luci.onu
assert src.count("{") == src.count("}"), "unbalanced braces in luci.onu"
assert src.count("(") == src.count(")"), "unbalanced parens in luci.onu"
print("  [PASS] luci.onu FXS & DXS fallback multiline regex regression test (13+6 fields + edge cases)")
