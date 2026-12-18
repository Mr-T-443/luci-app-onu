'use strict';
'require view';
'require form';
'require uci';

return view.extend({
	load: function() {
		return uci.load('onu');
	},

	render: function() {
		var m = new form.Map('onu', 'SFP ONU Telemetry Configuration',
			'Configure the zero-broker UDP+JSONL collector (onud) for the RTL9602C SFP ONU stick. ' +
			'Saving and applying automatically reloads onud and updates its fw4 UDP firewall rule.');

		var s = m.section(form.NamedSection, 'main', 'onu', 'Collector & ONU Peer Settings');
		s.addremove = false;

		var o = s.option(form.Flag, 'enabled', 'Enable onud daemon');
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Value, 'onu_ip', 'ONU Stick IP Address',
			'Only UDP telemetry/time packets from this IPv4 address are accepted.');
		o.datatype = 'ip4addr';
		o.default = '192.168.0.1';
		o.rmempty = false;

		o = s.option(form.Value, 'onu_port', 'ONU Stick UDP Port',
			'Default command/time destination port on the SFP stick (matches local_port in sfp-telem.ini).');
		o.datatype = 'port';
		o.default = '4178';
		o.rmempty = false;

		o = s.option(form.Value, 'listen_addr', 'Router Bind Address');
		o.datatype = 'ip4addr';
		o.default = '0.0.0.0';
		o.rmempty = false;

		o = s.option(form.Value, 'listen_port', 'Router Listen UDP Port',
			'Matches router: <ip>:<port> in /etc/config/sfp-telem.ini on the ONU stick.');
		o.datatype = 'port';
		o.default = '4177';
		o.rmempty = false;

		o = s.option(form.Value, 'token', 'Shared Command Token (Optional)',
			'If non-empty, must match token: in /etc/config/sfp-telem.ini. Stored in 0600 RAM tmpfs when running.');
		o.password = true;
		o.optional = true;

		o = s.option(form.Value, 'history_size', 'In-RAM Ring Buffer Samples',
			'Stored strictly in RAM (zero flash/NVMe wear). 300 samples at 2 s = 10 minutes; max 1800.');
		o.datatype = 'range(16,1800)';
		o.default = '300';

		o = s.option(form.Value, 'offline_timeout_s', 'Offline Timeout (seconds)',
			'Mark ONU offline if no telemetry packet arrives within this interval.');
		o.datatype = 'range(3,300)';
		o.default = '10';

		o = s.option(form.Value, 'time_push_s', 'Periodic Time Push Interval (seconds)',
			'Proactively pushes router wall clock to ONU on reboot and every N seconds (0 disables push; 4-timestamp time_req responses always stay active).');
		o.datatype = 'range(0,86400)';
		o.default = '3600';

		o = s.option(form.Flag, 'manage_firewall', 'Auto-manage fw4 UDP Firewall Rule',
			'Automatically allows incoming UDP packets on Listen Port from ONU Stick IP in the selected zone.');
		o.default = '1';

		o = s.option(form.Value, 'fw_zone', 'Firewall Source Zone',
			'OpenWrt firewall zone containing the SFP ONU management interface (typically wan).');
		o.default = 'wan';
		o.depends('manage_firewall', '1');

		return m.render();
	}
});
