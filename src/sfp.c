/* SPDX-License-Identifier: GPL-2.0-or-later */
/*
 * Native Linux host SFP cage monitor (sfp1, sfp2, ...):
 * - Direct SIOCETHTOOL (ETHTOOL_GMODULEINFO + ETHTOOL_GMODULEEEPROM) SFF-8472 EEPROM & DDM
 * - Automatic hwmon fallback (/sys/devices/platform/sfp-N/hwmon/hwmon*)
 * - Kernel netdev link attributes & traffic counters (/sys/class/net/<iface>)
 * - Kernel SFP state machine (/sys/kernel/debug/sfp-N/state)
 * Zero external binaries, zero libm dependency, CCN <= 10.
 */
#define _GNU_SOURCE
#include "onud.h"

#include <ctype.h>
#include <dirent.h>
#include <fcntl.h>
#include <linux/ethtool.h>
#include <linux/sockios.h>
#include <net/if.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <unistd.h>

struct sfp_jbuf {
	char *buf;
	size_t cap;
	size_t len;
};

#define SJ_LIT(b, lit) sj_raw((b), (lit), sizeof(lit) - 1)

static uint16_t be16(const uint8_t *p)
{
	return (uint16_t)(((uint16_t)p[0] << 8) | p[1]);
}

static int32_t raw_temp_mc(uint16_t w)
{
	return (int32_t)(((int64_t)(int16_t)w * 1000LL) / 256LL);
}

static int highest_bit32(uint32_t x)
{
	int n = -1;

	while (x) {
		n++;
		x >>= 1;
	}
	return n;
}

static int64_t log2_q30(uint32_t x)
{
	int e = highest_bit32(x);
	uint32_t m = x << (31 - e);
	int64_t r = (int64_t)e << 30;
	int i;

	for (i = 0; i < 30; i++) {
		uint64_t sq = ((uint64_t)m * (uint64_t)m) >> 31;

		if (sq >> 32) {
			sq >>= 1;
			r += (uint32_t)1U << (29 - i);
		}
		m = (uint32_t)sq;
	}
	return r;
}

static int32_t uw10_to_mdbm(uint32_t raw_uw10)
{
	int64_t l2, l10_q30;

	if (raw_uw10 == 0)
		return -99000;
	l2 = log2_q30(raw_uw10);
	l10_q30 = ((l2 * 323228497LL + (1LL << 29)) >> 30) - ((int64_t)4 << 30);
	return (int32_t)((l10_q30 * 10000LL + (1LL << 29)) >> 30);
}

static void trim_copy(char *dst, size_t dsz, const char *src)
{
	size_t n;

	if (!dst || dsz == 0)
		return;
	dst[0] = '\0';
	if (!src)
		return;
	while (*src == ' ' || *src == '\t')
		src++;
	n = strcspn(src, "\r\n");
	while (n > 0 && (src[n - 1] == ' ' || src[n - 1] == '\t'))
		n--;
	if (n >= dsz)
		n = dsz - 1;
	memcpy(dst, src, n);
	dst[n] = '\0';
}

static void trim_ascii_n(char *dst, size_t dsz, const uint8_t *src, size_t n)
{
	size_t i;

	while (n > 0 && (src[n - 1] == ' ' || src[n - 1] == '\0'))
		n--;
	if (n >= dsz)
		n = dsz - 1;
	for (i = 0; i < n; i++)
		dst[i] = (src[i] >= 0x20 && src[i] < 0x7f) ? (char)src[i] : ' ';
	dst[n] = '\0';
}

static int read_sys_file(const char *root, const char *rel, char *buf, size_t sz)
{
	char path[256];
	int fd;
	ssize_t n;

	if (root && root[0])
		snprintf(path, sizeof(path), "%s%s", root, rel);
	else
		snprintf(path, sizeof(path), "%s", rel);
	fd = open(path, O_RDONLY | O_CLOEXEC);
	if (fd < 0)
		return -1;
	n = read(fd, buf, sz - 1);
	close(fd);
	if (n < 0)
		return -1;
	buf[n] = '\0';
	return (int)n;
}

static bool read_sys_u64(const char *root, const char *rel, uint64_t *out)
{
	char buf[48];

	if (read_sys_file(root, rel, buf, sizeof(buf)) <= 0)
		return false;
	*out = strtoull(buf, NULL, 10);
	return true;
}

