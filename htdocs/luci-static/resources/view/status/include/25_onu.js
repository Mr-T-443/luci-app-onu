'use strict';
'require baseclass';
'require rpc';

var callStatus = rpc.declare({ object: 'luci.onu', method: 'status', expect: {} });

function at(arr, idx, def) {
	if (!Array.isArray(arr) || arr[idx] == null)
		return def;
	return arr[idx];
}

function prop(obj, key, def) {
	if (!obj || obj[key] == null)
		return def;
	return obj[key];
}

function row(label, value) {
	return E('tr', { class: 'tr' }, [
		E('td', { class: 'td left', style: 'width:33%' }, label),
		E('td', { class: 'td left' }, value)
	]);
}

function fmtOptics(o) {
	if (!o)
		return '-';
	var rx = (o.rx != null) ? Number(o.rx).toFixed(2) + ' dBm' : '-';
	var tx = (o.tx != null) ? Number(o.tx).toFixed(2) + ' dBm' : '-';
	var t = (o.t != null) ? Number(o.t).toFixed(1) + ' °C' : '-';
	var soc = (o.soc != null) ? Number(o.soc).toFixed(1) + ' °C' : '-';
	return 'RX ' + rx + ' / TX ' + tx + ' | Module ' + t + ' / SoC ' + soc;
}

function fmtEpon(e) {
	if (!e)
		return '-';
	var f = prop(e, 'f', []), ll = prop(e, 'll', []), s = prop(e, 's', []);
	var link = at(f, 0, 0) ? 'Active' : (at(f, 6, 0) ? 'Signal' : 'Down');
	var llid = at(ll, 0, 0) ? ('LLID 0x' + Number(at(ll, 1, 0)).toString(16)) : 'No LLID';
	return link + ' | ' + llid + ' | OAM ' + at(s, 0, '-') + ' (' + at(s, 3, '-') + ')';
}

function fmtSlotClk(t, m) {
	var sl = prop(prop(t, 'sys', {}), 'sl', [-1, -1, -1]);
	var clk = prop(t, 'clk', []);
	var cstr = at(clk, 0, 0) ? ('Clock S' + at(clk, 2, 0) + ' (' + at(clk, 3, 0) + 'ms)') : 'Clock Unsynced';
	var fw = prop(m, 'fw', '');
	return 'Slot R' + at(sl, 0, -1) + '/C' + at(sl, 1, -1) + ' | ' + cstr + (fw ? (' | ' + fw) : '');
}

return baseclass.extend({
	title: _('SFP ONU'),

	load: function() {
		return L.resolveDefault(callStatus(), null);
	},

	render: function(st) {
		if (!st || (!st.telem && !st.daemon))
			return E('div', { class: 'cbi-section' }, 'onud collector is not running.');

		var t = prop(st, 'telem', {});
		var m = prop(st, 'meta', {});
		var uni = prop(prop(t, 'sw', {}), 'uni', []);
		var stateStr = st.online ? ('Online (' + prop(st, 'onu_ip', '-') + ')') : 'Offline / Waiting for UDP telemetry';
		var rateStr = (uni.length > 6) ? ('RX ' + at(uni, 5, 0) + ' kbps / TX ' + at(uni, 6, 0) + ' kbps') : '-';

		return E('table', { class: 'table' }, [
			row('Status', stateStr),
			row('EPON / OAM', fmtEpon(prop(t, 'epon', null))),
			row('Optics & Thermal', fmtOptics(prop(t, 'opt', null))),
			row('UNI Rate', rateStr),
			row('Firmware & Clock', fmtSlotClk(t, m))
		]);
	}
});
