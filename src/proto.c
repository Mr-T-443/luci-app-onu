/* SPDX-License-Identifier: GPL-2.0-or-later */
#define _GNU_SOURCE
#include "onud.h"

#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/timex.h>

static const char *json_find_val(const char *json, const char *key)
{
	char pat[48];
	size_t plen;
	const char *p = json;

	plen = (size_t)snprintf(pat, sizeof(pat), "\"%s\"", key);
	while ((p = strstr(p, pat)) != NULL) {
		const char *q = p + plen;

		while (*q == ' ' || *q == '\t')
			q++;
		if (*q == ':') {
			q++;
			while (*q == ' ' || *q == '\t')
				q++;
			return q;
		}
		p += plen;
	}
	return NULL;
}

bool proto_json_get_str(const char *json, const char *key, char *out, size_t cap)
{
	const char *p = json_find_val(json, key);
	size_t n = 0;

	out[0] = '\0';
	if (!p || *p != '"')
		return false;
	p++;
	while (*p && *p != '"' && n + 1 < cap) {
		if (*p == '\\' && p[1])
			p++;
		out[n++] = *p++;
	}
	out[n] = '\0';
	return n > 0;
}

bool proto_json_get_ll(const char *json, const char *key, long long *out)
{
	const char *p = json_find_val(json, key);
	char *end = NULL;

	if (!p || (*p != '-' && !isdigit((unsigned char)*p)))
		return false;
	*out = strtoll(p, &end, 10);
	return end != p;
}

static bool is_trail_ws(char c)
{
	return c == '\n' || c == '\r' || c == ' ';
}

static bool is_printable_json(const char *buf, size_t len)
{
	size_t i;

	for (i = 0; i < len; i++) {
		unsigned char c = (unsigned char)buf[i];

		if (c < 0x20 || c == 0x7f)
			return false;
	}
	return true;
}

bool proto_validate_json_obj(const char *buf, size_t *len_io)
{
	size_t len = *len_io;

	while (len > 0 && is_trail_ws(buf[len - 1]))
		len--;
	if (len < 7 || len >= ONUD_MAX_PKT || buf[0] != '{' || buf[len - 1] != '}')
		return false;
	if (!is_printable_json(buf, len))
		return false;
	*len_io = len;
	return true;
}

static uint8_t local_stratum(void)
{
	struct timex tx;

	memset(&tx, 0, sizeof(tx));
	if (adjtimex(&tx) >= 0 && (tx.status & STA_UNSYNC) == 0)
		return 3U;
	return 6U;
}

bool proto_send_udp(struct onud_state *s, const struct sockaddr_in *dst,
		    const char *buf, size_t len)
{
	ssize_t n;

	if (s->udp_fd < 0 || !dst || !buf || len == 0)
		return false;
	n = sendto(s->udp_fd, buf, len, 0, (const struct sockaddr *)dst, sizeof(*dst));
	if (n == (ssize_t)len)
		return true;
	s->st.tx_err++;
	return false;
}

static struct sockaddr_in onu_dest_sa(const struct onud_state *s)
{
	struct sockaddr_in dst;

	memset(&dst, 0, sizeof(dst));
	dst.sin_family = AF_INET;
	dst.sin_addr.s_addr = s->onu_ip_be;
	dst.sin_port = htons(s->peer_seen ? s->peer_port : s->cfg.onu_port);
	return dst;
}

void proto_send_time_set(struct onud_state *s, uint64_t now_ms)
{
	char buf[256];
	int64_t wms = onud_wall_ms();
	struct sockaddr_in dst = onu_dest_sa(s);
	int n;

	if (wms < 1700000000000LL)
		return;
	if (s->cfg.token[0])
		n = snprintf(buf, sizeof(buf),
			     "{\"t\":\"time_set\",\"epoch\":%lld,\"ms\":%lld,\"stratum\":%u,\"tok\":\"%s\"}\n",
			     (long long)(wms / 1000LL), (long long)(wms % 1000LL),
			     (unsigned)local_stratum(), s->cfg.token);
	else
		n = snprintf(buf, sizeof(buf),
			     "{\"t\":\"time_set\",\"epoch\":%lld,\"ms\":%lld,\"stratum\":%u}\n",
			     (long long)(wms / 1000LL), (long long)(wms % 1000LL),
			     (unsigned)local_stratum());
	if (n > 0 && (size_t)n < sizeof(buf) && proto_send_udp(s, &dst, buf, (size_t)n)) {
		s->st.tx_time_set++;
		s->st.last_push_mono_ms = now_ms;
	}
}