static bool read_sys_i32(const char *root, const char *rel, int32_t *out)
{
	char buf[48];

	if (read_sys_file(root, rel, buf, sizeof(buf)) <= 0)
		return false;
	*out = (int32_t)strtol(buf, NULL, 10);
	return true;
}

static int parse_cage_num(const char *name)
{
	const char *p = name;

	while (*p && !isdigit((unsigned char)*p))
		p++;
	return *p ? atoi(p) : 0;
}

static const char *connector_name(uint8_t code)
{
	if (code == 0x01) return "SC";
	if (code == 0x07) return "LC";
	if (code == 0x0b) return "Optical Pigtail";
	if (code == 0x21) return "Copper Pigtail";
	if (code == 0x22) return "RJ45";
	if (code == 0x00) return "Unknown";
	return "Other";
}

static void add_sfp_iface(struct onud_state *s, const char *name)
{
	struct sfp_port *p;

	if (!name[0] || s->sfp_count >= ONUD_MAX_SFP)
		return;
	p = &s->sfps[s->sfp_count];
	memset(p, 0, sizeof(*p));
	snprintf(p->name, sizeof(p->name), "%.15s", name);
	p->cage_num = parse_cage_num(name);
	p->moddef0 = -1;
	trim_copy(p->operstate, sizeof(p->operstate), "unknown");
	trim_copy(p->duplex, sizeof(p->duplex), "unknown");
	trim_copy(p->connector, sizeof(p->connector), "Unknown");
	p->hist_cap = s->hist_cap ? s->hist_cap : ONUD_DEF_HISTORY;
	p->hist = calloc(p->hist_cap, sizeof(*p->hist));
	if (!p->hist)
		p->hist_cap = 0;
	s->sfp_count++;
}

static bool is_sep(char c)
{
	return c == ' ' || c == ',' || c == '\t';
}

bool sfp_init(struct onud_state *s)
{
	char copy[ONUD_STR_MED];
	char *p, *tok;

	s->sfp_count = 0;
	s->ioctl_fd = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
	if (!s->cfg.sfp_ifaces[0])
		return true;
	snprintf(copy, sizeof(copy), "%s", s->cfg.sfp_ifaces);
	p = copy;
	while (*p && s->sfp_count < ONUD_MAX_SFP) {
		while (is_sep(*p))
			p++;
		if (!*p)
			break;
		tok = p;
		while (*p && !is_sep(*p))
			p++;
		if (*p)
			*p++ = '\0';
		add_sfp_iface(s, tok);
	}
	return true;
}

void sfp_free(struct onud_state *s)
{
	uint32_t i;

	for (i = 0; i < s->sfp_count; i++) {
		free(s->sfps[i].hist);
		s->sfps[i].hist = NULL;
	}
	s->sfp_count = 0;
	if (s->ioctl_fd >= 0) {
		close(s->ioctl_fd);
		s->ioctl_fd = -1;
	}
}

static bool ethtool_read_range(int fd, const char *ifname, uint32_t off, uint32_t len, uint8_t *out)
{
	struct ifreq ifr;
	struct {
		struct ethtool_eeprom hdr;
		uint8_t data[128];
	} req;

	if (fd < 0 || len == 0 || len > sizeof(req.data))
		return false;
	memset(&ifr, 0, sizeof(ifr));
	memset(&req, 0, sizeof(req));
	snprintf(ifr.ifr_name, sizeof(ifr.ifr_name), "%s", ifname);
	req.hdr.cmd = ETHTOOL_GMODULEEEPROM;
	req.hdr.offset = off;
	req.hdr.len = len;
	ifr.ifr_data = (char *)&req.hdr;
	if (ioctl(fd, SIOCETHTOOL, &ifr) != 0)
		return false;
	memcpy(out, req.data, len);
	return true;
}

