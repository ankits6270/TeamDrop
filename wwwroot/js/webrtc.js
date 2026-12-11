import { invoke } from './signaling.js';

// Each accepted request owns one peer connection. Candidates may reach the
// other browser before setRemoteDescription has finished.
export function preparePeer(t, onChannel, fail) {
    const pc = t.pc = new RTCPeerConnection({ iceServers: [] });
    t.candidates = [];
    pc.onicecandidate = ({ candidate }) => {
        if (!candidate || candidate.type !== 'host' || t.ended) return;
        invoke('SendIceCandidate', t.id, candidate.candidate, candidate.sdpMid, candidate.sdpMLineIndex)
            .catch(() => fail(t, 'Could not exchange local network addresses.'));
    };
    pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed') fail(t, 'Direct connection failed. Check the LAN firewall and Wi-Fi client isolation.');
    };
    pc.ondatachannel = ({ channel }) => onChannel(t, channel);
    return pc;
}

export async function offer(t, onChannel) {
    onChannel(t, t.pc.createDataChannel('files', { ordered: true }));
    await t.pc.setLocalDescription(await t.pc.createOffer());
    await invoke('SendOffer', t.id, t.pc.localDescription.sdp);
}

export async function description(t, type, sdp) {
    await t.pc.setRemoteDescription({ type, sdp });
    for (const candidate of t.candidates.splice(0)) await t.pc.addIceCandidate(candidate);
    if (type === 'offer') {
        await t.pc.setLocalDescription(await t.pc.createAnswer());
        await invoke('SendAnswer', t.id, t.pc.localDescription.sdp);
    }
}

export async function candidate(t, value) {
    if (t.pc.remoteDescription) await t.pc.addIceCandidate(value);
    else t.candidates.push(value);
}
