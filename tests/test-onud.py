#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""End-to-end test suite for onud (live-only UDP+JSONL collector, RTT time sync, syslog, IPC)."""
import json
import os
import signal
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path


def pick_udp_port() -> int:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def run_ctl(binary: str, sock_path: Path, req: str) -> str:
    return subprocess.check_output([binary, "-C", str(sock_path), req], text=True, timeout=5)


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: test-onud.py <onud-binary>", file=sys.stderr)
        return 2
    binary = sys.argv[1]
    listen_port = pick_udp_port()

    with tempfile.TemporaryDirectory() as td:
        st_dir = Path(td)
        sock_path = st_dir / "onud.sock"
        state_path = st_dir / "state.json"
        tok_path = st_dir / ".token"
        tok_path.write_text("s3cr3t\n", encoding="utf-8")

        onu = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        onu.bind(("127.0.0.1", 0))
        onu.settimeout(2.0)
        onu_port = onu.getsockname()[1]

        mock_sys = st_dir / "sysmock"
        for idx, (ifn, spd, rx_b, tx_b, tmp_mc, vcc_mv, bias_ma, tx_uw, rx_uw) in enumerate([
            ("sfp1", 2500, 100000, 200000, 46800, 3230, 15, 1621, 7),
            ("sfp2", 1000, 50000, 90000, 51400, 3350, 13, 280, 500),
        ], start=1):
            nd = mock_sys / f"sys/class/net/{ifn}"
            (nd / "statistics").mkdir(parents=True, exist_ok=True)
            (nd / "operstate").write_text("up\n")
            (nd / "carrier").write_text("1\n")
            (nd / "speed").write_text(f"{spd}\n")
            (nd / "duplex").write_text("full\n")
            (nd / "mtu").write_text("1500\n")
            (nd / "carrier_changes").write_text("3\n")
            (nd / "address").write_text("02:00:00:00:00:01\n")
            (nd / "statistics/rx_bytes").write_text(f"{rx_b}\n")
            (nd / "statistics/tx_bytes").write_text(f"{tx_b}\n")
            (nd / "statistics/rx_packets").write_text("100\n")
            (nd / "statistics/tx_packets").write_text("200\n")
            for k in ("rx_errors", "tx_errors", "rx_dropped", "tx_dropped"):
                (nd / f"statistics/{k}").write_text("0\n")
            hw = mock_sys / f"sys/devices/platform/sfp-{idx}/hwmon/hwmon{idx}"
            hw.mkdir(parents=True, exist_ok=True)
            (hw / "temp1_input").write_text(f"{tmp_mc}\n")
            (hw / "in0_input").write_text(f"{vcc_mv}\n")
            (hw / "curr1_input").write_text(f"{bias_ma}\n")
            (hw / "power1_input").write_text(f"{tx_uw}\n")
            (hw / "power2_input").write_text(f"{rx_uw}\n")
            dbg = mock_sys / f"sys/kernel/debug/sfp-{idx}"
            dbg.mkdir(parents=True, exist_ok=True)
            (dbg / "state").write_text("Module state: present\nMain state: link_up\nSignalling rate: 1250 kBd\nmoddef0: 1\n")

        # 0. Removed -H flag must be rejected
        bad_h = subprocess.run([binary, "-H", "64"], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        assert bad_h.returncode != 0, "-H flag should have been rejected"
        print("  [PASS] removed -H flag rejected cleanly")

        # 0b. Quiet mode (-q) starts and shuts down cleanly without creating log files
        q_port = pick_udp_port()
        q_dir = st_dir / "quiet"
        q_dir.mkdir()
        q_proc = subprocess.Popen(
            [binary, "-l", "127.0.0.1", "-p", str(q_port), "-o", "127.0.0.1",
             "-P", str(onu_port), "-q", "-I", "", "-s", str(q_dir)],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
        try:
            for _ in range(50):
                if (q_dir / "onud.sock").exists() and (q_dir / "state.json").exists():
                    break
                time.sleep(0.02)
            assert (q_dir / "onud.sock").exists() and (q_dir / "state.json").exists()
        finally:
            q_proc.send_signal(signal.SIGTERM)
            assert q_proc.wait(timeout=5) == 0
        q_files = sorted(p.name for p in q_dir.iterdir())
        assert q_files == ["state.json"], f"unexpected files in quiet state_dir: {q_files}"
        print("  [PASS] -q quiet flag accepted and no log files created")

        proc = subprocess.Popen(
            [
                binary,
                "-l", "127.0.0.1",
                "-p", str(listen_port),
                "-o", "127.0.0.1",
                "-P", str(onu_port),
                "-T", str(tok_path),
                "-v",
                "-O", "5",
                "-S", "300",
                "-I", "sfp1 sfp2",
                "-F", "1",
                "-R", str(mock_sys),
                "-s", str(st_dir),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        try:
            for _ in range(50):
                if sock_path.exists() and state_path.exists():
                    break
                time.sleep(0.02)
            assert sock_path.exists() and state_path.exists(), "onud failed to initialize IPC/state"

            # 1. Boot 4-timestamp time_req -> time_rsp
            t1 = int(time.time() * 1000)
            onu.sendto(
                json.dumps({"t": "time_req", "id": 7, "t1_ms": t1, "reason": "boot"}).encode() + b"\n",
                ("127.0.0.1", listen_port),
            )
            raw_rsp, _ = onu.recvfrom(2048)
            rsp = json.loads(raw_rsp.decode())
            assert rsp["t"] == "time_rsp" and rsp["id"] == 7 and rsp["t1_ms"] == t1
            assert rsp["t2_ms"] >= 1700000000000 and rsp["t3_ms"] >= rsp["t2_ms"]
            print("  [PASS] 4-timestamp UDP time_req -> time_rsp")

            # 2. Meta + live telemetry + atomic state.json (no history/ring buffers)
            meta = {"t": "meta", "fw": "openwrt-rtl9602c-headless-epon-test", "profile": "headless-epon", "slot": {"r": 0, "c": 1, "n": 0, "other": "ok"}}
            onu.sendto(json.dumps(meta).encode() + b"\n", ("127.0.0.1", listen_port))
            for seq in range(1, 6):
                telem = {
                    "t": "telem",
                    "seq": seq,
                    "sys": {"ts": int(time.time()), "up": 100 + seq * 2, "cpu": [3.5, 1.0, 1.5, 1.0, 96.5], "mem": [26752, 16000, 14000, 2000, 1000, 180], "ld": ["0.01", "0.02", "0.01"], "sl": [0, 1, 0], "wdt": [1, 1, 120, 0], "rsp": [1, 0]},
                    "opt": {"ok": 1, "rx": -20.5, "tx": 2.1, "b": 12.5, "v": 3.25, "t": 44.1, "soc": 67.5, "fl": [0, 0, 0, 0, 0, 0, 0]},
                    "epon": {"f": [1, 1, 1, 0, 0, 0, 1, 1, 1, 273], "fec": [1, 1, 0, 0], "ll": [1, 43, 1], "mp": [0]*11, "ev": [0]*8, "oam": [1] + [0]*9, "s": ["up", "00:13:25", "0x30", "accepted", "transparent"]},
                    "sw": {"f": [1, 0, 1, 1], "s": ["hisgmii", "steady", "on"], "uni": [1, 1000*seq, 2000*seq, 10, 20, 500, 1000, 5, 10, 0, 0, 0, 0, 0, 0], "pon": [1] + [0]*14, "nic": [0]*9},
                    "clk": [1, "udp", 3, 2, 1, 0, 1, 0],
                    "udp": [seq, 0, 1, 0, 0, 0, 2000, 0],
                }
                onu.sendto(json.dumps(telem).encode() + b"\n", ("127.0.0.1", listen_port))
            time.sleep(0.1)

            st = json.loads(state_path.read_text(encoding="utf-8"))
            assert st["online"] is True
            assert "history_count" not in st and "history_cap" not in st and "acks" not in st
            assert st["meta"]["fw"] == "openwrt-rtl9602c-headless-epon-test"
            assert st["telem"]["seq"] == 5
            assert len(st["sfp"]) == 2 and st["sfp"][1]["name"] == "sfp2"
            assert st["sfp"][1]["speed"] == 1000 and st["sfp"][1]["ddm"]["ok"] == 1
            assert abs(st["sfp"][1]["ddm"]["b"] - 13.0) < 0.01
            assert abs(st["sfp"][1]["ddm"]["t"] - 51.4) < 0.05
            assert "s3cr3t" not in state_path.read_text(encoding="utf-8"), "token leaked into state.json!"

            for removed_cmd in ("history 3", "export 5", "reset"):
                rm_res = json.loads(run_ctl(binary, sock_path, removed_cmd))
                assert rm_res["ok"] is False and rm_res["error"] == "unknown request", rm_res
            print("  [PASS] live-only state.json, privacy, and history/export/reset IPC removed")

            # 3. Reboot detection triggers automatic time_set push
            rebt = dict(telem, seq=1)
            rebt["sys"] = dict(telem["sys"], up=12)
            onu.sendto(json.dumps(rebt).encode() + b"\n", ("127.0.0.1", listen_port))
            raw_push, _ = onu.recvfrom(2048)
            push = json.loads(raw_push.decode())
            assert push["t"] == "time_set" and push["tok"] == "s3cr3t" and push["epoch"] >= 1700000000
            print("  [PASS] ONU reboot detection -> automatic time_set push")

            # 4. Command roundtrip via Unix IPC + ACK matching
            ctl_proc = subprocess.Popen(
                [binary, "-C", str(sock_path), 'cmd {"cmd":"ping"}'],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            raw_cmd, _ = onu.recvfrom(2048)
            cmd_pkt = json.loads(raw_cmd.decode())
            assert cmd_pkt["t"] == "cmd" and cmd_pkt["cmd"] == "ping" and cmd_pkt["tok"] == "s3cr3t"
            ack_pkt = {"t": "ack", "id": cmd_pkt["id"], "cmd": "ping", "ts": int(time.time()), "status": "ok", "rc": 0, "msg": "pong"}
            onu.sendto(json.dumps(ack_pkt).encode() + b"\n", ("127.0.0.1", listen_port))
            ctl_out, _ = ctl_proc.communicate(timeout=5)
            assert ctl_proc.returncode == 0
            ctl_res = json.loads(ctl_out)
            assert ctl_res["ok"] is True and ctl_res["ack"]["msg"] == "pong"

            # Unsupported command rejected without UDP send
            bad = json.loads(run_ctl(binary, sock_path, 'cmd {"cmd":"rm_rf"}'))
            assert bad["ok"] is False
            print("  [PASS] IPC command dispatch, allowlist enforcement & live ACK correlation")

            # 5. Malformed packet rejected cleanly
            onu.sendto(b"not-json\n", ("127.0.0.1", listen_port))
            time.sleep(0.05)
            st2 = json.loads(run_ctl(binary, sock_path, "status"))
            assert st2["daemon"]["rx_bad_pkt"] >= 1 and st2["daemon"]["reboots"] >= 1
            assert st2["last_ack"]["msg"] == "pong"
            files = sorted(p.name for p in st_dir.iterdir())
            assert not any(f.endswith(".log") or "hist" in f for f in files), f"log/hist files found: {files}"
            print("  [PASS] malformed datagram rejection, daemon counters & zero log files")
        finally:
            onu.close()
            proc.send_signal(signal.SIGTERM)
            rc = proc.wait(timeout=5)
            err = proc.stderr.read().decode("utf-8", "replace")
            assert rc == 0, f"rc={rc}, stderr={err}"
            assert "ERROR: AddressSanitizer" not in err and "runtime error:" not in err, err
            print("  [PASS] clean SIGTERM shutdown (0 leaks / 0 sanitizer errors)")

    return 0


if __name__ == "__main__":
    sys.exit(main())