static void parse_a0_id(struct sfp_port *p, const uint8_t *a0)
{
	trim_ascii_n(p->vendor, sizeof(p->vendor), a0 + 20, 16);
	trim_ascii_n(p->part, sizeof(p->part), a0 + 40, 16);
	trim_ascii_n(p->rev, sizeof(p->rev), a0 + 56, 4);
	trim_ascii_n(p->date, sizeof(p->date), a0 + 84, 6);
	snprintf(p->oui, sizeof(p->oui), "%02x:%02x:%02x", a0[37], a0[38], a0[39]);
	trim_copy(p->connector, sizeof(p->connector), connector_name(a0[2]));
	p->bitrate_mbps = (uint32_t)a0[12] * 100U;
	p->smf_km = a0[14];
	p->om2_m = (uint16_t)a0[16] * 10U;
	p->om1_m = (uint16_t)a0[17] * 10U;
	p->wavelength_nm = be16(a0 + 60);
	p->ddm_type = a0[92];
	p->eeprom_ok = true;
}

static void parse_a2_limits(struct sfp_port *p, const uint8_t *a2)
{
	p->lim_ok = true;
	p->t_hi_mc = raw_temp_mc(be16(a2 + 0));
	p->t_lo_mc = raw_temp_mc(be16(a2 + 2));
	p->v_hi_mv = (int32_t)(be16(a2 + 8) / 10U);
	p->v_lo_mv = (int32_t)(be16(a2 + 10) / 10U);
	p->b_hi_ua = (int32_t)be16(a2 + 16) * 2;
	p->tx_hi_mdbm = uw10_to_mdbm(be16(a2 + 24));
	p->tx_lo_mdbm = uw10_to_mdbm(be16(a2 + 26));
	p->rx_hi_mdbm = uw10_to_mdbm(be16(a2 + 32));
	p->rx_lo_mdbm = uw10_to_mdbm(be16(a2 + 34));
}

static void poll_eeprom_id(struct onud_state *s, struct sfp_port *p)
{
	struct ifreq ifr;
	struct ethtool_modinfo mi;
	uint8_t a0[96], lim[40];

	if (s->cfg.sys_root[0] || s->ioctl_fd < 0)
		return;
	memset(&ifr, 0, sizeof(ifr));
	memset(&mi, 0, sizeof(mi));
	snprintf(ifr.ifr_name, sizeof(ifr.ifr_name), "%s", p->name);
	mi.cmd = ETHTOOL_GMODULEINFO;
	ifr.ifr_data = (char *)&mi;
	if (ioctl(s->ioctl_fd, SIOCETHTOOL, &ifr) != 0 || mi.eeprom_len < 96) {
		p->eeprom_ok = false;
		p->lim_ok = false;
		return;
	}
	if (ethtool_read_range(s->ioctl_fd, p->name, 0, 96, a0))
		parse_a0_id(p, a0);
	if (mi.eeprom_len >= 512 && ethtool_read_range(s->ioctl_fd, p->name, 256, 40, lim))
		parse_a2_limits(p, lim);
	p->id_loaded = true;
	p->id_cc = p->carrier_changes;
}

static bool poll_eeprom_ddm(struct onud_state *s, struct sfp_port *p)
{
	uint8_t d[22];
	uint32_t tx_raw, rx_raw;

	if (s->cfg.sys_root[0] || s->ioctl_fd < 0 || !p->eeprom_ok)
		return false;
	if (!ethtool_read_range(s->ioctl_fd, p->name, 352, 22, d))
		return false;
	p->ddm_ok = true;
	p->temp_mc = raw_temp_mc(be16(d + 0));
	p->vcc_mv = (int32_t)(be16(d + 2) / 10U);
	p->bias_ua = (int32_t)be16(d + 4) * 2;
	tx_raw = be16(d + 6);
	rx_raw = be16(d + 8);
	p->tx_valid = tx_raw > 0;
	p->rx_valid = rx_raw > 0;
	p->tx_mdbm = uw10_to_mdbm(tx_raw);
	p->rx_mdbm = uw10_to_mdbm(rx_raw);
	p->status_byte = d[14];
	p->rx_los = (d[14] & 0x02U) != 0;
	p->tx_fault = (d[14] & 0x04U) != 0;
	p->tx_disable = (d[14] & 0x80U) != 0;
	p->alarms = be16(d + 16);
	p->warnings = be16(d + 20);
	return true;
}

