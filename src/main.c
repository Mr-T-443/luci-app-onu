/* SPDX-License-Identifier: GPL-2.0-or-later */
#define _GNU_SOURCE
#include "onud.h"

#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <syslog.h>
#include <unistd.h>

static volatile sig_atomic_t g_stop;

static void on_sig(int sig)
{
	(void)sig;
	g_stop = 1;
}

static void cfg_defaults(struct onud_cfg *c)
{
	memset(c, 0, sizeof(*c));
	snprintf(c->listen_addr, sizeof(c->listen_addr), "0.0.0.0");
	c->listen_port = 4177U;
	snprintf(c->onu_ip, sizeof(c->onu_ip), "192.168.0.1");
	c->onu_port = 4178U;
	snprintf(c->state_dir, sizeof(c->state_dir), "/var/run/onu");
	c->offline_ms = 10000U;
	c->time_push_s = 300U;
	snprintf(c->sfp_ifaces, sizeof(c->sfp_ifaces), "sfp1 sfp2");
	c->sfp_poll_s = 2U;
	c->strict_ip = true;
	c->verbose_log = true;
}

static void load_token_file(struct onud_cfg *c, const char *path)
{
	int fd = open(path, O_RDONLY | O_CLOEXEC);
	ssize_t n;

	if (fd < 0)
		return;
	n = read(fd, c->token, sizeof(c->token) - 1);
	close(fd);
	if (n <= 0) {
		c->token[0] = '\0';
		return;
	}
	while (n > 0 && (c->token[n - 1] == '\n' || c->token[n - 1] == '\r' || c->token[n - 1] == ' '))
		n--;
	c->token[n] = '\0';
}

static void apply_opt_net(struct onud_cfg *c, int opt, const char *arg)
{
	if (opt == 'l')
		snprintf(c->listen_addr, sizeof(c->listen_addr), "%s", arg);
	else if (opt == 'p')
		c->listen_port = (uint16_t)strtoul(arg, NULL, 10);
	else if (opt == 'o')
		snprintf(c->onu_ip, sizeof(c->onu_ip), "%s", arg);
	else if (opt == 'P')
		c->onu_port = (uint16_t)strtoul(arg, NULL, 10);
	else if (opt == 'a')
		c->strict_ip = false;
}

static void apply_opt_sfp(struct onud_cfg *c, int opt, const char *arg)
{
	if (opt == 'I')
		snprintf(c->sfp_ifaces, sizeof(c->sfp_ifaces), "%s", arg);
	else if (opt == 'F') {
		unsigned long v = strtoul(arg, NULL, 10);
		c->sfp_poll_s = (v >= 1 && v <= 60) ? (uint32_t)v : 2U;
	} else if (opt == 'R')
		snprintf(c->sys_root, sizeof(c->sys_root), "%s", arg);
	else
		apply_opt_net(c, opt, arg);
}

static void apply_opt(struct onud_cfg *c, int opt, const char *arg)
{
	if (opt == 't')
		snprintf(c->token, sizeof(c->token), "%s", arg);
	else if (opt == 'T')
		load_token_file(c, arg);
	else if (opt == 's')
		snprintf(c->state_dir, sizeof(c->state_dir), "%s", arg);
	else if (opt == 'O')
		c->offline_ms = (uint32_t)strtoul(arg, NULL, 10) * 1000U;
	else if (opt == 'S')
		c->time_push_s = (uint32_t)strtoul(arg, NULL, 10);
	else if (opt == 'v')
		c->verbose_log = true;
	else if (opt == 'q')
		c->verbose_log = false;
	else
		apply_opt_sfp(c, opt, arg);
}

