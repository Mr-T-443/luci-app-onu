# luci-app-onu

Native OpenWrt 25.12 LuCI application and zero-broker C11 UDP+JSONL telemetry, clock-sync, and remote-management daemon (`onud`) for RTL9602C SFP ONU sticks running [`rtl9602c-openwrt`](https://github.com/Mr-T-443/rtl9602c-openwrt) (`PROFILE=headless-epon`).

## Architecture

- **`onud` (`/usr/sbin/onud`, single-binary C11 daemon):**
  - Binds UDP (default `0.0.0.0:4177`), validates ONU source IPv4 (default `192.168.0.1`) and optional shared command token.
  - Responds immediately to `{"t":"time_req"}` with 4-timestamp RTT-compensated `{"t":"time_rsp"}` (Stratum 3 when router `adjtimex()` is synchronized, Stratum 6 otherwise) and pushes `{"t":"time_set"}` automatically on ONU reboot detection and every `time_push_s` (default `3600` s).
  - Keeps live-only state in memory with **zero history storage, zero log files, and zero NVMe/flash wear**.
  - Serves `status`, `sync_time`, and allowlisted remote commands (`ping`, `status`, `meta`, `pause`, `resume`, `set_interval`, `sync_time`, `set_time`, `oamd_restart`, `oamd_trace`, `slot_refresh`, `commit_slot`, `diag_logs`, `reboot`) over `/var/run/onu/onud.sock` with live ACK correlation; logs to OpenWrt syslog (`logread`) controlled by `verbose_log` (`-v`/`-q`).
- **Native OpenWrt 25.12 LuCI (`ucode` + `rpcd` + JS):**
  - UCI `/etc/config/onu` + `procd` `/etc/init.d/onud` with automatic `fw4` UDP firewall rule management (`Allow-SFP-ONU-UDP`).
  - `rpcd` `ucode` object `luci.onu` (`/usr/share/rpcd/ucode/luci.onu`) + ACL (`/usr/share/rpcd/acl.d/luci-app-onu.json`).
  - **Status → SFP ONU → Dashboard**: Live KPI cards with ephemeral browser-memory SVG sparklines (cleared on refresh/close; zero persistent storage), SFF-8472 optics & DDM alarm limits, EPON/MPCP/OAM/FEC, Host SerDes & UNI/PON switch MIBs, NIC/`br0`, watchdog/respawn, clock sync, remote commands + confirmation modals, and ACK console.
  - **Status → SFP ONU → Configuration**: Native CBI form for ONU IP, ports, optional shared token, offline timeout, time push interval, verbose syslog logging toggle (`verbose_log`), and `fw4` rule toggle.
  - **Status → Overview** (`25_onu.js`): Compact live summary card.

## Performance (`onud` on ARM64 Cortex-A53)

Measured over `50,000` real-schema `775 B` telemetry UDP frames + `5,000` state JSON snapshots (3 interleaved runs + `perf stat` hardware PMUs):

| Build | Median Latency | User Instructions | Branches | Speedup |
| --- | ---: | ---: | ---: | ---: |
| Baseline (`-O2`, `snprintf`/`strstr`) | `6,180 ns/pkt` | `522,209,419` | `67,633,283` | `1.00×` |
| Optimized (`-O2`, zero-`snprintf` + zero-copy ring) | `4,720 ns/pkt` | `409,286,578` | `49,315,220` | `1.31×` |
| Optimized + `-flto=auto -ftree-vectorize` (NEON) | **`2,380 ns/pkt`** | **`148,106,156`** | **`9,866,829`** | **`2.60×`** |
| Optimized + PGO + LTO | `2,360 ns/pkt` | `150,882,976` | `7,441,049` | `2.62×` |

## Build & Test

```sh
make audit   # ASan/UBSan + release builds, end-to-end UDP/IPC tests, JS view tests, cppcheck, lizard -C 10, actionlint
```

## Host SFP Cage Monitoring (`sfp1` & `sfp2`) & LuCI Refresh

* **Direct Kernel SFP Telemetry (`src/sfp.c`):** `onud` natively reads SFF-8472 A0h/A2h EEPROM identity, factory thresholds, and live 22-byte DDM via `SIOCETHTOOL` (`ETHTOOL_GMODULEINFO` / `ETHTOOL_GMODULEEEPROM`, with automatic `/sys/devices/platform/sfp-N/hwmon` fallback), `/sys/class/net/sfp*` link/throughput/error counters, and `/sys/kernel/debug/sfp-N/state` (signalling rate, module/main state, `moddef0`) — zero `ethtool` binary or `libm` dependency.
* **Native LuCI Refresh Integration:** By default (`ui_refresh_s = 0`), the dashboard calls `poll.add(fn)` without a hardcoded interval so it automatically obeys OpenWrt LuCI's global refresh interval (`L.env.pollinterval`) and top-bar **Auto Refresh** toggle. A custom override (`1..60` s) is configurable under **Status → SFP ONU → Configuration → Clock & WebUI**.
* **SFF-8472 Laser Bias Normalization & Clock Drift:** Normalizes legacy 1000× bias telemetry (`15100 → 15.100 mA`) for backward compatibility with older stick builds, and sets default periodic `time_push_s = 300` s (5 min) to keep RTL9602C wall-clock drift under 1 s.

---

## License & Credits

Repository license: **`GPL-2.0-or-later`** (see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE)).

### Reusing This Repository
If you fork, redistribute, or bundle `luci-app-onu` in firmware or packages, please keep all copyright and license notices intact (required under GPL-2.0) and credit **Mr-T-443** with a link to [`Mr-T-443/luci-app-onu`](https://github.com/Mr-T-443/luci-app-onu) and any issues or discussions you reference.

### Credits
- **[OpenWrt](https://github.com/openwrt/openwrt)** & **[LuCI](https://github.com/openwrt/luci)** — OpenWrt 25.12 `ucode`, `rpcd`, and JS UI framework.
- Companion projects: [`rtl9602c-openwrt`](https://github.com/Mr-T-443/rtl9602c-openwrt) and [`digisol-gr6011-openwrt`](https://github.com/Mr-T-443/digisol-gr6011-openwrt).
