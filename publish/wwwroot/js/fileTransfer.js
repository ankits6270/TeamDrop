// Both browser buffers and the receiver's disk queue need a bound. The sender
// waits for a receiver acknowledgement after each 256 KiB window.
const CHUNK = 16 * 1024;
const WINDOW = 256 * 1024;
export const totalBytes = files => files.reduce((sum, f) => sum + f.size, 0);

function safeName(name) {
    let value = name.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, '_')
        .slice(0, 160).replace(/[. ]+$/g, '');
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(value)) value = '_' + value;
    return value || 'file';
}

function ensureLive(t) {
    if (t.ended) throw new Error('Transfer closed');
}
function waitFor(t, name) {
    ensureLive(t);
    return new Promise((resolve, reject) => { t[name] = { resolve, reject }; });
}
function wake(t, name) {
    t[name]?.resolve();
    t[name] = null;
}

export async function chooseFolder(t, available) {
    if (totalBytes(t.files) <= available) return;
    if (!window.showDirectoryPicker) throw new Error('Use desktop Edge or Chrome over trusted HTTPS to receive a transfer this large.');
    const parent = await window.showDirectoryPicker({ mode: 'readwrite' });
    ensureLive(t);
    // An unpredictable folder and a numeric prefix keep duplicate names apart.
    t.folder = await parent.getDirectoryHandle('TeamDrop-' + crypto.randomUUID(), { create: true });
}

export function attachChannel(t, channel, callbacks) {
    t.channel = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = CHUNK * 2;
    channel.onbufferedamountlow = () => wake(t, 'drain');
    // Signaling and data use different transports. Give an in-flight cancel or
    // completion message time to arrive before classifying a close as failure.
    const interrupted = () => {
        if (t.ended || t.finishing || t.closeTimer) return;
        t.closeTimer = setTimeout(() => callbacks.fail(t, 'The direct connection was interrupted.'), 3000);
    };
    channel.onerror = interrupted;
    channel.onclose = () => {
        interrupted();
    };
    channel.onopen = () => {
        t.started = performance.now();
        callbacks.progress(t);
        if (t.outgoing) sendFiles(t, callbacks).catch(() => callbacks.fail(t, 'Could not read or send the selected file.'));
    };
    let sequence = Promise.resolve();
    // File writes are asynchronous. Process ordered messages in arrival order.
    channel.onmessage = ({ data }) => {
        sequence = sequence.then(async () => {
            ensureLive(t);
            if (t.outgoing) {
                if (data !== 'ack' || !t.ack) throw new Error();
                wake(t, 'ack');
            } else {
                await receive(t, data, callbacks);
            }
        }).catch(() => callbacks.fail(t, 'Transfer failed. Check disk space, folder permissions and file integrity.'));
    };
}

async function sendFiles(t, callbacks) {
    for (const [index, file] of t.files.entries()) {
        t.index = index;
        t.bytes = 0;
        const hash = sha256.create();
        t.channel.send(JSON.stringify({ kind: 'start', index }));
        for (let offset = 0; offset < file.size; offset += CHUNK) {
            ensureLive(t);
            if (t.channel.bufferedAmount > CHUNK * 4) await waitFor(t, 'drain');
            const chunk = await file.slice(offset, offset + CHUNK).arrayBuffer();
            ensureLive(t);
            hash.update(chunk);
            t.channel.send(chunk);
            t.bytes += chunk.byteLength;
            if (t.bytes % WINDOW === 0) {
                const ack = waitFor(t, 'ack');
                t.channel.send('window');
                await ack;
                callbacks.progress(t);
            }
        }
        const ack = waitFor(t, 'ack');
        t.channel.send(JSON.stringify({ kind: 'end', digest: hash.hex() }));
        await ack;
        callbacks.progress(t);
    }
    // Receiver reports success through the authorized hub after final commit.
    t.finishing = true;
    t.channel.send('done');
}

async function receive(t, data, callbacks) {
    if (data instanceof ArrayBuffer) {
        if (!t.hash || data.byteLength > CHUNK || t.bytes + data.byteLength > t.files[t.index].size) throw new Error();
        t.hash.update(data);
        t.parts.push(data);
        t.bytes += data.byteLength;
        if (t.writer && t.bytes % WINDOW === 0) await flushDisk(t);
        callbacks.progress(t);
        return;
    }
    if (data === 'window' && t.hash) { t.channel.send('ack'); return; }
    if (data === 'done' && !t.hash && t.next === t.files.length) {
        t.finishing = true;
        await callbacks.complete(t);
        return;
    }
    const message = JSON.parse(data);
    if (message.kind === 'start' && !t.hash && message.index === (t.next || 0) && message.index < t.files.length) {
        t.index = message.index;
        t.bytes = 0;
        t.hash = sha256.create();
        const name = safeName(t.files[t.index].name);
        t.outputName = String(t.index + 1).padStart(2, '0') + '-' + name;
        t.parts = [];
        if (t.folder) {
            const handle = await t.folder.getFileHandle(t.outputName, { create: true });
            const writer = await handle.createWritable();
            if (t.ended) {
                await writer.abort();
                await t.folder.removeEntry(t.outputName);
                return;
            }
            t.writer = writer;
        }
        callbacks.progress(t);
        return;
    }
    if (message.kind !== 'end' || !t.hash || t.bytes !== t.files[t.index].size || t.hash.hex() !== message.digest) throw new Error();
    if (t.writer) {
        await flushDisk(t);
        await t.writer.close();
        t.writer = null;
    } else {
        const blob = new Blob(t.parts);
        t.parts = null;
        t.downloads.push({ name: t.outputName, url: URL.createObjectURL(blob), size: blob.size });
    }
    ensureLive(t);
    t.outputName = null;
    t.hash = null;
    t.next = t.index + 1;
    t.channel.send('ack');
}

// Coalesce the 16 KiB messages into bounded writes to avoid a filesystem
// transaction for every packet. The following window ack waits for this write.
async function flushDisk(t) {
    if (t.parts.length) {
        await t.writer.write(new Blob(t.parts));
        t.parts = [];
    }
}

export async function release(t) {
    clearTimeout(t.closeTimer);
    for (const key of ['ack', 'drain']) t[key]?.reject(new Error('Transfer closed'));
    // Stop reading immediately. Notify the peer of the outcome before closing
    // the transport so a deliberate cancellation keeps its reason.
    const close = () => { t.channel?.close(); t.pc?.close(); };
    if (t.notification) t.notification.finally(close);
    else close();
    if (t.writer) await t.writer.abort().catch(() => {});
    if (t.folder && t.outputName) await t.folder.removeEntry(t.outputName).catch(() => {});
    t.parts = null;
    t.hash = null;
}
