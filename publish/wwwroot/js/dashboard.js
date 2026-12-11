import { hub, invoke } from './signaling.js';
import * as rtc from './webrtc.js';
import { attachChannel, chooseFolder, release, totalBytes } from './fileTransfer.js';

const $ = id => document.getElementById(id);
const active = new Map();
const downloads = new Map();
const limit = Number($('app').dataset.limit) * 1024 ** 2;
let history = JSON.parse(sessionStorage.getItem('teamdrop.history') || '[]');
const interrupted = JSON.parse(sessionStorage.getItem('teamdrop.pending') || '[]');
if (interrupted.length) {
    history = [...interrupted, ...history].slice(0, 50);
    sessionStorage.setItem('teamdrop.history', JSON.stringify(history));
    sessionStorage.removeItem('teamdrop.pending');
}
let name = localStorage.getItem('teamdrop.name') || '';
let online = false, showingHistory = false, target, promptId, choosing = false;
let lastPaint = 0;
const text = (tag, value, cls) => {
    const node = document.createElement(tag);
    node.textContent = value;
    if (cls) node.className = cls;
    return node;
};
const icon = id => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS(svg.namespaceURI, 'use');
    use.setAttribute('href', '#' + id);
    svg.append(use);
    return svg;
};
function size(n) {
    if (n < 1024) return n + ' B';
    const unit = Math.min(4, Math.floor(Math.log(n) / Math.log(1024)));
    return (n / 1024 ** unit).toFixed(1) + ' ' + ['B','KiB','MiB','GiB','TiB'][unit];
}
function notice(message) { $('notice').hidden = false; $('notice').textContent = message; }
function showRoster(peers) {
    if (online) $('networkText').textContent = 'Local network · ' + (peers.length + 1) + ' online';
    $('peers').replaceChildren();
    $('peerCount').textContent = peers.length + ' online';
    $('emptyPeers').hidden = !!peers.length;
    for (const peer of peers) {
        const card = text('button', '', 'device');
        const label = text('span', peer.name);
        label.append(text('span', 'Online', 'online'));
        card.append(icon('computer'), label, text('span', 'Send files ↗', 'send'));
        card.onclick = () => { target = peer; $('picker').click(); };
        card.ondragover = event => { event.preventDefault(); card.classList.add('drag'); };
        card.ondragleave = () => card.classList.remove('drag');
        card.ondrop = event => {
            event.preventDefault(); card.classList.remove('drag');
            request(peer, Array.from(event.dataTransfer.files));
        };
        $('peers').append(card);
    }
}
async function refresh() {
    if (!online) return;
    const peers = await invoke('GetConnectedUsers');
    if (online) showRoster(peers);
}
function connected(value) {
    online = value;
    $('network').classList.toggle('connected', value);
    $('networkText').textContent = value ? 'Connected · Local network' : 'Disconnected';
    $('identity').hidden = !value;
    $('identity').textContent = name;
    $('identity').title = 'Change display name';
    $('join').hidden = value;
    $('joined').hidden = !value;
    if (!value) showRoster([]);
}
async function register() {
    await invoke('RegisterUser', name);
    connected(true);
    await refresh();
}
async function join() {
    if (!window.isSecureContext || !window.RTCPeerConnection || !crypto.randomUUID) {
        notice('Open TeamDrop in a WebRTC-capable browser using trusted HTTPS or localhost.');
        return;
    }
    $('joinButton').disabled = true;
    try {
        if (hub.state === 'Disconnected') await hub.start();
        if (online) {
            await invoke('UpdateDisplayName', name);
            connected(true);
        } else await register();
        localStorage.setItem('teamdrop.name', name);
    } catch { notice('Could not join the workspace. Check the local network and try again.'); }
    finally { $('joinButton').disabled = false; }
}
$('name').value = name;
$('join').onsubmit = event => {
    event.preventDefault();
    const value = $('name').value.trim();
    if (!value) return;
    name = value;
    join();
};
$('identity').onclick = () => {
    $('join').hidden = false;
    $('joined').hidden = true;
    $('joinButton').textContent = 'Save name';
    $('name').focus(); $('name').select();
};
document.documentElement.dataset.theme = localStorage.getItem('teamdrop.theme') || 'light';
$('theme').onclick = () => {
    const value = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = value;
    localStorage.setItem('teamdrop.theme', value);
};
$('picker').onchange = () => {
    request(target, Array.from($('picker').files));
    $('picker').value = '';
};
function add(t) {
    Object.assign(t, { bytes: 0, index: 0, downloads: [], touched: Date.now() });
    active.set(t.id, t);
    rememberPending();
    showingHistory = false;
    render();
}
function rememberPending() {
    const pending = [...active.values()].map(t => ({
        id:t.id, peer:t.peer, files:t.files.map(f => f.name), status:'Failed',
        detail:'This tab closed or refreshed during the transfer.', time:Date.now()
    }));
    sessionStorage.setItem('teamdrop.pending', JSON.stringify(pending));
}
async function request(peer, files) {
    if (!files.length) return;
    if (files.length > 64) return notice('Select up to 64 files at a time.');
    const t = { id: crypto.randomUUID(), peer: peer.name, files, outgoing: true, status: 'Awaiting approval' };
    add(t);
    try { await invoke('SendTransferRequest', t.id, peer.id, files.map(f => ({ name: f.name, size: f.size }))); }
    catch { finish(t, 'Failed', 'The device is unavailable or its request queue is full.'); }
}
function promptNext() {
    if (choosing) return;
    const t = [...active.values()].find(x => x.status === 'Incoming request');
    if (promptId === t?.id) return;
    if ($('incoming').open) $('incoming').close();
    promptId = t?.id;
    if (!t) return;
    $('incomingTitle').textContent = t.peer + ' wants to send files';
    $('manifest').replaceChildren(...t.files.map(f => text('li', f.name + ' · ' + size(f.size))));
    $('total').textContent = t.files.length + ' file(s) · ' + size(totalBytes(t.files));
    $('incoming').showModal();
}
$('incoming').oncancel = event => { event.preventDefault(); $('reject').click(); };
$('reject').onclick = () => stop(active.get(promptId), 'RejectTransferRequest', 'Rejected');
$('accept').onclick = async () => {
    const t = active.get(promptId);
    if (!t || choosing) return;
    choosing = true;
    $('accept').disabled = $('reject').disabled = true;
    try {
        const held = [...downloads.values()].flat().reduce((n,f) => n + f.size, 0);
        await chooseFolder(t, limit - held);
        if (t.ended) return;
        prepare(t);
        await invoke('AcceptTransferRequest', t.id);
    } catch (error) {
        const detail = error.name === 'AbortError' ? 'Folder selection was cancelled.' :
            error.message.startsWith('Use desktop') ? error.message : 'Could not accept. Check folder access and whether both devices are available.';
        await fail(t, detail);
    } finally {
        choosing = false;
        $('accept').disabled = $('reject').disabled = false;
        render();
    }
};
function prepare(t) {
    t.status = 'Connecting';
    t.touched = Date.now();
    rtc.preparePeer(t, channelReady, fail);
    render();
}
function channelReady(t, channel) {
    attachChannel(t, channel, { progress, fail, complete: async task => {
        await invoke('CompleteTransfer', task.id);
        finish(task, 'Received', task.folder ? 'Saved in ' + task.folder.name : 'Verified files are ready to download.');
    } });
}
function progress(t) {
    t.touched = Date.now();
    t.status = t.outgoing ? 'Sending' : 'Receiving';
    if (performance.now() - lastPaint > 150) render();
}
function finish(t, status, detail = '') {
    if (!t || t.ended) return;
    t.ended = true;
    active.delete(t.id);
    rememberPending();
    release(t).catch(() => {});
    if (status === 'Received' && t.downloads.length) downloads.set(t.id, t.downloads);
    else for (const file of t.downloads) URL.revokeObjectURL(file.url);
    history.unshift({ id:t.id, peer:t.peer, files:t.files.map(f => f.name), status, detail, time:Date.now() });
    while (history.length > 50) clearLinks(history.pop().id);
    sessionStorage.setItem('teamdrop.history', JSON.stringify(history));
    showingHistory = !active.size;
    notice(status + ' · ' + t.peer + (detail ? ' — ' + detail : ''));
    render();
}
function clearLinks(id) {
    for (const f of downloads.get(id) || []) URL.revokeObjectURL(f.url);
    downloads.delete(id);
}
async function stop(t, method, status, detail) {
    if (!t || t.ended) return;
    t.notification = invoke(method, t.id).catch(() => {});
    finish(t, status, detail);
    await t.notification;
}
function fail(t, detail) { return stop(t, 'FailTransfer', 'Failed', detail); }

