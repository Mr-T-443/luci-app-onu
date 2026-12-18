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
#include <unistd.h>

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
	size_t n = ring_format_state_json(s, now_ms, buf, sizeof(buf));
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

static void dispatch_history(struct onud_state *s, struct ipc_client *c,
			     const char *arg, bool json_wrap)
{
	uint32_t limit = arg && *arg ? (uint32_t)strtoul(arg, NULL, 10) : s->hist_cap;
	size_t cap = (size_t)s->hist_cap * (ONUD_MAX_PKT + 4) + 64;
	char *buf;
	size_t n;

	if (cap > 4U * 1024U * 1024U)
		cap = 4U * 1024U * 1024U;
	buf = malloc(cap);
	if (!buf) {
		reply_and_close(c, "{\"error\":\"oom\"}\n", 16);
		return;
	}
	n = ring_format_history(s, limit, json_wrap, buf, cap);
	reply_and_close(c, buf, n);
	free(buf);
}

static void dispatch_cmd_req(struct onud_state *s, struct ipc_client *c,
			     const char *json, uint64_t now_ms)
{
	char id[32] = "", err[64] = "", resp[160];
	int n;

	if (!proto_send_cmd_json(s, json, id, sizeof(id), err, sizeof(err))) {
		n = snprintf(resp, sizeof(resp), "{\"ok\":false,\"error\":\"%s\"}\n", err);
		reply_and_close(c, resp, (size_t)n);
		return;
	}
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
		size_t n = ring_format_state_json(s, now_ms, buf, sizeof(buf));
		reply_and_close(c, buf, n);
	} else if (strncmp(c->req, "history", 7) == 0) {
		dispatch_history(s, c, c->req[7] == ' ' ? c->req + 8 : "", true);
	} else if (strncmp(c->req, "export", 6) == 0) {
		dispatch_history(s, c, c->req[6] == ' ' ? c->req + 7 : "", false);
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