static bool find_hwmon_dir(const char *root, int cage_num, char *rel_out, size_t cap)
{
	char base[128], full[256];
	DIR *d;
	struct dirent *de;

	if (cage_num <= 0)
		return false;
	snprintf(base, sizeof(base), "/sys/devices/platform/sfp-%d/hwmon", cage_num);
	if (root && root[0])
		snprintf(full, sizeof(full), "%s%s", root, base);
	else
		snprintf(full, sizeof(full), "%s", base);
	d = opendir(full);
	if (!d)
		return false;
	while ((de = readdir(d)) != NULL) {
		if (strncmp(de->d_name, "hwmon", 5) == 0) {
			snprintf(rel_out, cap, "%.100s/%.31s", base, de->d_name);
			closedir(d);
			return true;
		}
	}
	closedir(d);
	return false;
}

static void poll_hwmon_ddm(const struct onud_state *s, struct sfp_port *p)
{
	char hdir[160], rel[224];
	int32_t v = 0;

	if (!find_hwmon_dir(s->cfg.sys_root, p->cage_num, hdir, sizeof(hdir)))
		return;
	snprintf(rel, sizeof(rel), "%s/temp1_input", hdir);
	if (read_sys_i32(s->cfg.sys_root, rel, &v)) {
		p->temp_mc = v;
		p->ddm_ok = true;
	}
	snprintf(rel, sizeof(rel), "%s/in0_input", hdir);
	if (read_sys_i32(s->cfg.sys_root, rel, &v))
		p->vcc_mv = v;
	snprintf(rel, sizeof(rel), "%s/curr1_input", hdir);
	if (read_sys_i32(s->cfg.sys_root, rel, &v))
		p->bias_ua = v * 1000;
	snprintf(rel, sizeof(rel), "%s/power1_input", hdir);
	if (read_sys_i32(s->cfg.sys_root, rel, &v)) {
		p->tx_valid = v > 0;
		p->tx_mdbm = uw10_to_mdbm((uint32_t)(v > 0 ? v * 10 : 0));
	}
	snprintf(rel, sizeof(rel), "%s/power2_input", hdir);
	if (read_sys_i32(s->cfg.sys_root, rel, &v)) {
		p->rx_valid = v > 0;
		p->rx_mdbm = uw10_to_mdbm((uint32_t)(v > 0 ? v * 10 : 0));
	}
}

static void parse_dbg_line(struct sfp_port *p, const char *ln)
{
	if (strncmp(ln, "Module state: ", 14) == 0)
		trim_copy(p->mod_state, sizeof(p->mod_state), ln + 14);
	else if (strncmp(ln, "Main state: ", 12) == 0)
		trim_copy(p->main_state, sizeof(p->main_state), ln + 12);
	else if (strncmp(ln, "Signalling rate: ", 17) == 0)
		p->sig_rate_kbd = (uint32_t)strtoul(ln + 17, NULL, 10);
	else if (strncmp(ln, "moddef0: ", 9) == 0)
		p->moddef0 = atoi(ln + 9);
}

static void poll_debugfs_state(const struct onud_state *s, struct sfp_port *p)
{
	char rel[96], buf[512], *ln, *nl;

	if (p->cage_num <= 0)
		return;
	snprintf(rel, sizeof(rel), "/sys/kernel/debug/sfp-%d/state", p->cage_num);
	if (read_sys_file(s->cfg.sys_root, rel, buf, sizeof(buf)) <= 0)
		return;
	p->dbg_ok = true;
	for (ln = buf; *ln; ln = nl + 1) {
		nl = strchr(ln, '\n');
		if (nl)
			*nl = '\0';
		parse_dbg_line(p, ln);
		if (!nl)
			break;
	}
}

static uint32_t rate_kbps(uint64_t cur, uint64_t prev, uint64_t dt_ms)
{
	return (dt_ms == 0 || cur <= prev) ? 0U : (uint32_t)(((cur - prev) * 8ULL) / dt_ms);
}

static uint32_t rate_pps(uint64_t cur, uint64_t prev, uint64_t dt_ms)
{
	return (dt_ms == 0 || cur <= prev) ? 0U : (uint32_t)(((cur - prev) * 1000ULL) / dt_ms);
}

static int32_t read_net_i32(const char *root, const char *ifn, const char *attr, int32_t def)
{
	char rel[128];
	int32_t v = def;

	snprintf(rel, sizeof(rel), "/sys/class/net/%s/%s", ifn, attr);
	return read_sys_i32(root, rel, &v) ? v : def;
}