function watch(event, fn) {
    hub.on(event, async (id, value) => {
        const t = active.get(id);
        if (!t) return;
        try { await fn(t, value); }
        catch { await fail(t, 'Could not establish a direct connection. Check both devices and the LAN firewall.'); }
    });
}
hub.on('Incoming', r => add({ id:r.id, peer:r.sender.name, files:r.files, outgoing:false, status:'Incoming request' }));
hub.on('RosterChanged', () => refresh().catch(() => {}));
watch('accept', async t => { prepare(t); await rtc.offer(t, channelReady); });
for (const type of ['offer', 'answer']) watch(type, (t, sdp) => rtc.description(t, type, sdp));
watch('ice', rtc.candidate);
watch('reject', t => finish(t, 'Rejected'));
watch('cancel', t => finish(t, 'Cancelled'));
watch('fail', t => finish(t, 'Failed', 'The other device could not complete the transfer.'));
watch('offline', t => finish(t, 'Failed', 'The other device left the workspace.'));
watch('complete', t => finish(t, 'Sent', 'Receiver verified every file.'));
function disconnected() {
    connected(false);
    for (const t of active.values()) finish(t, 'Failed', 'The local signaling connection was interrupted.');
}
hub.onreconnecting(disconnected);
hub.onclose(disconnected);
hub.onreconnected(() => register().catch(() => notice('Rejoin the workspace to reconnect.')));