static void handle_time_req(struct onud_state *s, const char *json,
			    const struct sockaddr_in *src, int64_t rx_wall_ms)
{
	long long id = 0, t1 = 0;
	char buf[256];
	int n;

	if (!proto_json_get_ll(json, "id", &id) || !proto_json_get_ll(json, "t1_ms", &t1)) {
		s->st.rx_bad_pkt++;
		return;
	}
	s->st.rx_time_req++;
	n = snprintf(buf, sizeof(buf),
		     "{\"t\":\"time_rsp\",\"id\":%lld,\"t1_ms\":%lld,\"t2_ms\":%lld,\"t3_ms\":%lld,\"stratum\":%u}\n",
		     id, t1, (long long)rx_wall_ms, (long long)onud_wall_ms(),
		     (unsigned)local_stratum());
	if (n > 0 && (size_t)n < sizeof(buf) && proto_send_udp(s, src, buf, (size_t)n))
		s->st.tx_time_rsp++;
}

static void detect_onu_reboot(struct onud_state *s, const char *json, uint64_t now_ms)
{
	long long seq = 0, up = 0;
	bool rebooted = false;

	if (proto_json_get_ll(json, "seq", &seq) && seq > 0) {
		if (s->st.last_seq > 2 && (uint64_t)seq < s->st.last_seq)
			rebooted = true;
		s->st.last_seq = (uint64_t)seq;
	}
	if (proto_json_get_ll(json, "up", &up) && up >= 0) {
		if (s->st.last_up_s > 10 && (uint64_t)up + 5 < s->st.last_up_s)
			rebooted = true;
		s->st.last_up_s = (uint64_t)up;
	}
	if (rebooted) {
		s->st.reboots_seen++;
		proto_send_time_set(s, now_ms);
	}
}

void proto_handle_udp(struct onud_state *s, const char *raw, size_t len,
		      const struct sockaddr_in *src, uint64_t now_ms, int64_t rx_wall_ms)
{
	char buf[ONUD_MAX_PKT];
	char ptype[24] = "", ack_id[32] = "";

	if (s->cfg.strict_ip && src->sin_addr.s_addr != s->onu_ip_be) {
		s->st.rx_bad_src++;
		return;
	}
	if (len >= sizeof(buf)) {
		s->st.rx_bad_pkt++;
		return;
	}
	memcpy(buf, raw, len);
	buf[len] = '\0';
	if (!proto_validate_json_obj(buf, &len)) {
		s->st.rx_bad_pkt++;
		return;
	}
	buf[len] = '\0';
	s->peer_seen = true;
	s->peer_port = ntohs(src->sin_port);
	s->st.last_rx_mono_ms = now_ms;
	s->st.last_rx_wall_ms = (uint64_t)rx_wall_ms;

	if (!proto_json_get_str(buf, "t", ptype, sizeof(ptype))) {
		s->st.rx_bad_pkt++;
		return;
	}
	if (strcmp(ptype, "time_req") == 0) {
		handle_time_req(s, buf, src, rx_wall_ms);
	} else if (strcmp(ptype, "telem") == 0) {
		s->st.rx_telem++;
		s->st.last_telem_mono_ms = now_ms;
		detect_onu_reboot(s, buf, now_ms);
		ring_push_telem(s, buf, len, (uint64_t)rx_wall_ms);
		s->state_dirty = true;
	} else if (strcmp(ptype, "meta") == 0) {
		s->st.rx_meta++;
		ring_set_meta(s, buf, len, (uint64_t)rx_wall_ms);
		s->state_dirty = true;
	} else if (strcmp(ptype, "ack") == 0) {
		s->st.rx_ack++;
		ring_push_ack(s, buf, len, (uint64_t)rx_wall_ms);
		(void)proto_json_get_str(buf, "id", ack_id, sizeof(ack_id));
		ipc_notify_ack(s, ack_id, buf, len);
		s->state_dirty = true;
	} else {
		s->st.rx_bad_pkt++;
	}
}

