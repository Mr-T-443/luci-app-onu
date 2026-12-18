/* SPDX-License-Identifier: GPL-2.0-or-later */
#define _GNU_SOURCE
#include "onud.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

uint64_t onud_mono_ms(void)
{
	struct timespec ts;

	if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0)
		return 0;
	return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)(ts.tv_nsec / 1000000L);
}

int64_t onud_wall_ms(void)
{
	struct timespec ts;

	if (clock_gettime(CLOCK_REALTIME, &ts) != 0)
		return 0;
	return (int64_t)ts.tv_sec * 1000LL + (int64_t)(ts.tv_nsec / 1000000L);
}

bool ring_init(struct onud_state *s, uint32_t cap)
{
	if (cap < 16)
		cap = 16;
	if (cap > ONUD_MAX_HISTORY)
		cap = ONUD_MAX_HISTORY;
	s->hist = calloc(cap, sizeof(*s->hist));
	if (!s->hist)
		return false;
	s->hist_cap = cap;
	s->hist_head = 0;
	s->hist_count = 0;
	return true;
}

void ring_free(struct onud_state *s)
{
	free(s->hist);
	s->hist = NULL;
	s->hist_cap = 0;
	s->hist_head = 0;
	s->hist_count = 0;
}

static void store_slot(struct pkt_slot *slot, const char *json, size_t len, uint64_t wall_ms)
{
	if (len >= sizeof(slot->json))
		len = sizeof(slot->json) - 1;
	memcpy(slot->json, json, len);
	slot->json[len] = '\0';
	slot->len = (uint16_t)len;
	slot->rx_wall_ms = wall_ms;
}

void ring_push_telem(struct onud_state *s, const char *json, size_t len, uint64_t wall_ms)
{
	store_slot(&s->latest_telem, json, len, wall_ms);
	if (!s->hist || s->hist_cap == 0)
		return;
	store_slot(&s->hist[s->hist_head], json, len, wall_ms);
	s->hist_head = (s->hist_head + 1U) % s->hist_cap;
	if (s->hist_count < s->hist_cap)
		s->hist_count++;
}

void ring_set_meta(struct onud_state *s, const char *json, size_t len, uint64_t wall_ms)
{
	store_slot(&s->latest_meta, json, len, wall_ms);
}

void ring_push_ack(struct onud_state *s, const char *json, size_t len, uint64_t wall_ms)
{
	store_slot(&s->acks[s->ack_head], json, len, wall_ms);
	s->ack_head = (s->ack_head + 1U) % ONUD_ACK_RING;
	if (s->ack_count < ONUD_ACK_RING)
		s->ack_count++;
}

static size_t append_raw(char *dst, size_t cap, size_t pos, const char *src, size_t len)
{
	if (pos + len >= cap)
		return pos;
	memcpy(dst + pos, src, len);
	pos += len;
	dst[pos] = '\0';
	return pos;
}

static size_t append_lit(char *dst, size_t cap, size_t pos, const char *lit)
{
	return append_raw(dst, cap, pos, lit, strlen(lit));
}

static size_t append_acks_json(const struct onud_state *s, char *buf, size_t cap, size_t pos)
{
	uint32_t i, start;

	pos = append_lit(buf, cap, pos, "[");
	start = (s->ack_head + ONUD_ACK_RING - s->ack_count) % ONUD_ACK_RING;
	for (i = 0; i < s->ack_count; i++) {
		const struct pkt_slot *a = &s->acks[(start + i) % ONUD_ACK_RING];

		if (i > 0)
			pos = append_lit(buf, cap, pos, ",");
		pos = append_raw(buf, cap, pos, a->json, a->len);
	}
	return append_lit(buf, cap, pos, "]");
}

