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
		E('td', { class: 'td left', width: '33%' }, label),
		E('td', { class: 'td left' }, value)
	]);
}

function badge(text, cls) {
	return E('span', { class: 'label ' + (cls || '') }, text);
}

function progressbar(used, total) {
	if (!total || total <= 0)
		return '—';
	var pct = Math.max(0, Math.min(100, Math.floor((used / total) * 100)));
	var title = (used / 1024).toFixed(1) + ' MiB / ' + (total / 1024).toFixed(1) + ' MiB (' + pct + '%)';
	return E('div', { class: 'cbi-progressbar', title: title }, [
		E('div', { style: 'width:' + pct + '%' })
	]);
}

function fmtOptics(o) {
	if (!o)
		return '—';
	var rx = (o.rx != null) ? Number(o.rx).toFixed(2) + ' dBm' : 'No Signal';
	var tx = (o.tx != null) ? Number(o.tx).toFixed(2) + ' dBm' : 'Off';
	var t = (o.t != null) ? Number(o.t).toFixed(1) + ' °C' : '—';
	var soc = (o.soc != null) ? Number(o.soc).toFixed(1) + ' °C' : '—';
	return 'RX ' + rx + ' / TX ' + tx + '  •  Module ' + t + ' / SoC ' + soc;
}

function fmtEpon(e) {
	if (!e)
		return '—';
	var f = prop(e, 'f', []), ll = prop(e, 'll', []), s = prop(e, 's', []);
	var link = at(f, 0, 0) ? 'Active' : (at(f, 6, 0) ? 'Signal' : 'Down');
	var llid = at(ll, 0, 0) ? ('LLID 0x' + Number(at(ll, 1, 0)).toString(16)) : 'Unregistered';
	return link + '  •  ' + llid + '  •  OAM ' + at(s, 0, '—') + ' (' + at(s, 3, '—') + ')';
}

function fmtStatusCell(st, m, t) {
	var sl = prop(prop(t, 'sys', {}), 'sl', [-1, -1, -1]);
	var clk = prop(t, 'clk', []);
	var d = prop(m, 'ddm', {});
	var model = prop(d, 'vendor', '') ? (d.vendor + ' ' + prop(d, 'part', '')) : prop(st, 'onu_ip', '—');
	return E('span', {}, [
		badge(st.online ? 'ONLINE' : 'OFFLINE', st.online ? 'success' : 'warning'),
		' ',
		badge('SLOT ' + at(sl, 0, '?') + (at(sl, 0, -1) === at(sl, 1, -2) ? ' COMMITTED' : ' TRIAL'), 'notice'),
		' ',
		badge(at(clk, 0, 0) ? ('CLK S' + at(clk, 2, 0)) : 'CLK UNSYNCED', at(clk, 0, 0) ? 'important' : 'warning'),
		'  ' + model + ' (' + prop(st, 'onu_ip', '—') + ')'
	]);
}

return baseclass.extend({
	title: _('SFP ONU'),

	load: function() {
		return L.resolveDefault(callStatus(), null);
	},

	render: function(st) {
		if (!st || (!st.telem && !st.daemon))
			return E('div', { class: 'cbi-section' }, 'onud collector is not running.');

		var t = prop(st, 'telem', {}), m = prop(st, 'meta', {});
		var uni = prop(prop(t, 'sw', {}), 'uni', []);
		var mem = prop(prop(t, 'sys', {}), 'mem', []);
		var rateStr = (uni.length > 6) ? ('RX ' + at(uni, 5, 0) + ' kbps  /  TX ' + at(uni, 6, 0) + ' kbps') : '—';
		var memUsed = Math.max(0, at(mem, 0, 0) - at(mem, 1, 0));

		return E('table', { class: 'table' }, [
			row('Status', fmtStatusCell(st, m, t)),
			row('EPON / OAM', fmtEpon(prop(t, 'epon', null))),
			row('Optics & Thermal', fmtOptics(prop(t, 'opt', null))),
			row('UNI Throughput', rateStr),
			row('ONU Memory Used', progressbar(memUsed, at(mem, 0, 0))),
			row('Firmware', prop(m, 'fw', '—'))
		]);
	}
});