static void read_net_str(const char *root, const char *ifn, const char *attr, char *dst, size_t dsz)
{
	char rel[128], buf[64];

	snprintf(rel, sizeof(rel), "/sys/class/net/%s/%s", ifn, attr);
	if (read_sys_file(root, rel, buf, sizeof(buf)) > 0)
		trim_copy(dst, dsz, buf);
}

static void poll_netdev_link(const struct onud_state *s, struct sfp_port *p)
{
	char rel[128], buf[64];
	int32_t spd, mtu, cc;

	snprintf(rel, sizeof(rel), "/sys/class/net/%s/operstate", p->name);
	if (read_sys_file(s->cfg.sys_root, rel, buf, sizeof(buf)) <= 0) {
		p->present = false;
		return;
	}
	p->present = true;
	trim_copy(p->operstate, sizeof(p->operstate), buf);
	p->carrier = read_net_i32(s->cfg.sys_root, p->name, "carrier", 0) != 0;
	spd = read_net_i32(s->cfg.sys_root, p->name, "speed", 0);
	p->speed_mbps = spd > 0 ? spd : 0;
	mtu = read_net_i32(s->cfg.sys_root, p->name, "mtu", 0);
	if (mtu > 0)
		p->mtu = (uint32_t)mtu;
	cc = read_net_i32(s->cfg.sys_root, p->name, "carrier_changes", -1);
	if (cc >= 0)
		p->carrier_changes = (uint32_t)cc;
	read_net_str(s->cfg.sys_root, p->name, "duplex", p->duplex, sizeof(p->duplex));
	read_net_str(s->cfg.sys_root, p->name, "address", p->mac, sizeof(p->mac));
}

static void poll_netdev_stats(const struct onud_state *s, struct sfp_port *p, uint64_t now_ms)
{
	char rel[128];

	snprintf(rel, sizeof(rel), "/sys/class/net/%s/statistics/rx_bytes", p->name);
	(void)read_sys_u64(s->cfg.sys_root, rel, &p->rx_bytes);
	snprintf(rel, sizeof(rel), "/sys/class/net/%s/statistics/tx_bytes", p->name);
	(void)read_sys_u64(s->cfg.sys_root, rel, &p->tx_bytes);
	snprintf(rel, sizeof(rel), "/sys/class/net/%s/statistics/rx_packets", p->name);
	(void)read_sys_u64(s->cfg.sys_root, rel, &p->rx_pkts);
	snprintf(rel, sizeof(rel), "/sys/class/net/%s/statistics/tx_packets", p->name);
	(void)read_sys_u64(s->cfg.sys_root, rel, &p->tx_pkts);
	snprintf(rel, sizeof(rel), "/sys/class/net/%s/statistics/rx_errors", p->name);
	(void)read_sys_u64(s->cfg.sys_root, rel, &p->rx_err);
	snprintf(rel, sizeof(rel), "/sys/class/net/%s/statistics/tx_errors", p->name);
	(void)read_sys_u64(s->cfg.sys_root, rel, &p->tx_err);
	snprintf(rel, sizeof(rel), "/sys/class/net/%s/statistics/rx_dropped", p->name);
	(void)read_sys_u64(s->cfg.sys_root, rel, &p->rx_drop);
	snprintf(rel, sizeof(rel), "/sys/class/net/%s/statistics/tx_dropped", p->name);
	(void)read_sys_u64(s->cfg.sys_root, rel, &p->tx_drop);

	if (p->prev_stats_ok && now_ms > p->prev_mono_ms) {
		uint64_t dt = now_ms - p->prev_mono_ms;
		p->rx_kbps = rate_kbps(p->rx_bytes, p->prev_rx_b, dt);
		p->tx_kbps = rate_kbps(p->tx_bytes, p->prev_tx_b, dt);
		p->rx_pps = rate_pps(p->rx_pkts, p->prev_rx_p, dt);
		p->tx_pps = rate_pps(p->tx_pkts, p->prev_tx_p, dt);
	}
	p->prev_mono_ms = now_ms;
	p->prev_rx_b = p->rx_bytes;
	p->prev_tx_b = p->tx_bytes;
	p->prev_rx_p = p->rx_pkts;
	p->prev_tx_p = p->tx_pkts;
	p->prev_stats_ok = true;
}

