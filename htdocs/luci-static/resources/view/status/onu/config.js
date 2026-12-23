'use strict';
'require view';
'require form';
'require uci';

function addCollectorTab(s) {
	var o = s.taboption('collector', form.ListValue, 'backend', 'ONU Backend Mode',
		'auto (recommended): uses native DG-GR6011 rtl9603d-pon telemetry when present, else SFP ONU (onud).');
	o.value('auto', 'Auto-detect');
	o.value('native', 'Native DG-GR6011 PON (read-only)');
	o.value('sfp', 'SFP ONU Stick (onud UDP)');
	o.default = 'auto';
	o.rmempty = false;

	o = s.taboption('collector', form.Flag, 'enabled', 'Enable onud daemon');
	o.default = '1';
	o.rmempty = false;

	o = s.taboption('collector', form.Value, 'onu_ip', 'ONU Stick IP Address',
		'Only UDP telemetry/time packets from this IPv4 address are accepted.');
	o.datatype = 'ip4addr';
	o.default = '192.168.0.1';
	o.rmempty = false;

	o = s.taboption('collector', form.Value, 'onu_port', 'ONU Stick UDP Port',
		'Default command/time destination port on the SFP stick (matches local_port in sfp-telem.ini).');
	o.datatype = 'port';
	o.default = '4178';
	o.rmempty = false;

	o = s.taboption('collector', form.Value, 'listen_addr', 'Router Bind Address');
	o.datatype = 'ip4addr';
	o.default = '0.0.0.0';
	o.rmempty = false;

	o = s.taboption('collector', form.Value, 'listen_port', 'Router Listen UDP Port',
		'Matches router: <ip>:<port> in /etc/config/sfp-telem.ini on the ONU stick.');
	o.datatype = 'port';
	o.default = '4177';
	o.rmempty = false;

	o = s.taboption('collector', form.Value, 'token', 'Shared Command Token (Optional)',
		'If non-empty, must match token: in /etc/config/sfp-telem.ini. Stored in 0600 RAM tmpfs when running.');
	o.password = true;
	o.optional = true;

	o = s.taboption('collector', form.Value, 'history_size', 'In-RAM Ring Buffer Samples',
		'Stored strictly in RAM (zero flash/NVMe wear). 300 samples at 2 s = 10 minutes; max 1800.');
	o.datatype = 'range(16,1800)';
	o.default = '300';

	o = s.taboption('collector', form.Value, 'offline_timeout_s', 'Offline Timeout (seconds)',
		'Mark ONU offline if no telemetry packet arrives within this interval.');
	o.datatype = 'range(3,300)';
	o.default = '10';
}

function addSfpTab(s) {
	var o = s.taboption('sfp', form.Flag, 'sfp_poll_enable', 'Monitor Host SFP Cages',
		'Read SFF-8472 EEPROM/DDM, kernel cage state, link speed, and traffic directly from router SFP interfaces.');
	o.default = '1';
	o.rmempty = false;

	o = s.taboption('sfp', form.Value, 'sfp_ifaces', 'Host SFP Interfaces',
		'Space-separated list of router SFP network interfaces to monitor (up to 4, e.g. "sfp1 sfp2").');
	o.default = 'sfp1 sfp2';
	o.depends('sfp_poll_enable', '1');

	o = s.taboption('sfp', form.Value, 'sfp_poll_s', 'Host SFP Poll Interval (seconds)',
		'How often onud samples live DDM (22-byte I2C read) and netdev counters for each host SFP cage.');
	o.datatype = 'range(1,60)';
	o.default = '2';
	o.depends('sfp_poll_enable', '1');
}

function addClockUiTab(s) {
	var o = s.taboption('clock_ui', form.Value, 'time_push_s', 'Periodic Time Push Interval (seconds)',
		'Proactively pushes router wall clock to ONU on reboot and every N seconds (default 300 s = 5 min keeps RTL9602C drift <1 s; 0 disables push while 4-timestamp time_req replies stay active).');
	o.datatype = 'range(0,86400)';
	o.default = '300';

	o = s.taboption('clock_ui', form.Value, 'ui_refresh_s', 'WebUI Refresh Interval (seconds)',
		'0 (recommended) follows OpenWrt LuCI global refresh interval (L.env.pollinterval) and respects the top-bar Auto Refresh toggle. Set 1..60 for a custom override.');
	o.datatype = 'range(0,60)';
	o.default = '0';
}

function addFirewallTab(s) {
	var o = s.taboption('firewall', form.Flag, 'manage_firewall', 'Auto-manage fw4 UDP Firewall Rule',
		'Automatically allows incoming UDP packets on Listen Port from ONU Stick IP in the selected zone.');
	o.default = '1';

	o = s.taboption('firewall', form.Value, 'fw_zone', 'Firewall Source Zone',
		'OpenWrt firewall zone containing the SFP ONU management interface (typically wan).');
	o.default = 'wan';
	o.depends('manage_firewall', '1');
}

return view.extend({
	load: function() {
		return uci.load('onu');
	},

	render: function() {
		var m = new form.Map('onu', 'SFP ONU & Host SFP Configuration',
			'Configure the zero-broker UDP+JSONL collector (onud), host SFP cages (sfp1/sfp2), clock sync, ' +
			'LuCI refresh behavior, and firewall rule. Saving and applying automatically reloads onud.');

		var s = m.section(form.NamedSection, 'main', 'onu', 'Settings');
		s.addremove = false;
		s.tab('collector', 'Collector & ONU');
		s.tab('sfp', 'Host SFP Cages');
		s.tab('clock_ui', 'Clock & WebUI');
		s.tab('firewall', 'Firewall');

		addCollectorTab(s);
		addSfpTab(s);
		addClockUiTab(s);
		addFirewallTab(s);

		return m.render();
	}
});