size_t ring_format_state_json(const struct onud_state *s, uint64_t now_ms, char *buf, size_t cap)
{
	uint64_t age_ms = 0, up_s = 0;
	bool online = false;
	int n;
	size_t pos;

	if (s->st.last_rx_mono_ms > 0 && now_ms >= s->st.last_rx_mono_ms) {
		age_ms = now_ms - s->st.last_rx_mono_ms;
		online = age_ms <= s->cfg.offline_ms;
	}
	if (now_ms >= s->st.start_mono_ms)
		up_s = (now_ms - s->st.start_mono_ms) / 1000ULL;

	n = snprintf(buf, cap,
		     "{\"online\":%s,\"age_ms\":%llu,\"now_ms\":%lld,\"last_rx_ms\":%llu,"
		     "\"onu_ip\":\"%s\",\"onu_port\":%u,\"listen_port\":%u,"
		     "\"history_count\":%u,\"history_cap\":%u,"
		     "\"daemon\":{\"up_s\":%llu,\"rx_telem\":%llu,\"rx_meta\":%llu,"
		     "\"rx_ack\":%llu,\"rx_time_req\":%llu,\"rx_bad_src\":%llu,"
		     "\"rx_bad_pkt\":%llu,\"tx_time_rsp\":%llu,\"tx_time_set\":%llu,"
		     "\"tx_cmd\":%llu,\"tx_err\":%llu,\"reboots\":%u},\"meta\":",
		     online ? "true" : "false",
		     (unsigned long long)age_ms,
		     (long long)onud_wall_ms(),
		     (unsigned long long)s->st.last_rx_wall_ms,
		     s->cfg.onu_ip,
		     (unsigned)(s->peer_seen ? s->peer_port : s->cfg.onu_port),
		     (unsigned)s->cfg.listen_port,
		     s->hist_count, s->hist_cap,
		     (unsigned long long)up_s,
		     (unsigned long long)s->st.rx_telem,
		     (unsigned long long)s->st.rx_meta,
		     (unsigned long long)s->st.rx_ack,
		     (unsigned long long)s->st.rx_time_req,
		     (unsigned long long)s->st.rx_bad_src,
		     (unsigned long long)s->st.rx_bad_pkt,
		     (unsigned long long)s->st.tx_time_rsp,
		     (unsigned long long)s->st.tx_time_set,
		     (unsigned long long)s->st.tx_cmd,
		     (unsigned long long)s->st.tx_err,
		     s->st.reboots_seen);
	if (n < 0 || (size_t)n >= cap)
		return 0;
	pos = (size_t)n;
	if (s->latest_meta.len > 0)
		pos = append_raw(buf, cap, pos, s->latest_meta.json, s->latest_meta.len);
	else
		pos = append_lit(buf, cap, pos, "null");
	pos = append_lit(buf, cap, pos, ",\"telem\":");
	if (s->latest_telem.len > 0)
		pos = append_raw(buf, cap, pos, s->latest_telem.json, s->latest_telem.len);
	else
		pos = append_lit(buf, cap, pos, "null");
	pos = append_lit(buf, cap, pos, ",\"acks\":");
	pos = append_acks_json(s, buf, cap, pos);
	return append_lit(buf, cap, pos, "}\n");
}

static size_t append_history_entries(const struct onud_state *s, uint32_t cnt,
				     bool json_wrap, char *buf, size_t cap, size_t pos)
{
	uint32_t start = (s->hist_head + s->hist_cap - cnt) % s->hist_cap;
	uint32_t i;

	for (i = 0; i < cnt; i++) {
		const struct pkt_slot *p = &s->hist[(start + i) % s->hist_cap];

		if (pos + p->len + 16 >= cap)
			break;
		if (json_wrap && i > 0)
			pos = append_lit(buf, cap, pos, ",");
		pos = append_raw(buf, cap, pos, p->json, p->len);
		if (!json_wrap)
			pos = append_lit(buf, cap, pos, "\n");
	}
	return pos;
}

size_t ring_format_history(const struct onud_state *s, uint32_t limit, bool json_wrap,
			   char *buf, size_t cap)
{
	uint32_t cnt = s->hist_count;
	size_t pos = 0;

	if (!buf || cap < 32)
		return 0;
	buf[0] = '\0';
	if (limit > 0 && limit < cnt)
		cnt = limit;
	if (json_wrap)
		pos = append_lit(buf, cap, pos, "{\"samples\":[");
	if (s->hist && s->hist_cap > 0 && cnt > 0)
		pos = append_history_entries(s, cnt, json_wrap, buf, cap, pos);
	if (json_wrap)
		pos = append_lit(buf, cap, pos, "]}\n");
	return pos;
}
