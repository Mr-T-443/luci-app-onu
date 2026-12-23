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

# Verify balanced braces/parens in luci.onu
assert src.count("{") == src.count("}"), "unbalanced braces in luci.onu"
assert src.count("(") == src.count(")"), "unbalanced parens in luci.onu"
print("  [PASS] luci.onu FXS multiline regex regression test (13 fields + edge cases)")