static void push_sfp_hist(struct sfp_port *p, uint64_t ts_s)
{
	struct sfp_hist_entry *e;

	if (!p->hist || p->hist_cap == 0)
		return;
	e = &p->hist[p->hist_head];
	e->ts_s = ts_s;
	e->rx_mdbm = p->rx_mdbm;
	e->tx_mdbm = p->tx_mdbm;
	e->temp_mc = p->temp_mc;
	e->bias_ua = p->bias_ua;
	e->rx_kbps = p->rx_kbps;
	e->tx_kbps = p->tx_kbps;
	e->rx_valid = p->rx_valid ? 1U : 0U;
	e->tx_valid = p->tx_valid ? 1U : 0U;
	p->hist_head = (p->hist_head + 1U) % p->hist_cap;
	if (p->hist_count < p->hist_cap)
		p->hist_count++;
}

void sfp_poll_all(struct onud_state *s, uint64_t now_ms)
{
	uint32_t i;
	uint64_t ts_s = (uint64_t)(onud_wall_ms() / 1000LL);

	for (i = 0; i < s->sfp_count; i++) {
		struct sfp_port *p = &s->sfps[i];

		poll_netdev_link(s, p);
		if (!p->present)
			continue;
		poll_netdev_stats(s, p, now_ms);
		poll_debugfs_state(s, p);
		if (!p->id_loaded || p->carrier_changes != p->id_cc)
			poll_eeprom_id(s, p);
		if (!poll_eeprom_ddm(s, p))
			poll_hwmon_ddm(s, p);
		push_sfp_hist(p, ts_s);
	}
	s->st.last_sfp_mono_ms = now_ms;
	if (s->sfp_count > 0)
		s->state_dirty = true;
}

static void sj_ch(struct sfp_jbuf *b, char c)
{
	if (b->len + 1 < b->cap) {
		b->buf[b->len++] = c;
		b->buf[b->len] = '\0';
	}
}

static void sj_raw(struct sfp_jbuf *b, const char *s, size_t n)
{
	if (b->len + n >= b->cap)
		return;
	memcpy(b->buf + b->len, s, n);
	b->len += n;
	b->buf[b->len] = '\0';
}

static void sj_u64(struct sfp_jbuf *b, uint64_t v)
{
	char tmp[24];
	size_t n = 0;

	do {
		tmp[n++] = (char)('0' + (v % 10ULL));
		v /= 10ULL;
	} while (v > 0);
	while (n > 0)
		sj_ch(b, tmp[--n]);
}

static void sj_i64(struct sfp_jbuf *b, int64_t v)
{
	if (v < 0) {
		sj_ch(b, '-');
		sj_u64(b, (uint64_t)(-(v + 1)) + 1ULL);
		return;
	}
	sj_u64(b, (uint64_t)v);
}

static void sj_fixed3(struct sfp_jbuf *b, int32_t milli)
{
	uint32_t v, f;

	if (milli < 0) {
		sj_ch(b, '-');
		v = (uint32_t)(-(int64_t)milli);
	} else {
		v = (uint32_t)milli;
	}
	f = v % 1000U;
	sj_u64(b, v / 1000U);
	sj_ch(b, '.');
	sj_ch(b, (char)('0' + (f / 100U)));
	sj_ch(b, (char)('0' + ((f / 10U) % 10U)));
	sj_ch(b, (char)('0' + (f % 10U)));
}

static void sj_str(struct sfp_jbuf *b, const char *s)
{
	sj_ch(b, '"');
	while (s && *s && b->len + 3 < b->cap) {
		unsigned char c = (unsigned char)*s++;

		if (c == '"' || c == '\\') {
			sj_ch(b, '\\');
			sj_ch(b, (char)c);
		} else if (c >= 0x20 && c < 0x7f) {
			sj_ch(b, (char)c);
		}
	}
	sj_ch(b, '"');
}

