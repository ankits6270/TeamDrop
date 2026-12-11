"""Optional browser integration test. Run against a local development instance."""
import hashlib
import pathlib
import re
import sys
import tempfile
from playwright.sync_api import sync_playwright, expect

url = sys.argv[1]
errors = []
external = set()
instrument = """
window.RTCPeerConnection = class extends RTCPeerConnection {
    constructor(config) {
        super(config);
        window.testPeer = this;
        this.addEventListener('connectionstatechange', async () => {
            if (this.connectionState !== 'connected') return;
            const stats = await this.getStats();
            const transport = [...stats.values()].find(x => x.selectedCandidatePairId);
            const pair = stats.get(transport.selectedCandidatePairId);
            window.testPair = [stats.get(pair.localCandidateId).candidateType,
                               stats.get(pair.remoteCandidateId).candidateType];
        });
    }
}
"""

with tempfile.TemporaryDirectory() as profile, sync_playwright() as driver:
    browser = driver.chromium.launch(channel="msedge", headless=True)
    second = driver.chromium.launch_persistent_context(profile, channel=sys.argv[2] if len(sys.argv) > 2 else "msedge", headless=True)
    def device(name, instance):
        page = instance.new_page()
        page.add_init_script(instrument)
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("request", lambda r: external.add(r.url) if not r.url.startswith((url, "blob:", "data:")) else None)
        page.goto(url)
        page.locator("#name").fill(name)
        page.locator("#joinButton").click()
        expect(page.locator("#identity")).to_have_text(name)
        return page

    sender = device("Sender", browser.new_context())
    receiver = device("Receiver", second)
    tab = sender.context.new_page()
    tab.goto(url)
    expect(tab.locator("#identity")).to_have_text("Sender")
    tab.locator("#identity").click()
    tab.locator("#name").fill("Second tab")
    tab.locator("#joinButton").click()
    expect(sender.locator(".device", has_text="Second tab")).to_be_visible()
    tab.set_viewport_size({"width": 375, "height": 812})
    tab.locator("#theme").click()
    expect(tab.locator("html")).to_have_attribute("data-theme", "dark")
    assert tab.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert tab.evaluate("""() => {
        const ids = [...document.querySelectorAll('[id]')].map(el => el.id);
        return new Set(ids).size === ids.length;
    }""")
    tab.close()
    outsider = device("Observer", browser)
    receiver.evaluate("""async () => {
        const {hub} = await import('/js/signaling.js');
        hub.on('Incoming', request => window.testRequestId = request.id);
    }""")
    card = sender.locator(".device", has_text="Receiver")
    expect(card).to_be_visible()
    data = bytes(range(256)) * 8193
    files = [dict(name="payload.bin", mimeType="application/octet-stream", buffer=body)
             for body in (data, b"", b"same name")]

    def request():
        with sender.expect_file_chooser() as chooser:
            card.click()
        chooser.value.set_files(files)
        expect(receiver.locator("dialog")).to_be_visible()

    request()
    assert not receiver.evaluate("!!window.testPeer")
    request_id = receiver.evaluate("window.testRequestId")
    denial_check = """async ([method, key]) => {
        const {invoke} = await import('/js/signaling.js');
        try { await invoke(method, key); return false; }
        catch { return true; }
    }"""
    for actor, method in [(outsider, "CancelTransfer"), (outsider, "AcceptTransferRequest"),
                          (sender, "AcceptTransferRequest"), (receiver, "CompleteTransfer")]:
        assert actor.evaluate(denial_check, [method, request_id])
    outsider.close()
    receiver.locator("#reject").click()
    expect(sender.locator("#notice")).to_contain_text("Rejected")
    request()
    sender.locator("#activity button", has_text="Cancel").click()
    expect(receiver.locator("#notice")).to_contain_text("Cancelled")
    request()
    receiver.locator("#accept").click()
    expect(receiver.locator("#notice")).to_contain_text("Received", timeout=90000)
    expect(sender.locator("#notice")).to_contain_text("Sent", timeout=15000)
    links = receiver.locator("#activity a")
    expect(links).to_have_count(3)
    for index, body in enumerate((data, b"", b"same name")):
        with receiver.expect_download() as download:
            links.nth(index).click()
        path = pathlib.Path(download.value.path())
        assert hashlib.sha256(path.read_bytes()).digest() == hashlib.sha256(body).digest()
    assert sender.evaluate("window.testPair") == ["host", "host"]
    sender.evaluate("""() => {
        const send = RTCDataChannel.prototype.send;
        RTCDataChannel.prototype.send = function(data) {
            if (typeof data === 'string' && data.includes('"digest"')) {
                const message = JSON.parse(data);
                message.digest = '0'.repeat(64);
                RTCDataChannel.prototype.send = send;
                return send.call(this, JSON.stringify(message));
            }
            return send.call(this, data);
        };
    }""")
    request()
    receiver.locator("#accept").click()
    expect(receiver.locator("#notice")).to_contain_text("Failed", timeout=30000)
    expect(sender.locator("#notice")).to_contain_text("Failed")
    for cancelling_page in (receiver, sender):
        # Pause at a real flow-control boundary so even a fast loopback link
        # keeps this transfer active until the user clicks Cancel.
        sender.evaluate("""() => {
            const send = RTCDataChannel.prototype.send;
            RTCDataChannel.prototype.send = function(data) {
                if (data === 'window') {
                    RTCDataChannel.prototype.send = send;
                    document.documentElement.dataset.testWindow = 'paused';
                    return;
                }
                return send.call(this, data);
            };
            document.documentElement.dataset.testWindow = 'waiting';
        }""")
        request()
        receiver.locator("#accept").click()
        expect(sender.locator("html")).to_have_attribute("data-test-window", "paused", timeout=30000)
        cancelling_page.locator("#activity button", has_text="Cancel").click()
        expect(sender.locator("#notice")).to_contain_text("Cancelled")
        expect(receiver.locator("#notice")).to_contain_text("Cancelled")
    if "--large" in sys.argv or "--gib" in sys.argv:
        # Substitute only the native chooser. The returned directory, writer,
        # saved files, WebRTC connection and both hash computations are real.
        receiver.evaluate("window.showDirectoryPicker = () => navigator.storage.getDirectory()")
        with tempfile.TemporaryDirectory() as folder:
            for mib in ((1024,) if "--gib" in sys.argv else (100, 500, 1024)):
                filename = f"large-{mib}.bin"
                path = pathlib.Path(folder, filename)
                with path.open("wb") as fixture:
                    fixture.truncate(mib * 1024 ** 2)
                with sender.expect_file_chooser() as chooser:
                    card.click()
                chooser.value.set_files(path)
                expect(receiver.locator("dialog")).to_be_visible()
                receiver.locator("#accept").click()
                record = receiver.locator(".record").filter(has_text=filename)
                expect(record).to_contain_text(re.compile("Received|Failed|Cancelled"), timeout=900000)
                assert "Received" in record.inner_text(), (record.inner_text(), sender.locator("#notice").inner_text())
                result = receiver.evaluate("""async filename => {
                    const root = await navigator.storage.getDirectory();
                    for await (const dir of root.values()) {
                        if (dir.kind !== 'directory') continue;
                        for await (const handle of dir.values()) {
                            if (handle.name !== '01-' + filename) continue;
                            const file = await handle.getFile();
                            const hash = sha256.create();
                            const reader = file.stream().getReader();
                            for (;;) {
                                const part = await reader.read();
                                if (part.done) break;
                                hash.update(part.value);
                            }
                            await root.removeEntry(dir.name, {recursive:true});
                            return [file.size, hash.hex()];
                        }
                    }
                }""", filename)
                with path.open("rb") as fixture:
                    assert result == [path.stat().st_size, hashlib.file_digest(fixture, "sha256").hexdigest()]
                path.unlink()
                print(f"PASS: {mib} MiB verified after filesystem commit", flush=True)
    assert not external, external
    request()
    receiver.reload()
    expect(sender.locator("#notice")).to_contain_text("Failed")
    expect(card).to_be_visible()
    receiver.close()
    expect(card).to_have_count(0)
    assert not errors, errors
    print("PASS: same-browser tabs, mobile width, rename, theme, discovery, consent, authorization, reject, bidirectional cancellation, multi-file, duplicate names, empty file, SHA-256, corruption rejection, downloads, host/host ICE, local requests, refresh and disconnect")
    browser.close()
    second.close()
