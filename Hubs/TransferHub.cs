using Microsoft.AspNetCore.SignalR;
using TeamDrop.Models;
using TeamDrop.Services;

namespace TeamDrop.Hubs;

public class TransferHub(ConnectedUserService state, ILogger<TransferHub> logger) : Hub
{
    private string Id => Context.ConnectionId;

    public async Task RegisterUser(string name)
    {
        state.Register(Id, name);
        logger.LogInformation("Registered connection {ConnectionId}", Id);
        await Clients.Others.SendAsync("RosterChanged");
    }

    public async Task UpdateDisplayName(string name)
    {
        state.Register(Id, name);
        await Clients.Others.SendAsync("RosterChanged");
    }

    public ConnectedUser[] GetConnectedUsers() => state.Peers(Id);

    public async Task SendTransferRequest(Guid key, string receiver, FileMetadata[] files)
    {
        var request = state.Request(key, Id, receiver, files);
        await Clients.Client(receiver).SendAsync("Incoming", request);
    }

    public Task AcceptTransferRequest(Guid key) => Notify(key, "accept");
    public Task RejectTransferRequest(Guid key) => Notify(key, "reject");
    public Task CancelTransfer(Guid key) => Notify(key, "cancel");
    public Task FailTransfer(Guid key) => Notify(key, "fail");
    public Task CompleteTransfer(Guid key) => Notify(key, "complete");
    public Task SendOffer(Guid key, string sdp) => Description(key, "offer", sdp);
    public Task SendAnswer(Guid key, string sdp) => Description(key, "answer", sdp);

    public Task SendIceCandidate(Guid key, string candidate, string mid, int line)
    {
        if (candidate is null || !candidate.StartsWith("candidate:") || candidate.Length > 2048 ||
            candidate.Any(char.IsControl) || !candidate.Contains(" typ host") || mid is null || mid.Length > 32 || line is < 0 or > 32)
            throw new HubException("Invalid local ICE candidate.");
        return Clients.Client(state.Transition(key, Id, "ice")).SendAsync("ice", key, new { candidate, sdpMid = mid, sdpMLineIndex = line });
    }

    private Task Description(Guid key, string kind, string sdp)
    {
        if (sdp is null || sdp.Length > 24576 || !sdp.StartsWith("v=0") || !sdp.Contains("m=application ") || !sdp.Contains("webrtc-datachannel"))
            throw new HubException("Invalid data channel description.");
        return Clients.Client(state.Transition(key, Id, kind)).SendAsync(kind, key, sdp);
    }

    private Task Notify(Guid key, string kind) => Clients.Client(state.Transition(key, Id, kind)).SendAsync(kind, key);

    public override async Task OnDisconnectedAsync(Exception? exception)
    {
        var interrupted = state.Disconnect(Id);
        logger.LogInformation("Disconnected {ConnectionId}, ending {Count} transfers", Id, interrupted.Length);
        await Task.WhenAll(interrupted.Select(t => Clients.Client(t.Other(Id)).SendAsync("offline", t.Id)));
        await Clients.Others.SendAsync("RosterChanged");
        await base.OnDisconnectedAsync(exception);
    }
}