static void fmt_sfp_id(struct sfp_jbuf *b, const struct sfp_port *p)
{
	SJ_LIT(b, "\"id\":{\"ok\":"); sj_u64(b, p->eeprom_ok ? 1 : 0);
	SJ_LIT(b, ",\"vendor\":"); sj_str(b, p->vendor);
	SJ_LIT(b, ",\"part\":"); sj_str(b, p->part);
	SJ_LIT(b, ",\"rev\":"); sj_str(b, p->rev);
	SJ_LIT(b, ",\"date\":"); sj_str(b, p->date);
	SJ_LIT(b, ",\"oui\":"); sj_str(b, p->oui);
	SJ_LIT(b, ",\"conn\":"); sj_str(b, p->connector);
	SJ_LIT(b, ",\"wl\":"); sj_u64(b, p->wavelength_nm);
	SJ_LIT(b, ",\"br\":"); sj_u64(b, p->bitrate_mbps);
	SJ_LIT(b, ",\"smf_km\":"); sj_u64(b, p->smf_km);
	SJ_LIT(b, ",\"om2_m\":"); sj_u64(b, p->om2_m);
	SJ_LIT(b, ",\"om1_m\":"); sj_u64(b, p->om1_m);
	SJ_LIT(b, ",\"ddm_type\":"); sj_u64(b, p->ddm_type);
	sj_ch(b, '}');
}

static void fmt_sfp_ddm(struct sfp_jbuf *b, const struct sfp_port *p)
{
	SJ_LIT(b, "\"ddm\":{\"ok\":"); sj_u64(b, p->ddm_ok ? 1 : 0);
	SJ_LIT(b, ",\"rx\":");
	if (p->rx_valid) sj_fixed3(b, p->rx_mdbm); else SJ_LIT(b, "null");
	SJ_LIT(b, ",\"tx\":");
	if (p->tx_valid) sj_fixed3(b, p->tx_mdbm); else SJ_LIT(b, "null");
	SJ_LIT(b, ",\"b\":"); sj_fixed3(b, p->bias_ua);
	SJ_LIT(b, ",\"v\":"); sj_fixed3(b, p->vcc_mv);
	SJ_LIT(b, ",\"t\":"); sj_fixed3(b, p->temp_mc);
	SJ_LIT(b, ",\"fl\":[");
	sj_u64(b, p->rx_los ? 1 : 0); sj_ch(b, ',');
	sj_u64(b, p->tx_fault ? 1 : 0); sj_ch(b, ',');
	sj_u64(b, p->tx_disable ? 1 : 0); sj_ch(b, ',');
	sj_u64(b, p->alarms); sj_ch(b, ',');
	sj_u64(b, p->warnings); sj_ch(b, ',');
	sj_u64(b, p->status_byte);
	SJ_LIT(b, "],\"lim\":{\"ok\":"); sj_u64(b, p->lim_ok ? 1 : 0);
	SJ_LIT(b, ",\"t_hi\":"); sj_fixed3(b, p->t_hi_mc);
	SJ_LIT(b, ",\"t_lo\":"); sj_fixed3(b, p->t_lo_mc);
	SJ_LIT(b, ",\"v_hi\":"); sj_fixed3(b, p->v_hi_mv);
	SJ_LIT(b, ",\"v_lo\":"); sj_fixed3(b, p->v_lo_mv);
	SJ_LIT(b, ",\"b_hi\":"); sj_fixed3(b, p->b_hi_ua);
	SJ_LIT(b, ",\"tx_hi\":"); sj_fixed3(b, p->tx_hi_mdbm);
	SJ_LIT(b, ",\"tx_lo\":"); sj_fixed3(b, p->tx_lo_mdbm);
	SJ_LIT(b, ",\"rx_hi\":"); sj_fixed3(b, p->rx_hi_mdbm);
	SJ_LIT(b, ",\"rx_lo\":"); sj_fixed3(b, p->rx_lo_mdbm);
	SJ_LIT(b, "}}");
}

