/* SPDX-License-Identifier: GPL-2.0-or-later */
#define _GNU_SOURCE
#include "onud.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <syslog.h>
#include <time.h>
#include <unistd.h>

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

static void store_slot(struct pkt_slot *slot, const char *json, size_t len, uint64_t wall_ms)
{
	if (len >= sizeof(slot->json))
		len = sizeof(slot->json) - 1;
	memcpy(slot->json, json, len);
	slot->json[len] = '\0';
	slot->len = (uint16_t)len;
	slot->rx_wall_ms = wall_ms;
}

void ipc_set_telem(struct onud_state *s, const char *json, size_t len, uint64_t wall_ms)
{
	store_slot(&s->latest_telem, json, len, wall_ms);
	s->has_telem = true;
}

void ipc_set_meta(struct onud_state *s, const char *json, size_t len, uint64_t wall_ms)
{
	store_slot(&s->latest_meta, json, len, wall_ms);
}

void ipc_set_ack(struct onud_state *s, const char *json, size_t len, uint64_t wall_ms)
{
	store_slot(&s->latest_ack, json, len, wall_ms);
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

static void fmt_opt_slot(struct jbuf *b, const struct pkt_slot *slot, bool valid)
{
	if (valid && slot && slot->len > 0)
		jb_raw(b, slot->json, slot->len);
	else
		JB_LIT(b, "null");
}

size_t ipc_format_state_json(const struct onud_state *s, uint64_t now_ms, char *buf, size_t cap)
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
	jb_ch(&b, ',');
	fmt_daemon_stats(&b, &s->st, up_s);
	JB_LIT(&b, ",\"meta\":");
	fmt_opt_slot(&b, &s->latest_meta, true);
	JB_LIT(&b, ",\"telem\":");
	fmt_opt_slot(&b, &s->latest_telem, s->has_telem);
	JB_LIT(&b, ",\"last_ack\":");
	fmt_opt_slot(&b, &s->latest_ack, true);
	JB_LIT(&b, ",\"sfp_poll_s\":"); jb_u64(&b, s->cfg.sfp_poll_s);
	JB_LIT(&b, ",\"sfp\":");
	b.len += sfp_format_json(s, b.buf + b.len, b.cap - b.len);
	JB_LIT(&b, "}\n");
	return b.len;
}

static void set_nonblock_cloexec(int fd)
{
	int fl = fcntl(fd, F_GETFL, 0);

	if (fl >= 0)
		(void)fcntl(fd, F_SETFL, fl | O_NONBLOCK);
	(void)fcntl(fd, F_SETFD, FD_CLOEXEC);
}

static bool write_all_fd(int fd, const char *buf, size_t len)
{
	size_t off = 0;

	while (off < len) {
		ssize_t n = write(fd, buf + off, len - off);

		if (n < 0) {
			if (errno == EINTR)
				continue;
			return false;
		}
		off += (size_t)n;
	}
	return true;
}

static void client_reset(struct ipc_client *c)
{
	if (c->fd >= 0)
		close(c->fd);
	memset(c, 0, sizeof(*c));
	c->fd = -1;
}

bool ipc_init(struct onud_state *s)
{
	struct sockaddr_un sa;
	int i;

	for (i = 0; i < ONUD_MAX_CLIENTS; i++)
		s->clients[i].fd = -1;
	(void)mkdir(s->cfg.state_dir, 0755);
	(void)unlink(s->cfg.sock_path);

	s->unix_fd = socket(AF_UNIX, SOCK_STREAM, 0);
	if (s->unix_fd < 0)
		return false;
	set_nonblock_cloexec(s->unix_fd);
	memset(&sa, 0, sizeof(sa));
	sa.sun_family = AF_UNIX;
	snprintf(sa.sun_path, sizeof(sa.sun_path), "%s", s->cfg.sock_path);
	if (bind(s->unix_fd, (struct sockaddr *)&sa, sizeof(sa)) != 0 ||
	    listen(s->unix_fd, 8) != 0) {
		close(s->unix_fd);
		s->unix_fd = -1;
		return false;
	}
	(void)chmod(s->cfg.sock_path, 0660);
	return true;
}

void ipc_close(struct onud_state *s)
{
	int i;

	for (i = 0; i < ONUD_MAX_CLIENTS; i++)
		client_reset(&s->clients[i]);
	if (s->unix_fd >= 0) {
		close(s->unix_fd);
		s->unix_fd = -1;
	}
	(void)unlink(s->cfg.sock_path);
}

