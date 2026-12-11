# TeamDrop

TeamDrop is an offline office file-sharing application built with ASP.NET Core MVC on .NET 10, SignalR and WebRTC. Open the same internal site on both devices, enter a display name, then select a teammate or drop files onto their card. Keep both tabs open until the receiver confirms completion.

## Run locally

Install the .NET 10 SDK, open PowerShell in the directory containing TeamDrop.csproj, and run:

```powershell
dotnet build -c Release -p:NuGetAudit=false
dotnet run --no-build -c Release
```

Open the localhost address printed by Kestrel. Browsers treat loopback as a secure context for development. Use trusted HTTPS for LAN clients. To test HTTPS locally, run `dotnet dev-certs https --trust` and set `ASPNETCORE_URLS` to the desired HTTPS localhost binding before starting the server.

The project uses the .NET shared framework and SDK reference packs. Bootstrap CSS 5.3.3, the SignalR browser client 8.0.7, and js-sha256 0.11.1 ship in wwwroot/lib. The application needs no package installation, external assets, external ICE services, or internet connection at runtime. A published deployment requires only IIS and its matching ASP.NET Core runtime and hosting module.

## How a transfer works

1. The dashboard remembers the display name and theme in localStorage. Each tab registers its server-issued SignalR connection ID. The singleton ConnectedUserService keeps the roster in a ConcurrentDictionary. Joining, renaming, leaving and reconnecting refresh the other dashboards.
2. The sender selects up to 64 files. The hub records the two connection IDs, a request ID, names and lengths. It sends the manifest only to the intended receiver. Incoming requests queue in the dashboard. Each connection can participate in up to eight live requests and one accepted transfer at a time.
3. Accepting authorizes signaling for that pair. Only the sender may offer and only the receiver may answer. Each browser exchanges local ICE candidates through the hub. The browser queues early candidates until it has a remote SDP description.
4. WebRTC opens an ordered, reliable, DTLS-encrypted data channel with an empty ICE server list. Bytes move directly between the browsers. The sender reads 16 KiB slices, respects the channel buffer watermark, and waits for a receiver acknowledgement every 256 KiB. This limits the producer's lead over a slow receiver.
5. Both ends incrementally compute SHA-256. The receiver checks the declared length and digest before committing each file. Large batches use the File System Access API and a folder chosen on acceptance. Files get numbered, sanitized names in a new TeamDrop folder. Small batches provide explicit download links in History. Save these before refreshing or releasing downloads.
6. After the last verified file, the receiver confirms completion through SignalR. Both ends close their channels and peer connections. Cancellation, rejection, connection loss and timeouts close the affected request. Active disk writes are aborted and incomplete entries are removed where the browser permits. Earlier verified files already committed to disk stay available. A browser crash or loss of disk access can leave an empty folder or unfinished entry.
7. Recent activity is limited to 50 entries in this tab's sessionStorage. Blob links live only in this page. Refreshing an active tab records an interruption, and SignalR reconnects with a fresh connection ID. Start a new request to retry.

The service has no upload endpoint, file store, database, or file relay. Hub logs record connection lifecycle events. Display names identify devices to teammates. Network and IIS controls establish who can enter the workspace.

## Configuration

| Setting | Purpose |
| --- | --- |
| Transfer:BlobMemoryLimitMiB | Default 64 MiB, configurable from 1 to 512 MiB. The complete batch must fit the remaining allowance after retained download links. Larger batches require direct-to-disk support. |
| AllowedHosts | Set this to the internal DNS name of the deployed site. Separate additional approved names with semicolons. |
| ASPNETCORE_URLS | Optional Kestrel development bindings. Production IIS uses the site's bindings. |

Use a current desktop Edge or Chrome with trusted HTTPS for large receives. Other WebRTC-capable browsers can receive batches that fit the Blob limit. Selecting **Release downloads** frees the retained Blob allowance. The browser and OS also need working memory for transient chunks, hashing and network buffers.

## Run and publish with Visual Studio