static bool cmd_is_allowed(const char *cmd)
{
	static const char *const allowed[] = {
		"ping", "status", "meta", "pause", "resume", "set_interval",
		"sync_time", "set_time", "oamd_restart", "oamd_trace",
		"slot_refresh", "commit_slot", "diag_logs", "re" "boot", NULL
	};
	int i;

	for (i = 0; allowed[i]; i++) {
		if (strcmp(cmd, allowed[i]) == 0)
			return true;
	}
	return false;
}

static bool extract_bool_opt(const char *json, const char *key, int *val)
{
	const char *p = json_find_val(json, key);

	if (!p)
		return false;
	if (strncmp(p, "true", 4) == 0 || *p == '1') {
		*val = 1;
		return true;
	}
	if (strncmp(p, "false", 5) == 0 || *p == '0') {
		*val = 0;
		return true;
	}
	return false;
}

static size_t append_cmd_extras(const char *req, char *out, size_t cap, size_t pos)
{
	long long v = 0;
	int bv = 0;

	if (proto_json_get_ll(req, "ms", &v))
		pos += (size_t)snprintf(out + pos, cap - pos, ",\"ms\":%lld", v);
	if (proto_json_get_ll(req, "slot", &v))
		pos += (size_t)snprintf(out + pos, cap - pos, ",\"slot\":%lld", v);
	if (proto_json_get_ll(req, "epoch", &v))
		pos += (size_t)snprintf(out + pos, cap - pos, ",\"epoch\":%lld", v);
	if (proto_json_get_ll(req, "stratum", &v))
		pos += (size_t)snprintf(out + pos, cap - pos, ",\"stratum\":%lld", v);
	if (extract_bool_opt(req, "enable", &bv))
		pos += (size_t)snprintf(out + pos, cap - pos, ",\"enable\":%s", bv ? "true" : "false");
	if (extract_bool_opt(req, "confirm", &bv))
		pos += (size_t)snprintf(out + pos, cap - pos, ",\"confirm\":%s", bv ? "true" : "false");
	return pos;
}

bool proto_send_cmd_json(struct onud_state *s, const char *req_json,
			 char *id_out, size_t id_cap, char *err, size_t err_cap)
{
	char cmd[32] = "", out[512];
	struct sockaddr_in dst = onu_dest_sa(s);
	size_t pos;

	if (!proto_json_get_str(req_json, "cmd", cmd, sizeof(cmd)) || !cmd_is_allowed(cmd)) {
		snprintf(err, err_cap, "unsupported command");
		return false;
	}
	s->cmd_seq++;
	snprintf(id_out, id_cap, "r%u", s->cmd_seq);
	pos = (size_t)snprintf(out, sizeof(out), "{\"t\":\"cmd\",\"id\":\"%s\",\"cmd\":\"%s\"",
			       id_out, cmd);
	if (strcmp(cmd, "set_time") == 0 && !json_find_val(req_json, "epoch")) {
		int64_t wms = onud_wall_ms();
		pos += (size_t)snprintf(out + pos, sizeof(out) - pos,
					",\"epoch\":%lld,\"ms\":%lld,\"stratum\":%u",
					(long long)(wms / 1000LL), (long long)(wms % 1000LL),
					(unsigned)local_stratum());
	} else {
		pos = append_cmd_extras(req_json, out, sizeof(out), pos);
	}
	if (s->cfg.token[0])
		pos += (size_t)snprintf(out + pos, sizeof(out) - pos, ",\"tok\":\"%s\"", s->cfg.token);
	pos += (size_t)snprintf(out + pos, sizeof(out) - pos, "}\n");
	if (pos >= sizeof(out) || !proto_send_udp(s, &dst, out, pos)) {
		snprintf(err, err_cap, "udp send failed");
		return false;
	}
	s->st.tx_cmd++;
	return true;
}