static void fmt_sfp_port(struct sfp_jbuf *b, const struct sfp_port *p)
{
	SJ_LIT(b, "{\"name\":"); sj_str(b, p->name);
	SJ_LIT(b, ",\"present\":"); sj_u64(b, p->present ? 1 : 0);
	SJ_LIT(b, ",\"carrier\":"); sj_u64(b, p->carrier ? 1 : 0);
	SJ_LIT(b, ",\"state\":"); sj_str(b, p->operstate);
	SJ_LIT(b, ",\"speed\":"); sj_i64(b, p->speed_mbps);
	SJ_LIT(b, ",\"duplex\":"); sj_str(b, p->duplex);
	SJ_LIT(b, ",\"mtu\":"); sj_u64(b, p->mtu);
	SJ_LIT(b, ",\"cc\":"); sj_u64(b, p->carrier_changes);
	SJ_LIT(b, ",\"dbg\":[");
	sj_u64(b, p->dbg_ok ? 1 : 0); sj_ch(b, ',');
	sj_str(b, p->mod_state); sj_ch(b, ',');
	sj_str(b, p->main_state); sj_ch(b, ',');
	sj_u64(b, p->sig_rate_kbd); sj_ch(b, ',');
	sj_i64(b, p->moddef0);
	SJ_LIT(b, "],\"st\":[");
	sj_u64(b, p->rx_bytes); sj_ch(b, ','); sj_u64(b, p->tx_bytes); sj_ch(b, ',');
	sj_u64(b, p->rx_pkts); sj_ch(b, ','); sj_u64(b, p->tx_pkts); sj_ch(b, ',');
	sj_u64(b, p->rx_kbps); sj_ch(b, ','); sj_u64(b, p->tx_kbps); sj_ch(b, ',');
	sj_u64(b, p->rx_pps); sj_ch(b, ','); sj_u64(b, p->tx_pps); sj_ch(b, ',');
	sj_u64(b, p->rx_err); sj_ch(b, ','); sj_u64(b, p->tx_err); sj_ch(b, ',');
	sj_u64(b, p->rx_drop); sj_ch(b, ','); sj_u64(b, p->tx_drop);
	SJ_LIT(b, "],");
	fmt_sfp_id(b, p);
	sj_ch(b, ',');
	fmt_sfp_ddm(b, p);
	sj_ch(b, '}');
}

size_t sfp_format_json(const struct onud_state *s, char *buf, size_t cap)
{
	struct sfp_jbuf b = { buf, cap, 0 };
	uint32_t i;

	if (!buf || cap < 4)
		return 0;
	buf[0] = '\0';
	sj_ch(&b, '[');
	for (i = 0; i < s->sfp_count; i++) {
		if (i > 0)
			sj_ch(&b, ',');
		fmt_sfp_port(&b, &s->sfps[i]);
	}
	sj_ch(&b, ']');
	return b.len;
}

static void fmt_sfp_hist_entry(struct sfp_jbuf *b, const struct sfp_hist_entry *e)
{
	sj_ch(b, '[');
	sj_u64(b, e->ts_s); sj_ch(b, ',');
	if (e->rx_valid) sj_fixed3(b, e->rx_mdbm); else SJ_LIT(b, "null");
	sj_ch(b, ',');
	if (e->tx_valid) sj_fixed3(b, e->tx_mdbm); else SJ_LIT(b, "null");
	sj_ch(b, ',');
	sj_fixed3(b, e->temp_mc); sj_ch(b, ',');
	sj_fixed3(b, e->bias_ua); sj_ch(b, ',');
	sj_u64(b, e->rx_kbps); sj_ch(b, ',');
	sj_u64(b, e->tx_kbps);
	sj_ch(b, ']');
}

static void fmt_sfp_hist_port(struct sfp_jbuf *b, const struct sfp_port *p, uint32_t limit)
{
	uint32_t cnt = (limit > 0 && limit < p->hist_count) ? limit : p->hist_count;
	uint32_t start, i;

	sj_str(b, p->name);
	SJ_LIT(b, ":[");
	if (p->hist && cnt > 0) {
		start = (p->hist_head + p->hist_cap - cnt) % p->hist_cap;
		for (i = 0; i < cnt && b->len + 72 < b->cap; i++) {
			if (i > 0)
				sj_ch(b, ',');
			fmt_sfp_hist_entry(b, &p->hist[(start + i) % p->hist_cap]);
		}
	}
	sj_ch(b, ']');
}

size_t sfp_format_history_json(const struct onud_state *s, uint32_t limit, char *buf, size_t cap)
{
	struct sfp_jbuf b = { buf, cap, 0 };
	uint32_t i;

	if (!buf || cap < 4)
		return 0;
	buf[0] = '\0';
	sj_ch(&b, '{');
	for (i = 0; i < s->sfp_count; i++) {
		if (i > 0)
			sj_ch(&b, ',');
		fmt_sfp_hist_port(&b, &s->sfps[i], limit);
	}
	sj_ch(&b, '}');
	return b.len;
}