bool ipc_write_state_file(struct onud_state *s, uint64_t now_ms)
{
	static char buf[ONUD_STATE_CAP];
	size_t n = ipc_format_state_json(s, now_ms, buf, sizeof(buf));
	int fd;

	if (n == 0)
		return false;
	fd = open(s->cfg.state_tmp, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
	if (fd < 0)
		return false;
	if (!write_all_fd(fd, buf, n)) {
		close(fd);
		(void)unlink(s->cfg.state_tmp);
		return false;
	}
	close(fd);
	if (rename(s->cfg.state_tmp, s->cfg.state_path) != 0) {
		(void)unlink(s->cfg.state_tmp);
		return false;
	}
	s->state_dirty = false;
	s->last_state_write_ms = now_ms;
	s->st.state_writes++;
	return true;
}

void ipc_accept_client(struct onud_state *s, uint64_t now_ms)
{
	int fd = accept(s->unix_fd, NULL, NULL);
	int i;

	if (fd < 0)
		return;
	set_nonblock_cloexec(fd);
	for (i = 0; i < ONUD_MAX_CLIENTS; i++) {
		if (s->clients[i].fd < 0) {
			s->clients[i].fd = fd;
			s->clients[i].req_len = 0;
			s->clients[i].waiting_ack = false;
			s->clients[i].deadline_ms = now_ms + ONUD_CMD_WAIT_MS;
			return;
		}
	}
	close(fd);
}

static void reply_and_close(struct ipc_client *c, const char *buf, size_t len)
{
	(void)write_all_fd(c->fd, buf, len);
	client_reset(c);
}

static void dispatch_cmd_req(struct onud_state *s, struct ipc_client *c,
			     const char *json, uint64_t now_ms)
{
	char id[32] = "", err[64] = "", resp[160];
	int n;

	if (!proto_send_cmd_json(s, json, id, sizeof(id), err, sizeof(err))) {
		syslog(LOG_WARNING, "cmd rejected: %s", err);
		n = snprintf(resp, sizeof(resp), "{\"ok\":false,\"error\":\"%s\"}\n", err);
		reply_and_close(c, resp, (size_t)n);
		return;
	}
	syslog(LOG_INFO, "cmd dispatched id=%s", id);
	snprintf(c->wait_id, sizeof(c->wait_id), "%s", id);
	c->waiting_ack = true;
	c->deadline_ms = now_ms + ONUD_CMD_WAIT_MS;
}

static void dispatch_line(struct onud_state *s, struct ipc_client *c, uint64_t now_ms)
{
	static char buf[ONUD_STATE_CAP];
	char *nl = strchr(c->req, '\n');

	if (nl)
		*nl = '\0';
	if (strcmp(c->req, "status") == 0) {
		size_t n = ipc_format_state_json(s, now_ms, buf, sizeof(buf));
		reply_and_close(c, buf, n);
	} else if (strcmp(c->req, "sync_time") == 0) {
		proto_send_time_set(s, now_ms);
		reply_and_close(c, "{\"ok\":true,\"msg\":\"time_set sent\"}\n", 35);
	} else if (strncmp(c->req, "cmd ", 4) == 0) {
		dispatch_cmd_req(s, c, c->req + 4, now_ms);
	} else {
		reply_and_close(c, "{\"ok\":false,\"error\":\"unknown request\"}\n", 39);
	}
}

void ipc_handle_client(struct onud_state *s, int idx, uint64_t now_ms)
{
	struct ipc_client *c = &s->clients[idx];
	ssize_t n;

	if (c->fd < 0 || c->waiting_ack)
		return;
	n = read(c->fd, c->req + c->req_len, sizeof(c->req) - 1 - c->req_len);
	if (n <= 0) {
		if (n < 0 && (errno == EAGAIN || errno == EINTR))
			return;
		client_reset(c);
		return;
	}
	c->req_len += (size_t)n;
	c->req[c->req_len] = '\0';
	if (strchr(c->req, '\n') || c->req_len + 1 >= sizeof(c->req))
		dispatch_line(s, c, now_ms);
}

void ipc_notify_ack(struct onud_state *s, const char *ack_id, const char *ack_json, size_t len)
{
	char out[ONUD_MAX_PKT + 64];
	int i, n;

	if (!ack_id || !ack_id[0])
		return;
	for (i = 0; i < ONUD_MAX_CLIENTS; i++) {
		struct ipc_client *c = &s->clients[i];

		if (c->fd >= 0 && c->waiting_ack && strcmp(c->wait_id, ack_id) == 0) {
			n = snprintf(out, sizeof(out), "{\"ok\":true,\"id\":\"%s\",\"ack\":%.*s}\n",
				     ack_id, (int)len, ack_json);
			reply_and_close(c, out, (size_t)n);
		}
	}
}

void ipc_expire_clients(struct onud_state *s, uint64_t now_ms)
{
	char out[128];
	int i, n;

	for (i = 0; i < ONUD_MAX_CLIENTS; i++) {
		struct ipc_client *c = &s->clients[i];

		if (c->fd < 0 || now_ms < c->deadline_ms)
			continue;
		if (c->waiting_ack) {
			syslog(LOG_WARNING, "cmd ack timeout id=%s", c->wait_id);
			n = snprintf(out, sizeof(out),
				     "{\"ok\":true,\"id\":\"%s\",\"ack\":null,\"msg\":\"sent (ack timeout)\"}\n",
				     c->wait_id);
			reply_and_close(c, out, (size_t)n);
		} else {
			client_reset(c);
		}
	}
}

int ipc_client_run(const char *sock_path, const char *request)
{
	struct sockaddr_un sa;
	char buf[8192];
	int fd;
	size_t rlen;
	ssize_t n;

	fd = socket(AF_UNIX, SOCK_STREAM, 0);
	if (fd < 0)
		return 1;
	memset(&sa, 0, sizeof(sa));
	sa.sun_family = AF_UNIX;
	snprintf(sa.sun_path, sizeof(sa.sun_path), "%s", sock_path);
	if (connect(fd, (struct sockaddr *)&sa, sizeof(sa)) != 0) {
		close(fd);
		return 1;
	}
	rlen = strlen(request);
	if (!write_all_fd(fd, request, rlen) || !write_all_fd(fd, "\n", 1)) {
		close(fd);
		return 1;
	}
	while ((n = read(fd, buf, sizeof(buf))) > 0)
		(void)write_all_fd(STDOUT_FILENO, buf, (size_t)n);
	close(fd);
	return 0;
}
