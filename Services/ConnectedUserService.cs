using System.Collections.Concurrent;
using Microsoft.AspNetCore.SignalR;
using TeamDrop.Models;

namespace TeamDrop.Services;

// A hub is transient. This singleton serializes roster and transfer state changes.
public class ConnectedUserService
{
    private readonly ConcurrentDictionary<string, ConnectedUser> users = new();
    private readonly Dictionary<Guid, TransferRequest> requests = new();
    private readonly object gate = new();

    public void Register(string id, string name)
    {
        name = name?.Trim() ?? "";
        if (name.Length is < 1 or > 48 || name.Any(char.IsControl)) throw new HubException("Enter a name of 1–48 characters.");
        lock (gate) users[id] = new(id, name);
    }

    public ConnectedUser[] Peers(string id)
    {
        if (!users.ContainsKey(id)) throw new HubException("Join the workspace first.");
        return users.Values.Where(u => u.Id != id).OrderBy(u => u.Name).ToArray();
    }

    public TransferRequest Request(Guid key, string sender, string receiver, FileMetadata[] files)
    {
        lock (gate)
        {
            if (key == Guid.Empty || requests.ContainsKey(key) || string.IsNullOrEmpty(receiver) || sender == receiver ||
                !users.TryGetValue(sender, out var from) || !users.TryGetValue(receiver, out var to))
                throw new HubException("This device is unavailable.");
            if (files is null || files.Length is < 1 or > 64 || files.Any(f => f is null ||
                string.IsNullOrWhiteSpace(f.Name) || f.Name.Length > 255 || f.Name.Any(char.IsControl) ||
                f.Size is < 0 or > 1099511627776))
                throw new HubException("Choose up to 64 files with valid names and sizes.");
            if (requests.Values.Count(t => t.Includes(sender)) >= 8 || requests.Values.Count(t => t.Includes(receiver)) >= 8)
                throw new HubException("This device has too many requests.");
            return requests[key] = new(key, from, to, files);
        }
    }

    public string Transition(Guid key, string actor, string action)
    {
        lock (gate)
        {
            if (!requests.TryGetValue(key, out var t) || !t.Includes(actor)) throw new HubException("Transfer unavailable.");
            bool receiver = actor == t.Receiver.Id;
            bool active = t.Status == TransferStatus.Accepted;
            switch (action)
            {
                case "accept" when receiver && !active:
                    if (requests.Values.Any(x => x.Status == TransferStatus.Accepted && (x.Includes(actor) || x.Includes(t.Sender.Id))))
                        throw new HubException("One of the devices is busy.");
                    t.Status = TransferStatus.Accepted;
                    break;
                case "offer" when active && !receiver && !t.Offered: t.Offered = true; break;
                case "answer" when active && receiver && t.Offered && !t.Answered: t.Answered = true; break;
                case "ice" when active && t.Candidates < 256: t.Candidates++; break;
                case "reject" when receiver && !active:
                case "complete" when receiver && t.Answered:
                case "cancel":
                case "fail":
                    requests.Remove(key);
                    break;
                default: throw new HubException("Transfer state changed.");
            }
            return t.Other(actor);
        }
    }

    public TransferRequest[] Disconnect(string id)
    {
        lock (gate)
        {
            users.TryRemove(id, out _);
            var interrupted = requests.Values.Where(t => t.Includes(id)).ToArray();
            foreach (var t in interrupted) requests.Remove(t.Id);
            return interrupted;
        }
    }
}
