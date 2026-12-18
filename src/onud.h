/* SPDX-License-Identifier: GPL-2.0-or-later */
#ifndef ONUD_H
#define ONUD_H

#include <netinet/in.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define ONUD_MAX_PKT        1600
#define ONUD_MAX_HISTORY    1800
#define ONUD_DEF_HISTORY    300
#define ONUD_ACK_RING       32
#define ONUD_MAX_CLIENTS    8
#define ONUD_CMD_WAIT_MS    1800ULL
#define ONUD_STATE_CAP      65536
#define ONUD_STR_MED        64
#define ONUD_DIR_MAX        88
#define ONUD_PATH_MAX       108

struct onud_cfg {
	char listen_addr[ONUD_STR_MED];
	uint16_t listen_port;
	char onu_ip[ONUD_STR_MED];
	uint16_t onu_port;
	char token[ONUD_STR_MED];
	char state_dir[ONUD_DIR_MAX];
	char sock_path[ONUD_PATH_MAX];
	char state_path[ONUD_PATH_MAX];
	char state_tmp[ONUD_PATH_MAX];
	uint32_t history_cap;
	uint32_t offline_ms;
	uint32_t time_push_s;
	bool strict_ip;
};

struct pkt_slot {
	uint64_t rx_wall_ms;
	uint16_t len;
	char json[ONUD_MAX_PKT];
};

struct onud_stats {
	uint64_t start_mono_ms;
	uint64_t last_rx_mono_ms;
	uint64_t last_rx_wall_ms;
	uint64_t last_telem_mono_ms;
	uint64_t last_push_mono_ms;
	uint64_t last_seq;
	uint64_t last_up_s;
	uint64_t rx_telem;
	uint64_t rx_meta;
	uint64_t rx_ack;
	uint64_t rx_time_req;
	uint64_t rx_bad_src;
	uint64_t rx_bad_pkt;
	uint64_t tx_time_rsp;
	uint64_t tx_time_set;
	uint64_t tx_cmd;
	uint64_t tx_err;
	uint64_t state_writes;
	uint32_t reboots_seen;
};

struct ipc_client {
	int fd;
	char req[1024];
	size_t req_len;
	char wait_id[32];
	uint64_t deadline_ms;
	bool waiting_ack;
};

struct onud_state {
	struct onud_cfg cfg;
	struct onud_stats st;
	int udp_fd;
	int unix_fd;
	uint32_t onu_ip_be;
	uint16_t peer_port;
	bool peer_seen;
	bool state_dirty;
	uint64_t last_state_write_ms;
	uint32_t cmd_seq;

	struct pkt_slot *hist;
	uint32_t hist_cap;
	uint32_t hist_head;
	uint32_t hist_count;
	uint32_t latest_telem_idx;
	bool has_telem;

	struct pkt_slot acks[ONUD_ACK_RING];
	uint32_t ack_head;
	uint32_t ack_count;

	struct pkt_slot latest_meta;
	struct ipc_client clients[ONUD_MAX_CLIENTS];
};

/* ring.c */
uint64_t onud_mono_ms(void);
int64_t onud_wall_ms(void);
bool ring_init(struct onud_state *s, uint32_t cap);
void ring_free(struct onud_state *s);
void ring_push_telem(struct onud_state *s, const char *json, size_t len, uint64_t wall_ms);
void ring_set_meta(struct onud_state *s, const char *json, size_t len, uint64_t wall_ms);
void ring_push_ack(struct onud_state *s, const char *json, size_t len, uint64_t wall_ms);
size_t ring_format_state_json(const struct onud_state *s, uint64_t now_ms, char *buf, size_t cap);
size_t ring_format_history(const struct onud_state *s, uint32_t limit, bool json_wrap,
			   char *buf, size_t cap);

/* proto.c */
bool proto_json_get_str(const char *json, size_t jlen, const char *key, char *out, size_t cap);
bool proto_json_get_ll(const char *json, size_t jlen, const char *key, long long *out);
bool proto_validate_json_obj(const char *buf, size_t *len_io);
bool proto_send_udp(struct onud_state *s, const struct sockaddr_in *dst,
		    const char *buf, size_t len);
void proto_send_time_set(struct onud_state *s, uint64_t now_ms);
void proto_handle_udp(struct onud_state *s, const char *raw, size_t len,
		      const struct sockaddr_in *src, uint64_t now_ms, int64_t rx_wall_ms);
bool proto_send_cmd_json(struct onud_state *s, const char *req_json,
			 char *id_out, size_t id_cap, char *err, size_t err_cap);

/* ipc.c */
bool ipc_init(struct onud_state *s);
void ipc_close(struct onud_state *s);
bool ipc_write_state_file(struct onud_state *s, uint64_t now_ms);
void ipc_accept_client(struct onud_state *s, uint64_t now_ms);
void ipc_handle_client(struct onud_state *s, int idx, uint64_t now_ms);
void ipc_notify_ack(struct onud_state *s, const char *ack_id, const char *ack_json, size_t len);
void ipc_expire_clients(struct onud_state *s, uint64_t now_ms);
int ipc_client_run(const char *sock_path, const char *request);

#endif