function render() {
    lastPaint = performance.now();
    $('activeCount').textContent = active.size;
    $('activeTab').setAttribute('aria-pressed', !showingHistory);
    $('historyTab').setAttribute('aria-pressed', showingHistory);
    const area = $('activity');
    area.replaceChildren();
    for (const t of showingHistory ? history : active.values()) {
        const row = text('div', '', 'record');
        const title = showingHistory ? t.files.join(', ') : t.files[t.index].name;
        row.append(text('h3', title, 'row-title'), text('div', t.status + ' · ' + t.peer, 'meta'));
        if (showingHistory) {
            row.append(text('div', new Date(t.time).toLocaleTimeString() + (t.detail ? ' · ' + t.detail : ''), 'meta'));
            for (const f of downloads.get(t.id) || []) {
                const a = text('a', 'Download ' + f.name);
                a.href = f.url; a.download = f.name; row.append(a);
            }
            if (downloads.has(t.id)) {
                const clear = text('button', 'Release downloads');
                clear.onclick = () => { clearLinks(t.id); render(); };
                row.append(clear);
            }
        } else {
            const bytes = t.bytes, total = t.files[t.index].size;
            const done = t.files.slice(0, t.index).reduce((a,f) => a + f.size, bytes);
            const speed = t.started ? done / Math.max(.001,(performance.now() - t.started) / 1000) : 0;
            const percent = total ? Math.floor(100 * bytes / total) : 0;
            const bar = document.createElement('progress');
            bar.max = 100; bar.value = percent; bar.setAttribute('aria-label', 'File progress');
            row.append(bar, text('div', (t.index+1) + '/' + t.files.length + ' · ' + percent + '% · ' + size(bytes) + ' / ' + size(total), 'meta'));
            row.append(text('div', (speed / 1e6).toFixed(1) + ' MB/s · ' + (speed ? Math.ceil((totalBytes(t.files)-done)/speed) + 's remaining' : 'Estimating time'), 'meta'));
            const cancel = text('button', 'Cancel');
            cancel.onclick = () => stop(t, 'CancelTransfer', 'Cancelled');
            row.append(cancel);
        }
        area.append(row);
    }
    if (!area.children.length) {
        const empty = text('div', '', 'empty');
        empty.append(icon('files'), text('h3', showingHistory ? 'No transfer history yet' : 'No active transfers'),
            text('p', showingHistory ? 'Finished transfers appear here for this tab.' : 'Progress appears here while files are moving.'));
        area.append(empty);
    }
    promptNext();
}
$('activeTab').onclick = () => { showingHistory = false; render(); };
$('historyTab').onclick = () => { showingHistory = true; render(); };
setInterval(() => {
    for (const t of active.values()) {
        const pending = ['Incoming request', 'Awaiting approval'].includes(t.status);
        if (Date.now() - t.touched > (pending ? 300000 : 90000))
            fail(t, pending ? 'The request expired.' : 'No progress. Check network access between the two devices.');
    }
}, 5000);
render();
if (name) join();