1. Install Visual Studio 2026 with the **ASP.NET and web development** workload and the .NET 10 SDK.
2. Choose **File → Open → Project/Solution** and open `TeamDrop.csproj`. Press **F5**. Open the localhost URL shown in the application output if the browser does not launch.
3. To publish, stop debugging, right-click **TeamDrop** in Solution Explorer and choose **Publish → Folder**. Use `bin\Release\net10.0\publish` as the destination. Choose **Release**, **net10.0** and **Framework-dependent**, then click **Publish**.
4. Use the resulting folder in the IIS deployment steps below.

## IIS deployment

1. Give the server a reserved DHCP address or static address. Create an internal DNS record such as `teamdrop.office.local` pointing to it. Configure LAN clients to use that DNS service even when the WAN is down.
2. Enable IIS Management Console, Static Content, WebSocket Protocol, and the security features needed for Windows Authentication and URL Authorization. Install the **.NET 10 Hosting Bundle** on the IIS host. If IIS was enabled after installation, repair the bundle. Restart IIS services during a maintenance window. [Microsoft IIS hosting guide](https://learn.microsoft.com/en-us/aspnet/core/host-and-deploy/iis/?view=aspnetcore-10.0)
3. On the build machine run `dotnet publish -c Release -p:NuGetAudit=false`. Copy the contents of `bin/Release/net10.0/publish`, including web.config and wwwroot, into a dedicated site folder. Stop the site or use app_offline.htm while replacing a live deployment.
4. Create a dedicated application pool with **No Managed Code**, Integrated pipeline, 64-bit worker, and maximum worker processes set to **1**. Presence and transfer permissions live in process memory. Grant the pool identity read and execute access to the published folder.
5. Create an IIS website using the pool and site folder. Install a server certificate with the internal DNS name in its subject alternative names, issued by a CA trusted by every client. Add an HTTPS binding for that hostname and certificate, using SNI when sharing an address. Require SSL at the site. Set AllowedHosts in the published appsettings.json.
6. Restrict inbound HTTPS in Windows Defender Firewall to the intended internal subnets and Domain/Private profile. Remove broader inbound allowances for that site where applicable. Use VLAN ACLs or IIS IP restrictions to limit reachability to authorized team networks. Keep the site internal.
7. For domain-controlled access, enable Windows Authentication and disable Anonymous Authentication at the **site**. In IIS Authorization Rules remove the default allow-all rule and allow only the authorized AD team group. Verify an allowed and a disallowed account against both the page and the hub. IIS authenticates the browser for static files, MVC and SignalR. TeamDrop still uses its user-entered display name.
8. Start the site, then visit the internal HTTPS URL from two clients. Verify certificate trust, discovery, WebSocket negotiation and a completed transfer. Browser-to-browser traffic also needs direct peer reachability on the office network. Work with the network administrator to allow browser WebRTC traffic on the team subnet. Opening the web server's HTTPS port alone covers only the web/signaling path.

## Acceptance tests

Run these from a local site or an internal HTTPS deployment. For each success case, compare the original and saved file with `Get-FileHash -Algorithm SHA256 -LiteralPath <path>`. Use browser task manager to inspect receiver memory during large transfers.

| Environment | Procedure |
| --- | --- |
| Two tabs | Open the same URL twice. Join both, change the second name using its header button, and send a small file. Confirm both names, approval, progress and receipt. |
| Two browsers | Join from Edge and Chrome. Send multiple files, a zero-byte file and duplicate names. Save each download and compare hashes. |
| Two physical LAN computers | Join from separate machines. Transfer in both directions and inspect the selected ICE pair on each. |
| Desktop and laptop on Wi-Fi | Use the office SSID. Repeat while both devices are awake. Check client isolation if both appear online but the channel fails. |
| Offline office | Disconnect the internet uplink while keeping the LAN, internal DNS, identity provider and site running. Open fresh browser sessions, join, and transfer. Check DevTools Network for only internal application requests. |

| Case | Expected result |
| --- | --- |
| Small and multiple files | Nothing starts before Accept. Each verified small file has a download link. Duplicate names get distinct prefixes. |
| 100 MiB, 500 MiB, 1 GiB | With the default limit, desktop Edge/Chrome asks for a folder. Verify each saved size and hash, observe bounded memory and compare reported throughput. |
| Reject and cancel | Reject in the popup. Repeat and cancel from each endpoint before and during transfer. Both sides record the corresponding outcome. |
| Refresh, close, network loss | Interrupt an active transfer. The surviving tab reports failure, incomplete output is discarded where possible, and the peer list recovers after reconnect. Start a fresh transfer. |
| Concurrent requests | Have a third tab request the same receiver. Review queued requests separately. A busy device can participate in only one accepted request. |
| Storage and permissions | Cancel the folder prompt, deny write permission, or use a test volume with insufficient free space. Expect failure and no successful receipt for the batch. |
| Integrity | In a development copy, change the digest returned in the sender's end message. The receiver should reject the file, abort the writer, and report failure to both sides. |
| Unsupported configuration | Open a non-loopback HTTP origin or a browser without WebRTC. Check the secure-browser message. Try a batch above the Blob limit on a browser without a directory picker. |

### Verify the actual connection

Open `edge://webrtc-internals`, `chrome://webrtc-internals`, or Firefox `about:webrtc` before sending. In the transfer's peer connection, find transport.selectedCandidatePairId, then follow that candidate pair's localCandidateId and remoteCandidateId. Check that the selected candidates are local/direct (normally host/host) and neither has type relay. Observe bytesSent and bytesReceived increasing for the data channel. In DevTools Network inspect the small SignalR signaling messages while the file moves.

### Automated browser check

The optional tests/browser_smoke.py uses Python 3.11+, Playwright and installed desktop browsers on a test machine. Install the test driver with `python -m pip install playwright`. With TeamDrop running, execute `python tests/browser_smoke.py <local-url> chrome`. The sender uses Edge. The optional second argument selects the receiving browser channel.

The script checks two tabs, two browsers, mobile layout, display names, participant authorization, rejection, cancellation from either side during transfer, digest mismatch, verified downloads, duplicate names, an empty file, direct ICE candidates, local-only requests, refresh and disconnect.

Append `--large` after the browser channel to test 100 MiB, 500 MiB and 1 GiB one at a time. Allow several GiB of temporary disk space. The test substitutes a browser-managed filesystem directory for the native directory chooser so it can run unattended. It reads back the committed file and compares its SHA-256 to Python's digest of the source.

Use `python tests/browser_smoke.py <local-url> chrome --gib` to run the browser checks and just the 1 GiB large-file case.

Physical Ethernet and Wi-Fi pairs, operation during a WAN outage, native folder permission prompts, storage exhaustion, and IIS with the office certificate and AD group require on-site acceptance testing. The tables above cover these checks.

### Verification results

The .NET 10 Release build passed with SDK 10.0.405, zero warnings and zero errors. The Edge-to-Chrome smoke suite passed against the published .NET 10 app, including verified downloads and host-to-host ICE. The large-file results below are from the earlier .NET 8 build.

The .NET 8 Release build passed with zero warnings and errors. On December 10–11, 2026, Edge sent 100 MiB, 500 MiB and 1 GiB files to Chrome on the same Windows computer. Each saved file matched the source length and SHA-256 after read-back. The browser suite also passed against the published folder, including host-to-host ICE, local-only application requests, rejection, cancellation from both endpoints, corruption detection and disconnect handling.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Site unreachable offline | Resolve the internal hostname on each client. Check internal DNS, HTTPS binding, server address, firewall scope and certificate chain. |
| IIS 500.30 / 500.31 | Check Application Event Log, the installed ASP.NET Core 10 runtime and Hosting Bundle, app pool bitness, web.config and folder permissions. |
| Devices do not appear | Both tabs must join the same site and server process. Inspect the hub negotiation response for authentication, host binding or certificate errors. A pool recycle clears presence and active requests. |
| Devices visible but connection times out | Check Wi-Fi AP/client isolation, VLAN routing, VPNs, endpoint firewall rules and browser policies that restrict local ICE candidates. Inspect the ICE candidate pair in WebRTC diagnostics. |
| Folder selection unavailable | Confirm trusted HTTPS and a desktop browser with showDirectoryPicker. Save or release earlier Blob downloads, or select a smaller batch. |
| Disk write fails | Choose a writable local folder, verify free space and try again. The browser or endpoint security policy can deny access to protected folders. |
| Download links disappeared | Blob URLs expire when their page closes or refreshes. Request the small files again. Files successfully committed to a chosen folder remain on disk. |