static bool init_udp_socket(struct onud_state *s)
{
	struct sockaddr_in sa;
	struct in_addr onu_in;
	int one = 1, rcvbuf = 131072, fl;

	if (inet_pton(AF_INET, s->cfg.onu_ip, &onu_in) != 1)
		return false;
	s->onu_ip_be = onu_in.s_addr;
	s->udp_fd = socket(AF_INET, SOCK_DGRAM, 0);
	if (s->udp_fd < 0)
		return false;
	fl = fcntl(s->udp_fd, F_GETFL, 0);
	if (fl >= 0)
		(void)fcntl(s->udp_fd, F_SETFL, fl | O_NONBLOCK);
	(void)fcntl(s->udp_fd, F_SETFD, FD_CLOEXEC);
	(void)setsockopt(s->udp_fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
	(void)setsockopt(s->udp_fd, SOL_SOCKET, SO_RCVBUF, &rcvbuf, sizeof(rcvbuf));

	memset(&sa, 0, sizeof(sa));
	sa.sin_family = AF_INET;
	sa.sin_port = htons(s->cfg.listen_port);
	if (inet_pton(AF_INET, s->cfg.listen_addr, &sa.sin_addr) != 1)
		sa.sin_addr.s_addr = htonl(INADDR_ANY);
	if (bind(s->udp_fd, (struct sockaddr *)&sa, sizeof(sa)) != 0) {
		close(s->udp_fd);
		s->udp_fd = -1;
		return false;
	}
	return true;
}

static void drain_udp(struct onud_state *s, uint64_t now_ms)
{
	char buf[ONUD_MAX_PKT];
	struct sockaddr_in src;
	socklen_t slen;
	ssize_t n;

	for (;;) {
		slen = sizeof(src);
		n = recvfrom(s->udp_fd, buf, sizeof(buf) - 1, 0,
			     (struct sockaddr *)&src, &slen);
		if (n < 0) {
			if (errno == EINTR)
				continue;
			break;
		}
		if (n == 0)
			continue;
		proto_handle_udp(s, buf, (size_t)n, &src, now_ms, onud_wall_ms());
	}
}

static uint64_t clamp_deadline(uint64_t best, uint64_t due_ms, uint64_t now_ms)
{
	if (due_ms <= now_ms)
		return 10ULL;
	return (due_ms - now_ms < best) ? (due_ms - now_ms) : best;
}

static int next_timeout_ms(const struct onud_state *s, uint64_t now_ms)
{
	uint64_t best = 5000ULL;
	int i;

	for (i = 0; i < ONUD_MAX_CLIENTS; i++) {
		if (s->clients[i].fd >= 0)
			best = clamp_deadline(best, s->clients[i].deadline_ms, now_ms);
	}
	if (s->st.last_rx_mono_ms > 0) {
		uint64_t off_at = s->st.last_rx_mono_ms + s->cfg.offline_ms + 50ULL;
		if (off_at > now_ms)
			best = clamp_deadline(best, off_at, now_ms);
	}
	if (s->sfp_count > 0 && s->cfg.sfp_poll_s > 0) {
		uint64_t sfp_at = s->st.last_sfp_mono_ms + (uint64_t)s->cfg.sfp_poll_s * 1000ULL;
		best = clamp_deadline(best, sfp_at, now_ms);
	}
	return (int)best;
}

static int build_pollfds(const struct onud_state *s, struct pollfd *pfds, int *cidx)
{
	int nfds = 0, i;

	pfds[nfds].fd = s->udp_fd;
	pfds[nfds].events = POLLIN;
	cidx[nfds++] = -1;
	pfds[nfds].fd = s->unix_fd;
	pfds[nfds].events = POLLIN;
	cidx[nfds++] = -2;
	for (i = 0; i < ONUD_MAX_CLIENTS; i++) {
		if (s->clients[i].fd >= 0 && !s->clients[i].waiting_ack) {
			pfds[nfds].fd = s->clients[i].fd;
			pfds[nfds].events = POLLIN;
			cidx[nfds++] = i;
		}
	}
	return nfds;
}

static bool is_online_at(const struct onud_state *s, uint64_t ts_ms)
{
	if (s->st.last_rx_mono_ms == 0 || ts_ms < s->st.last_rx_mono_ms)
		return false;
	return (ts_ms - s->st.last_rx_mono_ms) <= s->cfg.offline_ms;
}

static void flush_state_if_needed(struct onud_state *s, bool was_online, bool is_online,
				  uint64_t now_ms)
{
	bool went_offline = was_online && !is_online;

	if (!s->state_dirty && !went_offline)
		return;
	if (went_offline)
		syslog(LOG_WARNING, "ONU offline (no telemetry for %ums)", s->cfg.offline_ms);
	(void)ipc_write_state_file(s, now_ms);
}

static void maintenance_tick(struct onud_state *s, uint64_t now_ms)
{
	bool was_online = is_online_at(s, s->last_state_write_ms);
	bool is_online = is_online_at(s, now_ms);

	ipc_expire_clients(s, now_ms);
	if (s->cfg.time_push_s > 0 && is_online &&
	    now_ms >= s->st.last_push_mono_ms + (uint64_t)s->cfg.time_push_s * 1000ULL)
		proto_send_time_set(s, now_ms);
	if (s->sfp_count > 0 && s->cfg.sfp_poll_s > 0 &&
	    now_ms >= s->st.last_sfp_mono_ms + (uint64_t)s->cfg.sfp_poll_s * 1000ULL)
		sfp_poll_all(s, now_ms);
	flush_state_if_needed(s, was_online, is_online, now_ms);
}

static void run_loop(struct onud_state *s)
{
	struct pollfd pfds[2 + ONUD_MAX_CLIENTS];
	int cidx[2 + ONUD_MAX_CLIENTS];

	while (!g_stop) {
		uint64_t now_ms = onud_mono_ms();
		int nfds = build_pollfds(s, pfds, cidx);
		int rc = poll(pfds, (nfds_t)nfds, next_timeout_ms(s, now_ms));

		now_ms = onud_mono_ms();
		if (rc > 0) {
			int i;

			for (i = 0; i < nfds; i++) {
				if ((pfds[i].revents & (POLLIN | POLLHUP | POLLERR)) == 0)
					continue;
				if (cidx[i] == -1)
					drain_udp(s, now_ms);
				else if (cidx[i] == -2)
					ipc_accept_client(s, now_ms);
				else
					ipc_handle_client(s, cidx[i], now_ms);
			}
		}
		maintenance_tick(s, now_ms);
	}
}

static int parse_args(int argc, char **argv, struct onud_cfg *cfg, const char **client_sock)
{
	int opt;

	while ((opt = getopt(argc, argv, "l:p:o:P:t:T:s:O:S:I:F:R:avqC:")) != -1) {
		if (opt == 'C')
			*client_sock = optarg;
		else if (opt == '?')
			return -1;
		else
			apply_opt(cfg, opt, optarg);
	}
	return 0;
}

static bool daemon_init(struct onud_state *s)
{
	snprintf(s->cfg.sock_path, sizeof(s->cfg.sock_path), "%s/onud.sock", s->cfg.state_dir);
	snprintf(s->cfg.state_path, sizeof(s->cfg.state_path), "%s/state.json", s->cfg.state_dir);
	snprintf(s->cfg.state_tmp, sizeof(s->cfg.state_tmp), "%s/.state.tmp", s->cfg.state_dir);

	if (sfp_init(s) && init_udp_socket(s) && ipc_init(s))
		return true;
	syslog(LOG_ERR, "initialization failed (listen=%s:%u state_dir=%s)",
	       s->cfg.listen_addr, s->cfg.listen_port, s->cfg.state_dir);
	return false;
}

int main(int argc, char **argv)
{
	static struct onud_state st;
	const char *client_sock = NULL;

	cfg_defaults(&st.cfg);
	st.udp_fd = -1;
	st.unix_fd = -1;
	st.ioctl_fd = -1;
	if (parse_args(argc, argv, &st.cfg, &client_sock) != 0)
		return 2;
	if (client_sock)
		return ipc_client_run(client_sock, optind < argc ? argv[optind] : "status");

	openlog("onud", LOG_PID, LOG_DAEMON);
	setlogmask(LOG_UPTO(st.cfg.verbose_log ? LOG_DEBUG : LOG_WARNING));

	if (!daemon_init(&st)) {
		ipc_close(&st);
		if (st.udp_fd >= 0)
			close(st.udp_fd);
		sfp_free(&st);
		closelog();
		return 1;
	}
	signal(SIGPIPE, SIG_IGN);
	signal(SIGINT, on_sig);
	signal(SIGTERM, on_sig);
	st.st.start_mono_ms = onud_mono_ms();
	st.st.last_push_mono_ms = st.st.start_mono_ms;
	syslog(LOG_INFO, "started listen=%s:%u onu=%s:%u sfp=%s verbose=%d",
	       st.cfg.listen_addr, st.cfg.listen_port, st.cfg.onu_ip, st.cfg.onu_port,
	       st.cfg.sfp_ifaces, st.cfg.verbose_log ? 1 : 0);
	sfp_poll_all(&st, st.st.start_mono_ms);
	(void)ipc_write_state_file(&st, st.st.start_mono_ms);

	run_loop(&st);

	syslog(LOG_INFO, "stopping");
	ipc_close(&st);
	close(st.udp_fd);
	sfp_free(&st);
	closelog();
	return 0;
}
