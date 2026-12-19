/* SPDX-License-Identifier: GPL-2.0-or-later */
#define _GNU_SOURCE
#include "onud.h"

#include <stdlib.h>
#include <string.h>
#include <time.h>

struct jbuf {
	char *buf;
	size_t cap;
	size_t len;
};

#define JB_LIT(b, s) jb_raw((b), (s), sizeof(s) - 1)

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
	s->latest_telem_idx = 0;
	s->has_telem = false;
	return true;
}

void ring_free(struct onud_state *s)
{
	free(s->hist);
	s->hist = NULL;
	s->hist_cap = 0;
	s->hist_head = 0;
	s->hist_count = 0;
	s->has_telem = false;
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
	uint32_t idx;

	if (!s->hist || s->hist_cap == 0)
		return;
	idx = s->hist_head;
	store_slot(&s->hist[idx], json, len, wall_ms);
	s->latest_telem_idx = idx;
	s->has_telem = true;
	s->hist_head = (idx + 1U) % s->hist_cap;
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

static void jb_ch(struct jbuf *b, char c)
{
	if (b->len + 1 < b->cap) {
		b->buf[b->len++] = c;
		b->buf[b->len] = '\0';
	}
}

static void jb_raw(struct jbuf *b, const char *s, size_t n)
{
	if (b->len + n >= b->cap)
		return;
	memcpy(b->buf + b->len, s, n);
	b->len += n;
	b->buf[b->len] = '\0';
}

static void jb_u64(struct jbuf *b, uint64_t v)
{
	char tmp[24];
	size_t n = 0;

	do {
		tmp[n++] = (char)('0' + (v % 10ULL));
		v /= 10ULL;
	} while (v > 0);
	if (b->len + n >= b->cap)
		return;
	while (n > 0)
		b->buf[b->len++] = tmp[--n];
	b->buf[b->len] = '\0';
}

static void jb_i64(struct jbuf *b, int64_t v)
{
	uint64_t u;

	if (v < 0) {
		jb_ch(b, '-');
		u = (uint64_t)(-(v + 1)) + 1ULL;
	} else {
		u = (uint64_t)v;
	}
	jb_u64(b, u);
}

static void fmt_daemon_stats(struct jbuf *b, const struct onud_stats *st, uint64_t up_s)
{
	JB_LIT(b, "\"daemon\":{\"up_s\":"); jb_u64(b, up_s);
	JB_LIT(b, ",\"rx_telem\":"); jb_u64(b, st->rx_telem);
	JB_LIT(b, ",\"rx_meta\":"); jb_u64(b, st->rx_meta);
	JB_LIT(b, ",\"rx_ack\":"); jb_u64(b, st->rx_ack);
	JB_LIT(b, ",\"rx_time_req\":"); jb_u64(b, st->rx_time_req);
	JB_LIT(b, ",\"rx_bad_src\":"); jb_u64(b, st->rx_bad_src);
	JB_LIT(b, ",\"rx_bad_pkt\":"); jb_u64(b, st->rx_bad_pkt);
	JB_LIT(b, ",\"tx_time_rsp\":"); jb_u64(b, st->tx_time_rsp);
	JB_LIT(b, ",\"tx_time_set\":"); jb_u64(b, st->tx_time_set);
	JB_LIT(b, ",\"tx_cmd\":"); jb_u64(b, st->tx_cmd);
	JB_LIT(b, ",\"tx_err\":"); jb_u64(b, st->tx_err);
	JB_LIT(b, ",\"reboots\":"); jb_u64(b, st->reboots_seen);
	jb_ch(b, '}');
}

static void fmt_acks_json(struct jbuf *b, const struct onud_state *s)
{
	uint32_t i, start;

	jb_ch(b, '[');
	start = (s->ack_head + ONUD_ACK_RING - s->ack_count) % ONUD_ACK_RING;
	for (i = 0; i < s->ack_count; i++) {
		const struct pkt_slot *a = &s->acks[(start + i) % ONUD_ACK_RING];

		if (i > 0)
			jb_ch(b, ',');
		jb_raw(b, a->json, a->len);
	}
	jb_ch(b, ']');
}

static void fmt_opt_slot(struct jbuf *b, const struct pkt_slot *slot, bool valid)
{
	if (valid && slot && slot->len > 0)
		jb_raw(b, slot->json, slot->len);
	else
		JB_LIT(b, "null");
}

size_t ring_format_state_json(const struct onud_state *s, uint64_t now_ms, char *buf, size_t cap)
{
	struct jbuf b = { buf, cap, 0 };
	uint64_t age_ms = 0, up_s = 0;
	bool online = false;

	if (!buf || cap < 64)
		return 0;
	buf[0] = '\0';
	if (s->st.last_rx_mono_ms > 0 && now_ms >= s->st.last_rx_mono_ms) {
		age_ms = now_ms - s->st.last_rx_mono_ms;
		online = age_ms <= s->cfg.offline_ms;
	}
	if (now_ms >= s->st.start_mono_ms)
		up_s = (now_ms - s->st.start_mono_ms) / 1000ULL;

	JB_LIT(&b, "{\"online\":");
	jb_raw(&b, online ? "true" : "false", online ? 4 : 5);
	JB_LIT(&b, ",\"age_ms\":"); jb_u64(&b, age_ms);
	JB_LIT(&b, ",\"now_ms\":"); jb_i64(&b, onud_wall_ms());
	JB_LIT(&b, ",\"last_rx_ms\":"); jb_u64(&b, s->st.last_rx_wall_ms);
	JB_LIT(&b, ",\"onu_ip\":\""); jb_raw(&b, s->cfg.onu_ip, strlen(s->cfg.onu_ip));
	JB_LIT(&b, "\",\"onu_port\":"); jb_u64(&b, s->peer_seen ? s->peer_port : s->cfg.onu_port);
	JB_LIT(&b, ",\"listen_port\":"); jb_u64(&b, s->cfg.listen_port);
	JB_LIT(&b, ",\"history_count\":"); jb_u64(&b, s->hist_count);
	JB_LIT(&b, ",\"history_cap\":"); jb_u64(&b, s->hist_cap);
	jb_ch(&b, ',');
	fmt_daemon_stats(&b, &s->st, up_s);
	JB_LIT(&b, ",\"meta\":");
	fmt_opt_slot(&b, &s->latest_meta, true);
	JB_LIT(&b, ",\"telem\":");
	fmt_opt_slot(&b, s->hist ? &s->hist[s->latest_telem_idx] : NULL, s->has_telem);
	JB_LIT(&b, ",\"acks\":");
	fmt_acks_json(&b, s);
	JB_LIT(&b, ",\"sfp_poll_s\":"); jb_u64(&b, s->cfg.sfp_poll_s);
	JB_LIT(&b, ",\"sfp\":");
	b.len += sfp_format_json(s, b.buf + b.len, b.cap - b.len);
	JB_LIT(&b, "}\n");
	return b.len;
}

static void append_history_entries(struct jbuf *b, const struct onud_state *s,
				   uint32_t cnt, bool json_wrap)
{
	uint32_t start = (s->hist_head + s->hist_cap - cnt) % s->hist_cap;
	uint32_t i;

	for (i = 0; i < cnt; i++) {
		const struct pkt_slot *p = &s->hist[(start + i) % s->hist_cap];

		if (b->len + p->len + 16 >= b->cap)
			break;
		if (json_wrap && i > 0)
			jb_ch(b, ',');
		jb_raw(b, p->json, p->len);
		if (!json_wrap)
			jb_ch(b, '\n');
	}
}

size_t ring_format_history(const struct onud_state *s, uint32_t limit, bool json_wrap,
			   char *buf, size_t cap)
{
	struct jbuf b = { buf, cap, 0 };
	uint32_t cnt = (limit > 0 && limit < s->hist_count) ? limit : s->hist_count;

	if (!buf || cap < 32)
		return 0;
	buf[0] = '\0';
	if (json_wrap)
		JB_LIT(&b, "{\"samples\":[");
	if (s->hist && cnt > 0)
		append_history_entries(&b, s, cnt, json_wrap);
	if (json_wrap) {
		JB_LIT(&b, "],\"sfp\":");
		b.len += sfp_format_history_json(s, limit, b.buf + b.len, b.cap - b.len);
		JB_LIT(&b, "}\n");
	}
	return b.len;
}
